import type { PrismaClient } from "../generated/prisma/client";
import { ApiError } from "./api-error";

export const AUDIENCES = ["EVERYONE", "CONTACTS", "NOBODY"] as const;
export type Audience = (typeof AUDIENCES)[number];
/** Allowed lifetimes of disappearing messages: 24 hours and 7 days. */
export const DISAPPEAR_CHOICES = [86_400, 604_800] as const;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isAudience = (value: unknown): value is Audience => AUDIENCES.includes(value as Audience);
export const toAudience = (value: unknown): Audience => (isAudience(value) ? value : "EVERYONE");

/** What an account's realtime gateway needs to decide who may see it online. */
export type LivePrivacy = { showOnlineTo: Audience; contactIds: string[]; blockedIds: string[] };

/**
 * Whether `viewer` may see the online state of `owner`.
 * Hiding your own state also hides other people's from you.
 */
export function canSeeOnline(input: {
  viewerShowOnlineTo: Audience; ownerShowOnlineTo: Audience; ownerHasViewerInContacts: boolean; blockedEitherWay: boolean;
}): boolean {
  if (input.blockedEitherWay) return false;
  if (input.viewerShowOnlineTo === "NOBODY") return false;
  if (input.ownerShowOnlineTo === "EVERYONE") return true;
  return input.ownerShowOnlineTo === "CONTACTS" && input.ownerHasViewerInContacts;
}

export class PrivacyService {
  constructor(private readonly db: PrismaClient, private readonly userId: string) {}

  async getSettings() {
    const user = await this.db.user.findFirst({
      where: { id: this.userId, isActive: true },
      select: { showOnlineTo: true, messagesFrom: true },
    });
    if (!user) throw new ApiError(404, "NOT_FOUND", "User profile not found.");
    return { showOnlineTo: toAudience(user.showOnlineTo), messagesFrom: toAudience(user.messagesFrom) };
  }

  async updateSettings(value: unknown) {
    if (!isRecord(value)) throw new ApiError(422, "VALIDATION_FAILED", "Privacy settings are invalid.");
    const data: { showOnlineTo?: Audience; messagesFrom?: Audience } = {};
    for (const key of Object.keys(value)) {
      if (key !== "showOnlineTo" && key !== "messagesFrom") {
        throw new ApiError(422, "VALIDATION_FAILED", "Privacy settings contain unsupported fields.");
      }
      const choice = value[key];
      if (!isAudience(choice)) throw new ApiError(422, "VALIDATION_FAILED", "Choose everyone, contacts or nobody.");
      data[key] = choice;
    }
    if (!Object.keys(data).length) throw new ApiError(422, "VALIDATION_FAILED", "At least one privacy setting is required.");
    const user = await this.db.user.update({
      where: { id: this.userId }, data, select: { showOnlineTo: true, messagesFrom: true },
    });
    return { showOnlineTo: toAudience(user.showOnlineTo), messagesFrom: toAudience(user.messagesFrom) };
  }

  async listBlocked() {
    const rows = await this.db.userBlock.findMany({
      where: { actorId: this.userId },
      orderBy: { createdAt: "desc" },
      take: 500,
      select: { createdAt: true, target: { select: { id: true, username: true, displayName: true, sallamGoNumber: true, avatarKey: true } } },
    });
    return rows.map((row) => ({ ...row.target, blockedAt: row.createdAt }));
  }

  async block(value: unknown) {
    const targetUserId = isRecord(value) && typeof value.userId === "string" ? value.userId : "";
    if (!UUID.test(targetUserId) || targetUserId === this.userId) {
      throw new ApiError(422, "VALIDATION_FAILED", "Select a valid user.");
    }
    const target = await this.db.user.findFirst({ where: { id: targetUserId }, select: { id: true } });
    if (!target) throw new ApiError(404, "NOT_FOUND", "User not found.");
    await this.db.userBlock.upsert({
      where: { actorId_targetUserId: { actorId: this.userId, targetUserId } },
      create: { actorId: this.userId, targetUserId },
      update: {},
    });
    return { userId: targetUserId, blocked: true };
  }

  async unblock(targetUserId: string) {
    if (!UUID.test(targetUserId)) throw new ApiError(422, "VALIDATION_FAILED", "Select a valid user.");
    await this.db.userBlock.deleteMany({ where: { actorId: this.userId, targetUserId } });
    return { userId: targetUserId, blocked: false };
  }

  /** Enables or disables client-side copy/forward restrictions for a conversation. */
  async setProtectedContent(conversationId: string, value: unknown) {
    if (!isRecord(value) || typeof value.protectedContent !== "boolean" || Object.keys(value).some((key) => key !== "protectedContent")) {
      throw new ApiError(422, "VALIDATION_FAILED", "Protected content setting is invalid.");
    }
    const conversation = await this.db.conversation.findFirst({
      where: { id: conversationId, members: { some: { userId: this.userId, leftAt: null } } },
      select: { type: true, members: { where: { leftAt: null }, select: { userId: true, role: true } } },
    });
    if (!conversation) throw new ApiError(404, "NOT_FOUND", "Conversation not found.");
    const me = conversation.members.find((member) => member.userId === this.userId);
    if (conversation.type === "GROUP" && me?.role === "MEMBER") {
      throw new ApiError(403, "FORBIDDEN", "Only group admins can change this.");
    }
    await this.db.conversation.update({ where: { id: conversationId }, data: { protectedContent: value.protectedContent } });
    return { conversationId, protectedContent: value.protectedContent, memberIds: conversation.members.map((member) => member.userId) };
  }

  /** Sets how long new messages in a chat live; `null` keeps them forever. */
  async setDisappearing(conversationId: string, value: unknown) {
    const seconds = isRecord(value) ? value.disappearAfterSeconds : undefined;
    if (seconds !== null && !DISAPPEAR_CHOICES.includes(seconds as (typeof DISAPPEAR_CHOICES)[number])) {
      throw new ApiError(422, "VALIDATION_FAILED", "Choose off, 24 hours or 7 days.");
    }
    const conversation = await this.db.conversation.findFirst({
      where: { id: conversationId, members: { some: { userId: this.userId, leftAt: null } } },
      select: { type: true, members: { where: { leftAt: null }, select: { userId: true, role: true } } },
    });
    if (!conversation) throw new ApiError(404, "NOT_FOUND", "Conversation not found.");
    const me = conversation.members.find((member) => member.userId === this.userId);
    if (conversation.type === "GROUP" && me?.role === "MEMBER") {
      throw new ApiError(403, "FORBIDDEN", "Only group admins can change this.");
    }
    await this.db.conversation.update({
      where: { id: conversationId }, data: { disappearAfterSeconds: seconds as number | null },
    });
    return {
      conversationId, disappearAfterSeconds: seconds as number | null,
      memberIds: conversation.members.map((member) => member.userId),
    };
  }
}

/** Loads the snapshot one account's gateway keeps to answer "may this person see me online?". */
export async function loadLivePrivacy(db: PrismaClient, userId: string): Promise<LivePrivacy> {
  const [user, contacts, blocks] = await Promise.all([
    db.user.findFirst({ where: { id: userId }, select: { showOnlineTo: true } }),
    db.contact.findMany({ where: { ownerId: userId }, take: 2500, select: { targetUserId: true } }),
    db.userBlock.findMany({
      where: { OR: [{ actorId: userId }, { targetUserId: userId }] }, take: 1000,
      select: { actorId: true, targetUserId: true },
    }),
  ]);
  return {
    showOnlineTo: toAudience(user?.showOnlineTo),
    contactIds: contacts.map((contact) => contact.targetUserId),
    blockedIds: [...new Set(blocks.map((block) => (block.actorId === userId ? block.targetUserId : block.actorId)))],
  };
}

/**
 * Erases messages whose lifetime ended, together with their stored files.
 * Runs on a timer; lists already leave such messages out the moment they expire.
 */
export async function purgeExpiredMessages(
  db: PrismaClient, bucket: { delete(keys: string[]): Promise<void> } | undefined, now = new Date(),
): Promise<{ deleted: number }> {
  const expired = await db.message.findMany({
    where: { expiresAt: { lte: now } },
    orderBy: { expiresAt: "asc" },
    take: 500,
    select: { id: true, attachments: { select: { storageKey: true } } },
  });
  if (!expired.length) return { deleted: 0 };
  const keys = expired.flatMap((message) => message.attachments.map((attachment) => attachment.storageKey));
  if (keys.length && bucket) await bucket.delete(keys);
  const result = await db.message.deleteMany({ where: { id: { in: expired.map((message) => message.id) }, expiresAt: { lte: now } } });
  return { deleted: result.count };
}
