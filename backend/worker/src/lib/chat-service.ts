import type { PrismaClient } from "../generated/prisma/client";
import { ApiError } from "./api-error";
import { canSeeOnline, toAudience } from "./privacy-service";

type Db = PrismaClient;
type RealtimeSender = {
  id: string;
  username: string;
  displayName: string;
  sallamGoNumber: string;
  avatarKey: string | null;
};
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const cleanString = (value: unknown, max: number) =>
  typeof value === "string" ? value.trim().slice(0, max) : "";
/** Messages whose lifetime ended are never returned, even before they are erased. */
const notExpired = (now: Date) => ({ OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] });

/**
 * Message history exposes poll aggregates only. Individual ballot selections
 * are private poll data and must never be serialized to chat participants.
 */
export function serializePollForMessage<T>(poll: T): T {
  if (!isRecord(poll)) return poll;
  const { votes, ...publicPoll } = poll;
  const options = (Array.isArray(poll.options) ? poll.options : []).map((option) => ({
    text: isRecord(option) && typeof option.text === "string" ? option.text : "",
    voter_count: 0,
  }));
  const ballots = Array.isArray(votes) ? votes : [];
  for (const ballot of ballots) {
    if (!isRecord(ballot) || !Array.isArray(ballot.optionIds)) continue;
    for (const optionId of ballot.optionIds) {
      if (Number.isInteger(optionId) && options[optionId as number]) {
        options[optionId as number]!.voter_count += 1;
      }
    }
  }
  return {
    ...publicPoll,
    options,
    total_voter_count: ballots.length,
  } as T;
}

export const CHAT_MESSAGE_TRANSACTION_OPTIONS = {
  // Message writes can wait behind short-lived Prisma/Postgres contention.
  maxWait: 10_000,
  // Production telemetry observed the default 5s expiring at ~9s.
  timeout: 15_000,
} as const;

export class ChatService {
  constructor(private readonly db: Db, private readonly userId: string, private readonly sessionId = '') {}

  async heartbeat() {
    const session = await this.db.session.findFirst({
      where: { id: this.sessionId, userId: this.userId, revokedAt: null },
      select: { deviceId: true },
    });
    if (!session) throw new ApiError(401, "UNAUTHORIZED", "Session is no longer active.");
    const now = new Date();
    await this.db.device.updateMany({
      where: { id: session.deviceId, userId: this.userId },
      data: { lastActiveAt: now },
    });
    return { lastActiveAt: now.toISOString() };
  }

  async setTyping(conversationIdValue: unknown, typingValue: unknown) {
    const conversationId = cleanString(conversationIdValue, 64);
    if (!conversationId) throw new ApiError(422, "VALIDATION_FAILED", "Conversation ID is required.");
    await this.requireMembership(conversationId);
    const now = new Date();
    if (typingValue === true) {
      await this.db.typingState.upsert({
        where: { conversationId_userId: { conversationId, userId: this.userId } },
        create: { conversationId, userId: this.userId, expiresAt: new Date(now.getTime() + 7000) },
        update: { expiresAt: new Date(now.getTime() + 7000) },
      });
    } else {
      await this.db.typingState.deleteMany({ where: { conversationId, userId: this.userId } });
    }
    return { typing: typingValue === true };
  }

  async getMyProfile() {
    const user = await this.db.user.findFirst({
      where: { id: this.userId, isActive: true },
      select: { id: true, username: true, displayName: true, sallamGoNumber: true, avatarKey: true, bio: true },
    });
    if (!user) throw new ApiError(404, "NOT_FOUND", "User profile not found.");
    return user;
  }

  async updateMyProfile(value: unknown) {
    if (!isRecord(value)) throw new ApiError(422, "VALIDATION_FAILED", "Profile details are invalid.");
    const allowedFields = new Set(["displayName", "bio"]);
    if (Object.keys(value).some((key) => !allowedFields.has(key))) {
      throw new ApiError(422, "VALIDATION_FAILED", "Profile contains unsupported fields.");
    }

    const data: { displayName?: string; bio?: string | null } = {};
    if ("displayName" in value) {
      if (typeof value.displayName !== "string") {
        throw new ApiError(422, "VALIDATION_FAILED", "Display name must be text.");
      }
      const displayName = value.displayName.trim();
      if (displayName.length < 1 || displayName.length > 80) {
        throw new ApiError(422, "VALIDATION_FAILED", "Display name must contain 1–80 characters.");
      }
      data.displayName = displayName;
    }
    if ("bio" in value) {
      if (value.bio !== null && typeof value.bio !== "string") {
        throw new ApiError(422, "VALIDATION_FAILED", "Bio must be text or null.");
      }
      const bio = typeof value.bio === "string" ? value.bio.trim() : "";
      if (bio.length > 500) {
        throw new ApiError(422, "VALIDATION_FAILED", "Bio must not exceed 500 characters.");
      }
      data.bio = bio || null;
    }
    if (Object.keys(data).length === 0) {
      throw new ApiError(422, "VALIDATION_FAILED", "At least one profile field is required.");
    }

    return this.db.user.update({
      where: { id: this.userId },
      data,
      select: { id: true, username: true, displayName: true, sallamGoNumber: true, avatarKey: true, bio: true },
    });
  }

  private async requireMembership(conversationId: string) {
    const member = await this.db.conversationMember.findFirst({
      where: { conversationId, userId: this.userId, leftAt: null },
      select: { id: true, role: true },
    });
    if (!member) throw new ApiError(404, "NOT_FOUND", "Conversation not found.");
    return member;
  }

  async listContacts(queryValue?: string) {
    const query = cleanString(queryValue, 80).toLowerCase();
    const contacts = await this.db.contact.findMany({
      where: {
        ownerId: this.userId,
        target: {
          isActive: true,
          // Bot principals are not discoverable through human user search.
          isBot: false,
          NOT: {
            OR: [
              { blocksReceived: { some: { actorId: this.userId } } },
              { blocksMade: { some: { targetUserId: this.userId } } },
            ],
          },
        },
      },
      orderBy: { createdAt: "desc" },
      take: 200,
      select: {
        id: true, alias: true, createdAt: true,
        target: { select: { id: true, username: true, displayName: true, sallamGoNumber: true, avatarKey: true, bio: true } },
      },
    });
    return contacts
      .filter((item) => !query || [item.alias, item.target.username, item.target.displayName, item.target.sallamGoNumber]
        .some((value) => value?.toLowerCase().includes(query)))
      .map((item) => ({
        id: item.id, userId: item.target.id, username: item.target.username, sallamGoNumber: item.target.sallamGoNumber,
        displayName: item.alias || item.target.displayName,
        avatarKey: item.target.avatarKey, bio: item.target.bio, createdAt: item.createdAt,
      }));
  }

  async searchUsers(queryValue: unknown) {
    const rawQuery = cleanString(queryValue, 80);
    const usernameQuery = rawQuery.replace(/^@/, "").trim().toLowerCase();
    const digits = rawQuery.replace(/\D/g, "");
    if (usernameQuery.length < 2 && digits.length < 2) {
      throw new ApiError(422, "VALIDATION_FAILED", "Search query must contain at least 2 characters.");
    }

    // SALLAM-GO numbers are stored as +999XXXXXXXXX. Search must also work
    // when users paste spaces, dashes, parentheses, or omit +999.
    const numberTerms = digits.length >= 2
      ? Array.from(new Set([
          digits,
          `+${digits}`,
          ...(digits.length === 9 ? [`+999${digits}`] : []),
          ...(digits.startsWith("999") ? [`+${digits}`] : []),
        ]))
      : [];

    return this.db.user.findMany({
      where: {
        id: { not: this.userId }, isActive: true, isBot: false,
        OR: [
          { username: { contains: usernameQuery, mode: "insensitive" } },
          { displayName: { contains: rawQuery, mode: "insensitive" } },
          ...numberTerms.map((term) => ({ sallamGoNumber: { contains: term, mode: "insensitive" as const } })),
        ],
        NOT: {
          OR: [
            { blocksReceived: { some: { actorId: this.userId } } },
            { blocksMade: { some: { targetUserId: this.userId } } },
          ],
        },
      },
      take: 30,
      orderBy: { username: "asc" },
      select: { id: true, username: true, displayName: true, sallamGoNumber: true, avatarKey: true, bio: true },
    });
  }

  async addContact(value: unknown) {
    if (!isRecord(value)) throw new ApiError(422, "VALIDATION_FAILED", "Contact details are invalid.");
    const targetUserId = cleanString(value.userId, 64);
    const alias = cleanString(value.alias, 80);
    if (!targetUserId || targetUserId === this.userId) throw new ApiError(422, "VALIDATION_FAILED", "Select a valid user.");
    const target = await this.db.user.findFirst({
      where: { id: targetUserId, isActive: true, isBot: false },
      select: { id: true },
    });
    if (!target) throw new ApiError(404, "NOT_FOUND", "User not found.");
    const blocked = await this.db.userBlock.findFirst({
      where: { OR: [{ actorId: this.userId, targetUserId }, { actorId: targetUserId, targetUserId: this.userId }] },
      select: { id: true },
    });
    if (blocked) throw new ApiError(403, "UNAUTHORIZED", "This contact cannot be added.");
    const item = await this.db.contact.upsert({
      where: { ownerId_targetUserId: { ownerId: this.userId, targetUserId } },
      create: { ownerId: this.userId, targetUserId, ...(alias ? { alias } : {}) },
      update: { alias: alias || null },
      select: { id: true, alias: true, createdAt: true, target: { select: { id: true, username: true, displayName: true, sallamGoNumber: true, avatarKey: true, bio: true } } },
    });
    return { id: item.id, userId: item.target.id, username: item.target.username, sallamGoNumber: item.target.sallamGoNumber, displayName: item.alias || item.target.displayName, avatarKey: item.target.avatarKey, bio: item.target.bio, createdAt: item.createdAt };
  }

  async pinMessage(conversationIdValue: unknown, messageIdValue: unknown) {
    const conversationId = cleanString(conversationIdValue, 64);
    const messageId = cleanString(messageIdValue, 64);
    if (!conversationId || !messageId) throw new ApiError(422, "VALIDATION_FAILED", "Conversation and message IDs are required.");
    const membership = await this.db.conversationMember.findFirst({ where: { conversationId, userId: this.userId, leftAt: null }, select: { id: true } });
    if (!membership) throw new ApiError(404, "NOT_FOUND", "Conversation not found.");
    const message = await this.db.message.findFirst({ where: { id: messageId, conversationId, deletedAt: null, ...notExpired(new Date()) }, select: { id: true } });
    if (!message) throw new ApiError(404, "NOT_FOUND", "Message not found.");
    await this.db.conversation.update({ where: { id: conversationId }, data: { pinnedMessageId: messageId } });
    const memberIds = (await this.db.conversationMember.findMany({ where: { conversationId, leftAt: null }, select: { userId: true } })).map((item) => item.userId);
    return { conversationId, pinnedMessageId: messageId, memberIds };
  }

  async unpinMessage(conversationIdValue: unknown) {
    const conversationId = cleanString(conversationIdValue, 64);
    if (!conversationId) throw new ApiError(422, "VALIDATION_FAILED", "Conversation ID is required.");
    const membership = await this.db.conversationMember.findFirst({ where: { conversationId, userId: this.userId, leftAt: null }, select: { id: true } });
    if (!membership) throw new ApiError(404, "NOT_FOUND", "Conversation not found.");
    await this.db.conversation.update({ where: { id: conversationId }, data: { pinnedMessageId: null } });
    const memberIds = (await this.db.conversationMember.findMany({ where: { conversationId, leftAt: null }, select: { userId: true } })).map((item) => item.userId);
    return { conversationId, pinnedMessageId: null, memberIds };
  }

  async listConversations() {
    const now = new Date();
    const rows = await this.db.conversationMember.findMany({
      where: { userId: this.userId, leftAt: null },
      orderBy: { conversation: { lastMessageAt: "desc" } },
      take: 100,
      select: {
        e2eeAcceptedAt: true,
        conversation: {
          select: {
            id: true, type: true, title: true, description: true, avatarKey: true, createdAt: true, lastMessageAt: true, disappearAfterSeconds: true, encryptionMode: true, pinnedMessageId: true,
            pinnedMessage: { select: { id: true, kind: true, text: true, deletedAt: true, createdAt: true, attachments: { select: { id: true, fileName: true, mimeType: true, sizeBytes: true } } } },
            members: { where: { leftAt: null }, select: {
              userId: true, e2eeAcceptedAt: true,
              user: { select: {
              id: true, username: true, displayName: true, sallamGoNumber: true, avatarKey: true, showOnlineTo: true,
              isBot: true, runtimeBot: { select: { username: true } },
              devices: { select: { lastActiveAt: true } },
              // Only the rows that concern the person asking: is he in their contacts, is either blocked.
              contacts: { where: { targetUserId: this.userId }, take: 1, select: { id: true } },
              blocksMade: { where: { targetUserId: this.userId }, take: 1, select: { id: true } },
              blocksReceived: { where: { actorId: this.userId }, take: 1, select: { id: true } },
            } },
            } },
            typingStates: { where: { expiresAt: { gt: now } }, select: { userId: true } },
            messages: {
              where: { hiddenFor: { none: { userId: this.userId } }, ...notExpired(now) },
              orderBy: { createdAt: "desc" }, take: 1, select: { id: true, senderId: true, kind: true, text: true, encryptionVersion: true, createdAt: true },
            },
          },
        },
      },
    });
    const myShowOnlineTo = toAudience(rows.flatMap(({ conversation }) => conversation.members)
      .find((member) => member.user.id === this.userId)?.user.showOnlineTo);
    return rows.map(({ conversation, e2eeAcceptedAt }) => ({
      ...conversation,
      pinnedMessage: conversation.pinnedMessage ? {
        ...conversation.pinnedMessage,
        attachments: conversation.pinnedMessage.attachments.map((attachment) => ({ ...attachment, sizeBytes: Number(attachment.sizeBytes) })),
      } : null,
      e2eeAcceptedByMe: e2eeAcceptedAt !== null,
      e2eeConsentRequestedBy: conversation.type === "DIRECT" && conversation.encryptionMode === "PLAINTEXT" && e2eeAcceptedAt === null
        ? conversation.members.find((member) => member.userId !== this.userId && member.e2eeAcceptedAt !== null)?.userId
        : undefined,
      members: conversation.members.map((m) => {
        const devices = m.user.devices ?? [];
        const dates = devices.map((device) => device.lastActiveAt).filter((value): value is Date => value !== null);
        const { devices: _devices, showOnlineTo, contacts, blocksMade, blocksReceived, runtimeBot, ...user } = m.user;
        const blockedByMe = (blocksReceived ?? []).length > 0;
        const blockedMe = (blocksMade ?? []).length > 0;
        const visible = m.user.id === this.userId || canSeeOnline({
          viewerShowOnlineTo: myShowOnlineTo, ownerShowOnlineTo: toAudience(showOnlineTo),
          ownerHasViewerInContacts: (contacts ?? []).length > 0, blockedEitherWay: blockedByMe || blockedMe,
        });
        const lastSeenAt = visible && dates.length ? new Date(Math.max(...dates.map((value) => value.getTime()))) : null;
        const online = !!lastSeenAt && Date.now() - lastSeenAt.getTime() < 60000;
        return {
          ...user,
          username: user.isBot && runtimeBot?.username ? runtimeBot.username : user.username,
          isBot: Boolean(user.isBot),
          online, lastSeenAt: lastSeenAt?.toISOString() ?? null,
          // The person chose not to show when they are online (or one side blocked the other).
          presenceHidden: !visible, blockedByMe,
          typing: !blockedByMe && !blockedMe && (conversation.typingStates ?? []).some((state) => state.userId === m.user.id),
        };
      }),
      lastMessage: conversation.messages[0] ?? null,
      messages: undefined,
    }));
  }


  private createGroupInviteCode() {
    const bytes = new Uint8Array(24);
    crypto.getRandomValues(bytes);
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  }

  private async requireGroupAdmin(conversationId: string, ownerOnly = false) {
    const member = await this.requireMembership(conversationId);
    const group = await this.db.conversation.findFirst({ where: { id: conversationId, type: "GROUP" }, select: { id: true } });
    if (!group) throw new ApiError(404, "NOT_FOUND", "Group not found.");
    if (ownerOnly ? member.role !== "OWNER" : !["OWNER", "ADMIN"].includes(member.role)) {
      throw new ApiError(403, "FORBIDDEN", "You do not have permission to manage this group.");
    }
    return member;
  }

  private async createGroupSystemMessage(conversationId: string, text: string) {
    const message = await this.db.message.create({
      data: { conversationId, senderId: this.userId, clientMessageId: crypto.randomUUID(), kind: "SYSTEM", text },
      select: { id: true, conversationId: true, senderId: true, kind: true, text: true, createdAt: true },
    });
    await this.db.conversation.update({ where: { id: conversationId }, data: { lastMessageAt: message.createdAt } });
    return message;
  }

  async createGroup(value: unknown) {
    if (!isRecord(value)) throw new ApiError(422, "VALIDATION_FAILED", "Group details are invalid.");
    const title = typeof value.title === "string" ? value.title.trim() : "";
    const description = typeof value.description === "string" ? value.description.trim().slice(0, 500) : null;
    const visibility = value.visibility === undefined ? "PRIVATE" : value.visibility;
    if (visibility !== "PRIVATE" && visibility !== "PUBLIC") throw new ApiError(422, "VALIDATION_FAILED", "Group visibility is invalid.");
    if (!Array.isArray(value.memberIds)) throw new ApiError(422, "VALIDATION_FAILED", "Select at least one invited member.");
    const rawIds = value.memberIds;
    if (rawIds.some((id) => typeof id !== "string" || !/^[0-9a-f-]{36}$/i.test(id) || id === this.userId)) {
      throw new ApiError(422, "VALIDATION_FAILED", "One or more selected member IDs are invalid.");
    }
    const memberIds = [...new Set(rawIds as string[])];
    if (title.length < 1 || title.length > 100) throw new ApiError(422, "VALIDATION_FAILED", "Group name must contain 1–100 characters.");
    if (!memberIds.length) throw new ApiError(422, "VALIDATION_FAILED", "Select at least one invited member.");
    const users = await this.db.user.findMany({ where: { id: { in: memberIds }, isActive: true, isBot: false }, select: { id: true } });
    if (users.length !== memberIds.length) throw new ApiError(422, "VALIDATION_FAILED", "One or more selected users are unavailable.");
    const blocked = await this.db.userBlock.findFirst({ where: { OR: memberIds.flatMap((targetUserId) => [
      { actorId: this.userId, targetUserId }, { actorId: targetUserId, targetUserId: this.userId },
    ]) }, select: { id: true } });
    if (blocked) throw new ApiError(403, "FORBIDDEN", "A selected user cannot be added to this group.");
    const creator = await this.db.user.findUnique({ where: { id: this.userId }, select: { displayName: true } });
    const inviteCode = this.createGroupInviteCode();
    const created = await this.db.$transaction(async (tx) => {
      const conversation = await tx.conversation.create({
        data: {
          type: "GROUP", title, description, visibility, inviteCode,
          members: { create: [
            { userId: this.userId, role: "OWNER" },
            ...memberIds.map((userId) => ({ userId, role: "MEMBER" as const })),
          ] },
        },
        select: { id: true },
      });
      await tx.message.create({
        data: { conversationId: conversation.id, senderId: this.userId, clientMessageId: crypto.randomUUID(), kind: "SYSTEM", text: `${creator?.displayName || "A user"} создал(а) группу «${title}»` },
      });
      await tx.conversation.update({ where: { id: conversation.id }, data: { lastMessageAt: new Date() } });
      return conversation;
    });
    return { conversationId: created.id, memberIds: [this.userId, ...memberIds], inviteCode };
  }

  async getGroupDetails(conversationId: string) {
    await this.requireMembership(conversationId);
    const group = await this.db.conversation.findFirst({
      where: { id: conversationId, type: "GROUP" },
      select: {
        id: true, title: true, description: true, visibility: true, avatarKey: true, inviteCode: true, createdAt: true,
        members: { where: { leftAt: null }, select: { role: true, joinedAt: true, user: {
          select: {
            id: true, username: true, displayName: true, sallamGoNumber: true, avatarKey: true, showOnlineTo: true,
            isBot: true, runtimeBot: { select: { username: true } },
            devices: { select: { lastActiveAt: true } },
            contacts: { where: { targetUserId: this.userId }, take: 1, select: { id: true } },
            blocksMade: { where: { targetUserId: this.userId }, take: 1, select: { id: true } },
            blocksReceived: { where: { actorId: this.userId }, take: 1, select: { id: true } },
          },
        } } },
      },
    });
    if (!group) throw new ApiError(404, "NOT_FOUND", "Group not found.");
    const viewerShowOnlineTo = toAudience(group.members.find((member) => member.user.id === this.userId)?.user.showOnlineTo);
    return {
      ...group,
      inviteLink: group.inviteCode ? `https://sallam-go.lovable.app/invite/${group.inviteCode}` : null,
      members: group.members.map(({ user, role, joinedAt }) => {
        const activeDates = user.devices.map((device) => device.lastActiveAt).filter((value): value is Date => value !== null);
        const lastActive = activeDates.length ? Math.max(...activeDates.map((value) => value.getTime())) : 0;
        const { devices: _devices, showOnlineTo, contacts, blocksMade, blocksReceived, runtimeBot, ...profile } = user;
        const blockedEitherWay = (blocksMade ?? []).length > 0 || (blocksReceived ?? []).length > 0;
        const visible = user.id === this.userId || canSeeOnline({
          viewerShowOnlineTo,
          ownerShowOnlineTo: toAudience(showOnlineTo),
          ownerHasViewerInContacts: (contacts ?? []).length > 0,
          blockedEitherWay,
        });
        return {
          ...profile,
          username: profile.isBot && runtimeBot?.username ? runtimeBot.username : profile.username,
          isBot: Boolean(profile.isBot),
          role, joinedAt, online: visible && lastActive > Date.now() - 60000,
        };
      }),
    };
  }

  async updateGroup(conversationId: string, value: unknown) {
    await this.requireGroupAdmin(conversationId);
    if (!isRecord(value)) throw new ApiError(422, "VALIDATION_FAILED", "Group details are invalid.");
    const data: { title?: string; description?: string | null; visibility?: string } = {};
    if ("title" in value) {
      const title = typeof value.title === "string" ? value.title.trim() : "";
      if (title.length < 1 || title.length > 100) throw new ApiError(422, "VALIDATION_FAILED", "Group name must contain 1–100 characters.");
      data.title = title;
    }
    if ("description" in value) {
      if (value.description !== null && typeof value.description !== "string") throw new ApiError(422, "VALIDATION_FAILED", "Description must be text.");
      data.description = typeof value.description === "string" ? value.description.trim().slice(0, 500) || null : null;
    }
    if ("visibility" in value) {
      if (value.visibility !== "PRIVATE" && value.visibility !== "PUBLIC") throw new ApiError(422, "VALIDATION_FAILED", "Group visibility is invalid.");
      data.visibility = value.visibility;
    }
    if (!Object.keys(data).length) throw new ApiError(422, "VALIDATION_FAILED", "No group changes were supplied.");
    const group = await this.db.conversation.update({ where: { id: conversationId }, data, select: { id: true, title: true, description: true, visibility: true, avatarKey: true } });
    const memberIds = (await this.db.conversationMember.findMany({ where: { conversationId, leftAt: null }, select: { userId: true } })).map((item) => item.userId);
    return { ...group, memberIds };
  }

  async addGroupBot(conversationId: string, botIdValue: unknown) {
    await this.requireGroupAdmin(conversationId);
    // Bot principals cannot access E2EE plaintext or device keys. Reject before
    // creating membership so this never weakens the existing E2EE boundary.
    const conversation = await this.db.conversation.findFirst({
      where: { id: conversationId, type: "GROUP" },
      select: { encryptionMode: true },
    });
    if (conversation?.encryptionMode === "E2EE") {
      throw new ApiError(409, "CONFLICT", "Bots cannot be added to end-to-end encrypted groups.");
    }
    const botId = cleanString(botIdValue, 64);
    if (!/^[0-9a-f-]{36}$/i.test(botId)) throw new ApiError(422, "VALIDATION_FAILED", "Select a valid bot.");
    const bot = await this.db.bot.findFirst({
      where: { id: botId, isActive: true, runtimeUserId: { not: null } },
      select: { id: true, username: true, displayName: true, runtimeUserId: true },
    });
    if (!bot?.runtimeUserId) throw new ApiError(404, "NOT_FOUND", "Bot not found.");
    const runtimeUser = await this.db.user.findFirst({
      where: { id: bot.runtimeUserId, isActive: true, isBot: true },
      select: { id: true, displayName: true },
    });
    if (!runtimeUser) throw new ApiError(409, "CONFLICT", "Bot identity is unavailable.");
    const existing = await this.db.conversationMember.findUnique({
      where: { conversationId_userId: { conversationId, userId: runtimeUser.id } },
      select: { leftAt: true },
    });
    if (existing && existing.leftAt === null) throw new ApiError(409, "CONFLICT", "Bot is already in this group.");
    await this.db.conversationMember.upsert({
      where: { conversationId_userId: { conversationId, userId: runtimeUser.id } },
      create: { conversationId, userId: runtimeUser.id, role: "MEMBER" },
      update: { leftAt: null, joinedAt: new Date(), role: "MEMBER" },
    });
    const actor = await this.db.user.findUnique({ where: { id: this.userId }, select: { displayName: true } });
    await this.createGroupSystemMessage(conversationId, `${actor?.displayName || "Администратор"} добавил(а) бота @${bot.username}`);
    const memberIds = (await this.db.conversationMember.findMany({
      where: { conversationId, leftAt: null }, select: { userId: true },
    })).map((item) => item.userId);
    return { conversationId, memberIds, addedBotId: bot.id, runtimeUserId: runtimeUser.id };
  }

  async addGroupMember(conversationId: string, targetUserIdValue: unknown) {
    await this.requireGroupAdmin(conversationId);
    const targetUserId = cleanString(targetUserIdValue, 64);
    if (!/^[0-9a-f-]{36}$/i.test(targetUserId) || targetUserId === this.userId) throw new ApiError(422, "VALIDATION_FAILED", "Select a valid user.");
    const target = await this.db.user.findFirst({ where: { id: targetUserId, isActive: true, isBot: false }, select: { id: true, displayName: true } });
    if (!target) throw new ApiError(404, "NOT_FOUND", "User not found.");
    const existing = await this.db.conversationMember.findUnique({ where: { conversationId_userId: { conversationId, userId: targetUserId } }, select: { leftAt: true } });
    if (existing && existing.leftAt === null) throw new ApiError(409, "CONFLICT", "User is already in this group.");
    await this.db.conversationMember.upsert({
      where: { conversationId_userId: { conversationId, userId: targetUserId } },
      create: { conversationId, userId: targetUserId, role: "MEMBER" },
      update: { leftAt: null, joinedAt: new Date(), role: "MEMBER" },
    });
    const actor = await this.db.user.findUnique({ where: { id: this.userId }, select: { displayName: true } });
    await this.createGroupSystemMessage(conversationId, `${actor?.displayName || "Участник"} добавил(а) ${target.displayName}`);
    const memberIds = (await this.db.conversationMember.findMany({ where: { conversationId, leftAt: null }, select: { userId: true } })).map((item) => item.userId);
    return { conversationId, memberIds, addedUserId: targetUserId };
  }

  async removeGroupMember(conversationId: string, targetUserId: string) {
    const selfLeave = targetUserId === this.userId;
    const actor = selfLeave ? await this.requireMembership(conversationId) : await this.requireGroupAdmin(conversationId);
    const target = await this.db.conversationMember.findFirst({ where: { conversationId, userId: targetUserId, leftAt: null }, select: { role: true, user: { select: { displayName: true, isBot: true } } } });
    if (!target) throw new ApiError(404, "NOT_FOUND", "Group member not found.");
    if (selfLeave && target.role === "OWNER") throw new ApiError(409, "CONFLICT", "Transfer ownership before leaving the group.");
    if (!selfLeave && (target.role === "OWNER" || (actor.role === "ADMIN" && target.role === "ADMIN"))) throw new ApiError(403, "FORBIDDEN", "This member cannot be removed by your role.");
    await this.db.conversationMember.updateMany({ where: { conversationId, userId: targetUserId, leftAt: null }, data: { leftAt: new Date() } });
    const actorUser = await this.db.user.findUnique({ where: { id: this.userId }, select: { displayName: true } });
    const text = selfLeave ? `${target.user.displayName} покинул(а) группу` : `${actorUser?.displayName || "Администратор"} удалил(а) ${target.user.displayName} из группы`;
    await this.createGroupSystemMessage(conversationId, text);
    const memberIds = (await this.db.conversationMember.findMany({ where: { conversationId, leftAt: null }, select: { userId: true } })).map((item) => item.userId);
    return { conversationId, memberIds, removedUserId: targetUserId, left: selfLeave, previousRole: target.role, targetIsBot: target.user.isBot };
  }

  async changeGroupMemberRole(conversationId: string, targetUserId: string, roleValue: unknown) {
    await this.requireGroupAdmin(conversationId, true);
    if (roleValue !== "ADMIN" && roleValue !== "MEMBER") throw new ApiError(422, "VALIDATION_FAILED", "Role must be ADMIN or MEMBER.");
    const target = await this.db.conversationMember.findFirst({ where: { conversationId, userId: targetUserId, leftAt: null }, select: { id: true, role: true, user: { select: { displayName: true, isBot: true } } } });
    if (!target || target.role === "OWNER") throw new ApiError(404, "NOT_FOUND", "Group member not found.");
    await this.db.conversationMember.update({ where: { id: target.id }, data: { role: roleValue } });
    const actor = await this.db.user.findUnique({ where: { id: this.userId }, select: { displayName: true } });
    const roleLabel = roleValue === "ADMIN" ? "администратором" : "участником";
    await this.createGroupSystemMessage(conversationId, `${actor?.displayName || "Владелец"} изменил(а) роль пользователя ${target.user.displayName}: теперь он(а) ${roleLabel}`);
    const memberIds = (await this.db.conversationMember.findMany({ where: { conversationId, leftAt: null }, select: { userId: true } })).map((item) => item.userId);
    return { conversationId, memberIds, userId: targetUserId, role: roleValue, previousRole: target.role, targetIsBot: target.user.isBot };
  }

  async transferGroupOwnership(conversationId: string, targetUserIdValue: unknown) {
    await this.requireGroupAdmin(conversationId, true);
    const targetUserId = cleanString(targetUserIdValue, 64);
    if (!/^[0-9a-f-]{36}$/i.test(targetUserId) || targetUserId === this.userId) {
      throw new ApiError(422, "VALIDATION_FAILED", "Select another active group member.");
    }
    const target = await this.db.conversationMember.findFirst({
      where: { conversationId, userId: targetUserId, leftAt: null },
      select: { id: true, user: { select: { isBot: true } } },
    });
    if (!target) throw new ApiError(404, "NOT_FOUND", "Group member not found.");
    if (target.user.isBot) {
      throw new ApiError(403, "FORBIDDEN", "Bot accounts cannot own groups.");
    }
    await this.db.$transaction(async (tx) => {
      await tx.conversationMember.updateMany({ where: { conversationId, userId: this.userId, leftAt: null, role: "OWNER" }, data: { role: "ADMIN" } });
      await tx.conversationMember.update({ where: { id: target.id }, data: { role: "OWNER" } });
    });
    const actor = await this.db.user.findUnique({ where: { id: this.userId }, select: { displayName: true } });
    const recipient = await this.db.user.findUnique({ where: { id: targetUserId }, select: { displayName: true } });
    await this.createGroupSystemMessage(conversationId, `${actor?.displayName || "Владелец"} передал(а) права владельца пользователю ${recipient?.displayName || "участник"}`);
    const memberIds = (await this.db.conversationMember.findMany({ where: { conversationId, leftAt: null }, select: { userId: true } })).map((item) => item.userId);
    return { conversationId, memberIds, ownerUserId: targetUserId };
  }

  async deleteGroup(conversationId: string) {
    await this.requireGroupAdmin(conversationId, true);
    const memberIds = (await this.db.conversationMember.findMany({ where: { conversationId, leftAt: null }, select: { userId: true } })).map((item) => item.userId);
    await this.db.conversation.delete({ where: { id: conversationId } });
    return { conversationId, memberIds, deleted: true };
  }

  async regenerateGroupInvite(conversationId: string) {
    await this.requireGroupAdmin(conversationId);
    const inviteCode = this.createGroupInviteCode();
    await this.db.conversation.update({ where: { id: conversationId }, data: { inviteCode } });
    const memberIds = (await this.db.conversationMember.findMany({ where: { conversationId, leftAt: null }, select: { userId: true } })).map((item) => item.userId);
    return { conversationId, memberIds, inviteCode, inviteLink: `https://sallam-go.lovable.app/invite/${inviteCode}` };
  }

  async discoverPublicGroups(queryValue?: unknown) {
    const query = typeof queryValue === "string" ? queryValue.trim().slice(0, 80) : "";
    const groups = await this.db.conversation.findMany({
      where: {
        type: "GROUP", visibility: "PUBLIC",
      },
      select: { id: true, title: true, description: true, avatarKey: true, createdAt: true,
        _count: { select: { members: { where: { leftAt: null } } } } },
      orderBy: [{ lastMessageAt: "desc" }, { createdAt: "desc" }],
      take: 50,
    });
    const visible = groups.filter((group) => group._count.members > 0 &&
      (!query || (group.title ?? "").toLocaleLowerCase().includes(query.toLocaleLowerCase()) ||
       (group.description ?? "").toLocaleLowerCase().includes(query.toLocaleLowerCase())));
    return visible.map(({ _count, ...group }) => ({ ...group, memberCount: _count.members }));
  }

  async joinPublicGroup(conversationIdValue: unknown) {
    const conversationId = cleanString(conversationIdValue, 64);
    if (!/^[0-9a-f-]{36}$/i.test(conversationId)) throw new ApiError(422, "VALIDATION_FAILED", "Group ID is invalid.");
    const group = await this.db.conversation.findFirst({
      where: { id: conversationId, type: "GROUP", visibility: "PUBLIC" },
      select: { id: true, title: true },
    });
    if (!group) throw new ApiError(404, "NOT_FOUND", "Public group not found.");
    const memberIdsNow = (await this.db.conversationMember.findMany({ where: { conversationId, leftAt: null }, select: { userId: true } })).map((member) => member.userId);
    const blocked = await this.db.userBlock.findFirst({
      where: { OR: [
        { actorId: this.userId, targetUserId: { in: memberIdsNow } },
        { actorId: { in: memberIdsNow }, targetUserId: this.userId },
      ] },
      select: { id: true },
    });
    if (blocked) throw new ApiError(403, "FORBIDDEN", "You cannot join this group.");
    const existing = await this.db.conversationMember.findUnique({ where: { conversationId_userId: { conversationId, userId: this.userId } }, select: { leftAt: true } });
    if (existing?.leftAt === null) return { conversationId, memberIds: [this.userId], joined: false };
    await this.db.conversationMember.upsert({
      where: { conversationId_userId: { conversationId, userId: this.userId } },
      create: { conversationId, userId: this.userId, role: "MEMBER" },
      update: { leftAt: null, joinedAt: new Date(), role: "MEMBER" },
    });
    const user = await this.db.user.findUnique({ where: { id: this.userId }, select: { displayName: true } });
    await this.createGroupSystemMessage(conversationId, `${user?.displayName || "Участник"} присоединился(ась) к открытой группе`);
    const memberIds = (await this.db.conversationMember.findMany({ where: { conversationId, leftAt: null }, select: { userId: true } })).map((item) => item.userId);
    return { conversationId, memberIds, joined: true };
  }

  async joinGroupByInvite(inviteCodeValue: string) {
    const inviteCode = cleanString(inviteCodeValue, 64);
    const group = await this.db.conversation.findFirst({ where: { type: "GROUP", inviteCode }, select: { id: true, title: true } });
    if (!group) throw new ApiError(404, "NOT_FOUND", "Invite link is invalid or expired.");
    const existing = await this.db.conversationMember.findUnique({ where: { conversationId_userId: { conversationId: group.id, userId: this.userId } }, select: { leftAt: true } });
    if (existing && existing.leftAt === null) return { conversationId: group.id, memberIds: [this.userId], joined: false };
    await this.db.conversationMember.upsert({
      where: { conversationId_userId: { conversationId: group.id, userId: this.userId } },
      create: { conversationId: group.id, userId: this.userId, role: "MEMBER" },
      update: { leftAt: null, joinedAt: new Date(), role: "MEMBER" },
    });
    const user = await this.db.user.findUnique({ where: { id: this.userId }, select: { displayName: true } });
    await this.createGroupSystemMessage(group.id, `${user?.displayName || "Участник"} присоединился(ась) по ссылке`);
    const memberIds = (await this.db.conversationMember.findMany({ where: { conversationId: group.id, leftAt: null }, select: { userId: true } })).map((item) => item.userId);
    return { conversationId: group.id, memberIds, joined: true };
  }

  async createDirectConversation(value: unknown) {
    if (!isRecord(value)) throw new ApiError(422, "VALIDATION_FAILED", "Conversation details are invalid.");
    const targetUserId = cleanString(value.userId, 64);
    if (!targetUserId || targetUserId === this.userId) throw new ApiError(422, "VALIDATION_FAILED", "Select a valid user.");
    const target = await this.db.user.findFirst({
      where: { id: targetUserId, isActive: true, isBot: false },
      select: { id: true, messagesFrom: true, contacts: { where: { targetUserId: this.userId }, take: 1, select: { id: true } } },
    });
    if (!target) throw new ApiError(404, "NOT_FOUND", "User not found.");
    const blocked = await this.db.userBlock.findFirst({
      where: { OR: [{ actorId: this.userId, targetUserId }, { actorId: targetUserId, targetUserId: this.userId }] },
      select: { id: true },
    });
    if (blocked) throw new ApiError(403, "UNAUTHORIZED", "Conversation cannot be created.");
    // Serialize creation for this unordered user pair. This prevents two
    // simultaneous requests (e.g. both users opening each other) from making
    // duplicate DIRECT conversations without requiring a destructive data migration.
    const pairKey = [this.userId, targetUserId].sort().join(":");
    return this.db.$transaction(async (tx) => {
      // The lock function returns "void", which the database driver cannot read back; cast it to text.
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${pairKey}, 0))::text AS locked`;
      const existing = await tx.conversation.findFirst({
        where: { type: "DIRECT", AND: [
          { members: { some: { userId: this.userId, leftAt: null } } },
          { members: { some: { userId: targetUserId, leftAt: null } } },
        ] },
        select: { id: true },
      });
      if (existing) return { id: existing.id, created: false };
      // "Who can write to me first" applies only to starting a new chat.
      const messagesFrom = toAudience(target.messagesFrom);
      if (messagesFrom === "NOBODY" || (messagesFrom === "CONTACTS" && !(target.contacts ?? []).length)) {
        throw new ApiError(403, "PRIVACY_RESTRICTED", "This person limits who can write to them first.");
      }
      const conversation = await tx.conversation.create({
        data: { type: "DIRECT", members: { create: [
          { userId: this.userId, role: "OWNER" }, { userId: targetUserId, role: "MEMBER" },
        ] } },
        select: { id: true },
      });
      return { id: conversation.id, created: true };
    });
  }

  async listMessages(conversationIdValue: unknown, beforeValue?: unknown) {
    const conversationId = cleanString(conversationIdValue, 64);
    if (!conversationId) throw new ApiError(422, "VALIDATION_FAILED", "Conversation ID is required.");
    await this.requireMembership(conversationId);
    const deliveredAt = new Date();
    await this.db.messageReceipt.updateMany({
      where: { userId: this.userId, status: "SENT", message: { conversationId, senderId: { not: this.userId } } },
      data: { status: "DELIVERED", deliveredAt: deliveredAt },
    });
    const before = typeof beforeValue === "string" ? new Date(beforeValue) : null;
    const rows = await this.db.message.findMany({
      // Messages this person deleted "for me" are left out.
      where: { conversationId, hiddenFor: { none: { userId: this.userId } }, ...notExpired(deliveredAt), ...(before && !Number.isNaN(before.getTime()) ? { createdAt: { lt: before } } : {}) },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 50,
      include: {
        sender: { select: { id: true, username: true, displayName: true, sallamGoNumber: true, avatarKey: true } },
        replyTo: { select: {
          id: true, conversationId: true, senderId: true, kind: true, text: true, deletedAt: true,
          sender: { select: { id: true, username: true, displayName: true } },
        } },
        attachments: { select: { id: true, fileName: true, mimeType: true, sizeBytes: true, width: true, height: true, durationMs: true } },
        receipts: { select: { userId: true, status: true, deliveredAt: true, readAt: true } },
        reactions: { select: { userId: true, emoji: true } },
        botMarkup: { select: { replyMarkup: true } },
        poll: { select: { id: true, question: true, options: true, isAnonymous: true, allowsMultipleAnswers: true, isClosed: true, closedAt: true, votes: { select: { optionIds: true } } } },
      },
    });
    return rows.reverse().map((message) => ({
      ...message,
      ...(message.botMarkup ? { reply_markup: message.botMarkup.replyMarkup } : {}),
      replyTo: message.replyTo?.conversationId === conversationId ? message.replyTo : null,
      attachments: (message.attachments ?? []).map((attachment) => ({ ...attachment, sizeBytes: Number(attachment.sizeBytes) })),
      ...(message.poll ? { poll: serializePollForMessage(message.poll) } : {}),
    }));
  }


  async syncMessages(conversationIdValue: unknown, cursorValue?: unknown) {
    const conversationId = cleanString(conversationIdValue, 64);
    if (!conversationId) throw new ApiError(422, "VALIDATION_FAILED", "Conversation ID is required.");
    await this.requireMembership(conversationId);
    const deliveredAt = new Date();
    await this.db.messageReceipt.updateMany({
      where: { userId: this.userId, status: "SENT", message: { conversationId, senderId: { not: this.userId } } },
      data: { status: "DELIVERED", deliveredAt },
    });

    // Cursor format is an ISO timestamp followed by the message UUID.
    // The pair provides a stable total order even when messages share a timestamp.
    let cursor: { createdAt: Date; id: string } | null = null;
    if (cursorValue !== undefined && cursorValue !== null && cursorValue !== "") {
      if (typeof cursorValue !== "string" || cursorValue.length > 200) {
        throw new ApiError(422, "VALIDATION_FAILED", "Message cursor is invalid.");
      }
      const separator = cursorValue.indexOf("~");
      const timestamp = separator > 0 ? cursorValue.slice(0, separator) : "";
      const id = separator > 0 ? cursorValue.slice(separator + 1) : "";
      const createdAt = new Date(timestamp);
      if (!timestamp || Number.isNaN(createdAt.getTime()) || !/^[0-9a-f-]{8,64}$/i.test(id)) {
        throw new ApiError(422, "VALIDATION_FAILED", "Message cursor is invalid.");
      }
      cursor = { createdAt, id };
    }

    const rows = await this.db.message.findMany({
      where: {
        conversationId,
        hiddenFor: { none: { userId: this.userId } },
        AND: [
          notExpired(deliveredAt),
          ...(cursor ? [{
            OR: [
              { createdAt: { gt: cursor.createdAt } },
              { createdAt: cursor.createdAt, id: { gt: cursor.id } },
            ],
          }] : []),
        ],
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: 101,
      include: {
        sender: { select: { id: true, username: true, displayName: true, sallamGoNumber: true, avatarKey: true } },
        replyTo: { select: {
          id: true, conversationId: true, senderId: true, kind: true, text: true, deletedAt: true,
          sender: { select: { id: true, username: true, displayName: true } },
        } },
        attachments: { select: { id: true, fileName: true, mimeType: true, sizeBytes: true, width: true, height: true, durationMs: true } },
        receipts: { where: { userId: this.userId }, select: { status: true, deliveredAt: true, readAt: true } },
        reactions: { select: { userId: true, emoji: true } },
        botMarkup: { select: { replyMarkup: true } },
        poll: { select: { id: true, question: true, options: true, isAnonymous: true, allowsMultipleAnswers: true, isClosed: true, closedAt: true, votes: { select: { optionIds: true } } } },
      },
    });
    const hasMore = rows.length > 100;
    const messages = hasMore ? rows.slice(0, 100) : rows;
    const safeMessages = messages.map((message) => ({
      ...message,
      ...(message.botMarkup ? { reply_markup: message.botMarkup.replyMarkup } : {}),
      replyTo: message.replyTo?.conversationId === conversationId ? message.replyTo : null,
      attachments: (message.attachments ?? []).map((attachment) => ({ ...attachment, sizeBytes: Number(attachment.sizeBytes) })),
      ...(message.poll ? { poll: serializePollForMessage(message.poll) } : {}),
    }));
    const last = messages[messages.length - 1];
    // Receipt state changes independently of message creation, so return a
    // bounded snapshot of this user's outgoing receipts on every sync.
    const outgoing = await this.db.message.findMany({
      where: { conversationId, senderId: this.userId },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 200,
      select: { id: true, receipts: { select: { userId: true, status: true, deliveredAt: true, readAt: true } } },
    });
    // Reactions change on old messages too, so every sync carries the current ones.
    const reactionUpdates = await this.db.messageReaction.findMany({
      where: { message: { conversationId } },
      orderBy: { createdAt: "desc" },
      take: 500,
      select: { messageId: true, userId: true, emoji: true },
    });
    return {
      messages: safeMessages,
      reactionUpdates,
      receiptUpdates: outgoing.map((message) => ({ messageId: message.id, receipts: message.receipts })),
      hasMore,
      nextCursor: last ? `${last.createdAt.toISOString()}~${last.id}` : cursorValue ?? null,
    };
  }

  private async loadFullMessage(id: string, conversationId: string) {
    const message = await this.db.message.findUnique({
      where: { id },
      include: {
        sender: { select: { id: true, username: true, displayName: true, sallamGoNumber: true, avatarKey: true } },
        replyTo: { select: {
          id: true, conversationId: true, senderId: true, kind: true, text: true, deletedAt: true,
          sender: { select: { id: true, username: true, displayName: true } },
        } },
        attachments: { select: { id: true, fileName: true, mimeType: true, sizeBytes: true, width: true, height: true, durationMs: true } },
        receipts: { select: { userId: true, status: true, deliveredAt: true, readAt: true } },
        reactions: { select: { userId: true, emoji: true } },
        botMarkup: { select: { replyMarkup: true } },
        poll: { select: { id: true, question: true, options: true, isAnonymous: true, allowsMultipleAnswers: true, isClosed: true, closedAt: true, votes: { select: { optionIds: true } } } },
      },
    });
    if (!message) return null;
    return {
      ...message,
      ...(message.botMarkup ? { reply_markup: message.botMarkup.replyMarkup } : {}),
      replyTo: message.replyTo?.conversationId === conversationId ? message.replyTo : null,
      attachments: (message.attachments ?? []).map((attachment) => ({ ...attachment, sizeBytes: Number(attachment.sizeBytes) })),
      ...(message.poll ? { poll: serializePollForMessage(message.poll) } : {}),
    };
  }

  async assertPlaintextAllowed(conversationIdValue: unknown): Promise<void> {
    const conversationId = cleanString(conversationIdValue, 64);
    if (!conversationId) throw new ApiError(422, "VALIDATION_FAILED", "Conversation ID is required.");
    const conversation = await this.db.conversation.findFirst({
      where: { id: conversationId, members: { some: { userId: this.userId, leftAt: null } } },
      select: { encryptionMode: true },
    });
    if (!conversation) throw new ApiError(404, "NOT_FOUND", "Conversation not found.");
    if (conversation.encryptionMode === "E2EE") {
      throw new ApiError(409, "E2EE_REQUIRED", "This conversation requires the encrypted message transport.");
    }
  }

  async sendMessage(value: unknown, realtimeContext?: { sender: RealtimeSender }, preparedMedia?: { storageKey: string; fileName: string; mimeType: string; sizeBytes: number; width?: number; height?: number; durationMs?: number } | Array<{ storageKey: string; fileName: string; mimeType: string; sizeBytes: number; width?: number; height?: number; durationMs?: number }>) {
    if (!isRecord(value)) throw new ApiError(422, "VALIDATION_FAILED", "Message details are invalid.");
    const conversationId = cleanString(value.conversationId, 64);
    const clientMessageId = cleanString(value.clientMessageId, 128);
    const text = typeof value.text === "string" ? value.text.trim() : "";
    const replyToId = cleanString(value.replyToId, 64);
    const isForwarded = value.isForwarded === true;
    if (text.length > 4000) throw new ApiError(422, "VALIDATION_FAILED", "Message text must not exceed 4000 characters.");
    if (!conversationId || !clientMessageId || (!text && !["IMAGE", "VIDEO", "FILE", "VOICE", "AUDIO"].includes(String(value.kind)))) {
      throw new ApiError(422, "VALIDATION_FAILED", "Message details are invalid.");
    }
    if (!/^[a-zA-Z0-9._:-]{8,128}$/.test(clientMessageId)) throw new ApiError(422, "VALIDATION_FAILED", "Client message ID is invalid.");

    const timingStartedAt = performance.now();
    const timing: Record<string, number | string> = { operation: "send_message" };
    const recordTiming = () => console.log("[SALLAM_CHAT_QUERY_TIMING]", JSON.stringify({
      ...timing, totalMs: Math.round((performance.now() - timingStartedAt) * 10) / 10,
    }));

    // Load membership and every active recipient once. Reuse that snapshot
    // for block checks and receipt creation instead of querying members again
    // inside the write transaction.
    const conversationStartedAt = performance.now();
    const conversation = await this.db.conversation.findFirst({
      where: {
        id: conversationId,
        members: { some: { userId: this.userId, leftAt: null } },
      },
      select: {
        type: true,
        encryptionMode: true,
        disappearAfterSeconds: true,
        members: {
          where: { leftAt: null, userId: { not: this.userId } },
          select: { userId: true },
        },
      },
    });
    timing.conversationLookupMs = Math.round((performance.now() - conversationStartedAt) * 10) / 10;
    if (!conversation) throw new ApiError(404, "NOT_FOUND", "Conversation not found.");
    if (conversation.encryptionMode === "E2EE") {
      throw new ApiError(409, "E2EE_REQUIRED", "This conversation requires the encrypted message transport.");
    }
    const recipientIds = conversation.members.map((member) => member.userId);
    if (conversation.type === "DIRECT" && recipientIds.length) {
      const blockStartedAt = performance.now();
      const block = await this.db.userBlock.findFirst({
        where: {
          OR: recipientIds.flatMap((peerId) => [
            { actorId: this.userId, targetUserId: peerId },
            { actorId: peerId, targetUserId: this.userId },
          ]),
        },
        select: { id: true },
      });
      timing.blockLookupMs = Math.round((performance.now() - blockStartedAt) * 10) / 10;
      if (block) throw new ApiError(403, "UNAUTHORIZED", "This conversation is unavailable.");
    } else {
      timing.blockLookupMs = 0;
    }

    const duplicateLookupStartedAt = performance.now();
    const existing = await this.db.message.findUnique({
      where: { senderId_clientMessageId: { senderId: this.userId, clientMessageId } },
      select: { id: true, conversationId: true },
    });
    timing.duplicateLookupMs = Math.round((performance.now() - duplicateLookupStartedAt) * 10) / 10;
    if (existing) {
      if (existing.conversationId !== conversationId) throw new ApiError(409, "CONFLICT", "This message ID was already used in another conversation.");
      const duplicateLoadStartedAt = performance.now();
      const duplicate = await this.loadFullMessage(existing.id, conversationId);
      timing.duplicateLoadMs = Math.round((performance.now() - duplicateLoadStartedAt) * 10) / 10;
      if (!duplicate) throw new ApiError(500, "INTERNAL_ERROR", "Previously sent message could not be loaded.");
      timing.outcome = "duplicate";
      recordTiming();
      return { ...duplicate, duplicate: true };
    }
    let replySnapshot: Record<string, unknown> | null = null;
    if (replyToId) {
      const replyStartedAt = performance.now();
      const reply = await this.db.message.findFirst({
        where: { id: replyToId, conversationId },
        select: {
          id: true, conversationId: true, senderId: true, kind: true, text: true, deletedAt: true,
          sender: { select: { id: true, username: true, displayName: true } },
        },
      });
      timing.replyLookupMs = Math.round((performance.now() - replyStartedAt) * 10) / 10;
      if (!reply) throw new ApiError(422, "VALIDATION_FAILED", "Reply target is invalid.");
      replySnapshot = reply;
    }
    if (!replyToId) timing.replyLookupMs = 0;
    const kind = ["TEXT", "IMAGE", "VIDEO", "AUDIO", "VOICE", "FILE"].includes(String(value.kind)) ? value.kind as "TEXT" | "IMAGE" | "VIDEO" | "AUDIO" | "VOICE" | "FILE" : "TEXT";
    try {
      const transactionStartedAt = performance.now();
      const created = await this.db.$transaction(async (tx) => {
        // Nested receipt creation and relation loading are folded into the
        // message INSERT. This removes the member lookup, createMany and
        // follow-up message SELECT from the critical delivery path.
        const messageCreateStartedAt = performance.now();
        const lifetime = conversation.disappearAfterSeconds;
        const createData = {
          ...(lifetime ? { expiresAt: new Date(Date.now() + lifetime * 1000) } : {}),
          conversationId,
          senderId: this.userId,
          clientMessageId,
          kind,
          isForwarded,
          ...(text ? { text } : {}),
          ...(typeof value.originalText === "string" ? { originalText: value.originalText } : {}),
          ...(typeof value.translatedFrom === "string" ? { translatedFrom: value.translatedFrom } : {}),
          ...(typeof value.translatedTo === "string" ? { translatedTo: value.translatedTo } : {}),
          ...(replyToId ? { replyToId } : {}),
          ...(recipientIds.length ? {
            receipts: {
              create: recipientIds.map((userId) => ({ userId, status: "SENT" as const })),
            },
          } : {}),
        };
        // The realtime gateway already has the sender snapshot from the
        // authenticated session lookup, and the reply target was validated
        // above. Build this new-message payload from those snapshots instead
        // of making Prisma issue separate relation SELECTs after the INSERT.
        const fullMessage = realtimeContext?.sender
          ? {
              ...(await tx.message.create({
                data: createData,
                select: {
                  id: true, conversationId: true, senderId: true, clientMessageId: true, replyToId: true,
                  kind: true, text: true, originalText: true, translatedFrom: true, translatedTo: true, ciphertext: true, encryptionVersion: true, isForwarded: true, editedAt: true,
                  deletedAt: true, expiresAt: true, createdAt: true, updatedAt: true,
                },
              })),
              sender: realtimeContext.sender,
              replyTo: replySnapshot,
              attachments: [],
              receipts: recipientIds.map((userId) => ({
                userId, status: "SENT" as const, deliveredAt: null, readAt: null,
              })),
            }
          : await tx.message.create({
              data: createData,
              include: {
                sender: { select: { id: true, username: true, displayName: true, sallamGoNumber: true, avatarKey: true } },
                replyTo: { select: {
                  id: true, conversationId: true, senderId: true, kind: true, text: true, deletedAt: true,
                  sender: { select: { id: true, username: true, displayName: true } },
                } },
                attachments: { select: { id: true, fileName: true, mimeType: true, sizeBytes: true, width: true, height: true, durationMs: true } },
                receipts: { select: { userId: true, status: true, deliveredAt: true, readAt: true } },
              },
            });
        const preparedAttachments = preparedMedia ? (Array.isArray(preparedMedia) ? preparedMedia : [preparedMedia]) : [];
        const createdAttachments = preparedAttachments.length
          ? await tx.attachment.createManyAndReturn({
              data: preparedAttachments.map((item) => ({
                messageId: fullMessage.id,
                storageKey: item.storageKey,
                fileName: item.fileName,
                mimeType: item.mimeType,
                sizeBytes: BigInt(item.sizeBytes),
                ...(item.width !== undefined ? { width: item.width } : {}),
                ...(item.height !== undefined ? { height: item.height } : {}),
                ...(item.durationMs !== undefined ? { durationMs: item.durationMs } : {}),
              })),
              select: { id: true, fileName: true, mimeType: true, sizeBytes: true, width: true, height: true, durationMs: true },
            })
          : [];
        timing.transactionMessageCreateMs = Math.round((performance.now() - messageCreateStartedAt) * 10) / 10;
        const conversationUpdateStartedAt = performance.now();
        await tx.conversation.update({ where: { id: conversationId }, data: { lastMessageAt: fullMessage.createdAt } });
        timing.transactionConversationUpdateMs = Math.round((performance.now() - conversationUpdateStartedAt) * 10) / 10;
        return {
          ...fullMessage,
          replyTo: fullMessage.replyTo?.conversationId === conversationId ? fullMessage.replyTo : null,
          attachments: (createdAttachments.length ? createdAttachments : (fullMessage.attachments ?? [])).map((attachment) => ({ ...attachment, sizeBytes: Number(attachment.sizeBytes) })),
        };
      }, CHAT_MESSAGE_TRANSACTION_OPTIONS);
      timing.transactionMs = Math.round((performance.now() - transactionStartedAt) * 10) / 10;
      recordTiming();
      return { ...created, duplicate: false };
    } catch (error) {
      // Two retries can race past the initial lookup. The unique sender/client
      // ID constraint is the final idempotency gate; return the committed row.
      const isUniqueConflict = typeof error === "object" && error !== null &&
        "code" in error && (error as { code?: unknown }).code === "P2002";
      if (!isUniqueConflict) throw error;
      const duplicate = await this.db.message.findUnique({
        where: { senderId_clientMessageId: { senderId: this.userId, clientMessageId } },
        select: { id: true, conversationId: true },
      });
      if (!duplicate) throw error;
      if (duplicate.conversationId !== conversationId) {
        throw new ApiError(409, "CONFLICT", "This message ID was already used in another conversation.");
      }
      const duplicateLoadStartedAt = performance.now();
      const fullDuplicate = await this.loadFullMessage(duplicate.id, conversationId);
      timing.duplicateLoadMs = Math.round((performance.now() - duplicateLoadStartedAt) * 10) / 10;
      if (!fullDuplicate) throw error;
      timing.outcome = "duplicate_race";
      recordTiming();
      return { ...fullDuplicate, duplicate: true };
    }
  }

  async markRead(value: unknown) {
    if (!isRecord(value)) throw new ApiError(422, "VALIDATION_FAILED", "Read receipt details are invalid.");
    const conversationId = cleanString(value.conversationId, 64);
    if (!conversationId) throw new ApiError(422, "VALIDATION_FAILED", "Conversation ID is required.");
    const timingStartedAt = performance.now();
    const timing: Record<string, number | string> = { operation: "mark_read" };
    const membershipStartedAt = performance.now();
    await this.requireMembership(conversationId);
    timing.membershipLookupMs = Math.round((performance.now() - membershipStartedAt) * 10) / 10;
    const now = new Date();
    const transactionStartedAt = performance.now();
    await this.db.$transaction([
      this.db.conversationMember.updateMany({ where: { conversationId, userId: this.userId, leftAt: null }, data: { lastReadAt: now } }),
      this.db.messageReceipt.updateMany({
        where: { userId: this.userId, status: { not: "READ" }, message: { conversationId, senderId: { not: this.userId } } },
        data: { status: "READ", readAt: now, deliveredAt: now },
      }),
    ]);
    timing.receiptTransactionMs = Math.round((performance.now() - transactionStartedAt) * 10) / 10;
    const readbackStartedAt = performance.now();
    const updatedMessages = await this.db.message.findMany({
      where: {
        conversationId,
        senderId: { not: this.userId },
        // Only messages for which this account has a receipt can affect its read state.
        receipts: { some: { userId: this.userId } },
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 200,
      select: {
        id: true,
        senderId: true,
        receipts: { select: { userId: true, status: true, deliveredAt: true, readAt: true } },
        reactions: { select: { userId: true, emoji: true } },
      },
    });
    timing.receiptReadbackMs = Math.round((performance.now() - readbackStartedAt) * 10) / 10;
    timing.totalMs = Math.round((performance.now() - timingStartedAt) * 10) / 10;
    console.log("[SALLAM_CHAT_QUERY_TIMING]", JSON.stringify(timing));
    return {
      conversationId,
      readAt: now.toISOString(),
      receiptUpdates: updatedMessages.map((message) => ({ messageId: message.id, senderId: message.senderId, receipts: message.receipts })),
    };
  }
}
