import type { PrismaClient } from "../generated/prisma/client";
import { ApiError } from "./api-error";
import { generateOpaqueToken, hashOpaqueToken } from "./auth-crypto";

type Db = PrismaClient;
type BotView = {
  id: string; owner_user_id: string; username: string; display_name: string; about: string;
  is_active: boolean; created_at: string; updated_at: string; webhook_url?: string;
  webhook_last_status?: number; webhook_last_error?: string; webhook_last_delivery_at?: string;
  provision_status: "ready";
};
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown, max: number) => typeof value === "string" ? value.trim().slice(0, max) : "";
const sha256 = async (value: string) => {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
};
const toView = (bot: any): BotView => ({
  id: bot.id, owner_user_id: bot.ownerUserId, username: bot.username, display_name: bot.displayName,
  about: bot.about, is_active: bot.isActive, created_at: bot.createdAt.toISOString(),
  updated_at: bot.updatedAt.toISOString(), ...(bot.webhookUrl ? { webhook_url: bot.webhookUrl } : {}),
  ...(bot.webhookLastStatus !== null ? { webhook_last_status: bot.webhookLastStatus } : {}),
  ...(bot.webhookLastError ? { webhook_last_error: bot.webhookLastError } : {}),
  ...(bot.webhookLastDeliveryAt ? { webhook_last_delivery_at: bot.webhookLastDeliveryAt.toISOString() } : {}),
  provision_status: "ready",
});

export class BotService {
  constructor(private readonly db: Db, private readonly ownerUserId: string) {}

  async list() {
    const bots = await this.db.bot.findMany({ where: { ownerUserId: this.ownerUserId }, orderBy: { createdAt: "desc" } });
    return bots.map(toView);
  }

  async create(value: unknown) {
    if (!record(value)) throw new ApiError(422, "VALIDATION_FAILED", "Bot details are invalid.");
    const displayName = text(value.display_name, 80);
    const username = text(value.username, 32).toLowerCase();
    const about = text(value.about, 500);
    if (!displayName || !/^[a-z][a-z0-9_]{4,31}$/.test(username)) {
      throw new ApiError(422, "VALIDATION_FAILED", "Bot name or username is invalid. Username must contain 5–32 letters, digits or underscores.");
    }
    if (await this.db.bot.findUnique({ where: { username }, select: { id: true } })) {
      throw new ApiError(409, "CONFLICT", "This bot username is already taken.");
    }
    const apiToken = "sgo_bot_" + generateOpaqueToken();
    // Allocate a first-class, non-login sender identity in the same transaction
    // as the Bot record. Message.senderId remains the existing User foreign key.
    const tokenHash = await hashOpaqueToken(apiToken);
    const bot = await this.db.$transaction(async (tx) => {
      const allocated = await tx.$queryRaw<Array<{ value: string }>>`SELECT nextval('sallam_go_number_seq')::text AS value`;
      const sequenceValue = allocated[0]?.value;
      if (!sequenceValue || !/^[0-9]{9}$/.test(sequenceValue)) {
        throw new ApiError(500, "INTERNAL_ERROR", "SALLAM-Go number sequence is unavailable.");
      }
      const runtimeUser = await tx.user.create({
        data: {
          username: "bot_" + crypto.randomUUID().replace(/-/g, "").slice(0, 27),
          displayName,
          sallamGoNumber: `+999${sequenceValue}`,
          passwordHash: "bot-principal$" + generateOpaqueToken(),
          isBot: true,
          isActive: true,
        },
        select: { id: true },
      });
      return tx.bot.create({ data: {
        ownerUserId: this.ownerUserId, runtimeUserId: runtimeUser.id, username, displayName, about,
        apiTokenHash: tokenHash, apiTokenPrefix: apiToken.slice(0, 16),
      } });
    });
    return { bot: toView(bot), api_token: apiToken };
  }

  async openChat(botId: string, requesterUserId = this.ownerUserId) {
    const bot = await this.db.bot.findFirst({
      where: { id: botId, isActive: true },
      select: { id: true, ownerUserId: true, runtimeUserId: true, isActive: true },
    });
    if (!bot || !bot.runtimeUserId) throw new ApiError(404, "NOT_FOUND", "Bot not found.");
    const [requester, runtimeUser] = await Promise.all([
      this.db.user.findFirst({
        where: { id: requesterUserId, isActive: true, isBot: false },
        select: { id: true },
      }),
      this.db.user.findFirst({
        where: { id: bot.runtimeUserId, isActive: true, isBot: true },
        select: { id: true },
      }),
    ]);
    if (!requester) throw new ApiError(401, "UNAUTHORIZED", "A valid SALLAM user session is required.");
    if (!runtimeUser) throw new ApiError(409, "CONFLICT", "This bot identity is unavailable.");

    const blocked = await this.db.userBlock.findFirst({
      where: { OR: [
        { actorId: requesterUserId, targetUserId: runtimeUser.id },
        { actorId: runtimeUser.id, targetUserId: requesterUserId },
      ] },
      select: { id: true },
    });
    if (blocked) throw new ApiError(403, "FORBIDDEN", "This bot conversation is unavailable.");

    // Serialize creation for each human/bot pair. A bot may be contacted by
    // multiple users; the owner-only management boundary remains unchanged.
    const pairKey = [requesterUserId, runtimeUser.id].sort().join(":");
    return this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${pairKey}, 0))::text AS locked`;
      const existing = await tx.conversation.findFirst({
        where: { type: "DIRECT", AND: [
          { members: { some: { userId: requesterUserId, leftAt: null } } },
          { members: { some: { userId: runtimeUser.id, leftAt: null } } },
        ] },
        select: { id: true },
      });
      if (existing) return { conversationId: existing.id, created: false };
      const conversation = await tx.conversation.create({
        data: { type: "DIRECT", members: { create: [
          { userId: requesterUserId, role: "OWNER" },
          { userId: runtimeUser.id, role: "MEMBER" },
        ] } },
        select: { id: true },
      });
      return { conversationId: conversation.id, created: true };
    });
  }

  async update(botId: string, value: unknown) {
    if (!record(value)) throw new ApiError(422, "VALIDATION_FAILED", "Bot details are invalid.");
    const current = await this.ownedBot(botId);
    const data: { displayName?: string; username?: string; about?: string } = {};
    if ("display_name" in value) {
      const displayName = text(value.display_name, 80);
      if (!displayName) throw new ApiError(422, "VALIDATION_FAILED", "Bot name is required.");
      data.displayName = displayName;
    }
    if ("username" in value) {
      const username = text(value.username, 32).toLowerCase();
      if (!/^[a-z][a-z0-9_]{4,31}$/.test(username)) throw new ApiError(422, "VALIDATION_FAILED", "Bot username is invalid.");
      const conflict = await this.db.bot.findFirst({ where: { username, id: { not: current.id } }, select: { id: true } });
      if (conflict) throw new ApiError(409, "CONFLICT", "This bot username is already taken.");
      data.username = username;
    }
    if ("about" in value) data.about = text(value.about, 500);
    if (!Object.keys(data).length) throw new ApiError(422, "VALIDATION_FAILED", "No supported bot fields were supplied.");
    const updated = await this.db.$transaction(async (tx) => {
      const bot = await tx.bot.update({ where: { id: current.id }, data });
      // Keep the SALLAM conversation sender profile in sync with the bot card.
      if (data.displayName && current.runtimeUserId) {
        await tx.user.updateMany({
          where: { id: current.runtimeUserId, isBot: true },
          data: { displayName: data.displayName },
        });
      }
      return bot;
    });
    return toView(updated);
  }

  async delete(botId: string) {
    const bot = await this.ownedBot(botId);
    const now = new Date();
    await this.db.$transaction(async (tx) => {
      if (bot.runtimeUserId) {
        // Retain message history and sender identity, but detach the deleted bot
        // from active chats so it cannot remain as an orphaned group participant.
        await tx.conversationMember.updateMany({
          where: { userId: bot.runtimeUserId, leftAt: null },
          data: { leftAt: now },
        });
        await tx.user.updateMany({
          where: { id: bot.runtimeUserId, isBot: true },
          data: { isActive: false },
        });
      }
      // BotUpdate rows cascade with Bot; the human owner and chat history do not.
      await tx.bot.delete({ where: { id: bot.id } });
    });
    return toView({ ...bot, isActive: false });
  }

  async regenerateToken(botId: string) {
    const bot = await this.ownedBot(botId);
    const apiToken = "sgo_bot_" + generateOpaqueToken();
    const updated = await this.db.bot.update({ where: { id: bot.id }, data: {
      apiTokenHash: await hashOpaqueToken(apiToken), apiTokenPrefix: apiToken.slice(0, 16), apiTokenRevokedAt: null,
    } });
    return { bot: toView(updated), api_token: apiToken };
  }

  async revokeToken(botId: string) {
    const bot = await this.ownedBot(botId);
    return toView(await this.db.bot.update({ where: { id: bot.id }, data: {
      apiTokenHash: null, apiTokenPrefix: null, apiTokenRevokedAt: new Date(),
    } }));
  }

  async setWebhook(botId: string, value: unknown) {
    if (!record(value)) throw new ApiError(422, "VALIDATION_FAILED", "Webhook details are invalid.");
    const url = text(value.url, 2048);
    const secret = typeof value.secret === "string" ? value.secret : "";
    let parsed: URL;
    try { parsed = new URL(url); } catch { throw new ApiError(422, "VALIDATION_FAILED", "Webhook URL is invalid."); }
    if (parsed.protocol !== "https:" || !parsed.hostname || parsed.username || parsed.password ||
        parsed.hostname === "localhost" || parsed.hostname.endsWith(".localhost") || parsed.hostname.endsWith(".local") ||
        parsed.hostname.endsWith(".internal") || parsed.hostname === "metadata.google.internal" ||
        /^\d{1,3}(?:\.\d{1,3}){3}$/.test(parsed.hostname) || parsed.hostname.includes(":") ||
        !secret || secret.length < 16 || secret.length > 256) {
      throw new ApiError(422, "VALIDATION_FAILED", "Webhook must use HTTPS and a secret of 16–256 characters.");
    }
    const bot = await this.ownedBot(botId);
    return toView(await this.db.bot.update({ where: { id: bot.id }, data: { webhookUrl: url, webhookSecretHash: await sha256(secret), webhookLastError: null } }));
  }

  async deleteWebhook(botId: string) {
    const bot = await this.ownedBot(botId);
    return toView(await this.db.bot.update({ where: { id: bot.id }, data: {
      webhookUrl: null, webhookSecretHash: null, webhookLastStatus: null, webhookLastError: null, webhookLastDeliveryAt: null,
    } }));
  }

  async createUpdate(botId: string, value: unknown, type: "message" | "test") {
    if (!record(value)) throw new ApiError(422, "VALIDATION_FAILED", "Update payload is invalid.");
    const chatId = text(value.chat_id, 128);
    const message = text(value.text, 4000);
    if (!chatId || !message) throw new ApiError(422, "VALIDATION_FAILED", "Chat ID and message text are required.");
    const bot = await this.ownedBot(botId);
    const allocated = await this.db.bot.update({ where: { id: bot.id }, data: { nextUpdateId: { increment: 1 } }, select: { nextUpdateId: true } });
    const updateId = allocated.nextUpdateId - 1;
    const payload = {
      update_id: updateId,
      type,
      chat_id: chatId,
      text: message,
      ...(typeof value.message_id === "string" && value.message_id.length <= 64 ? { message_id: value.message_id } : {}),
      ...(typeof value.from_user_id === "string" && value.from_user_id.length <= 64 ? { from_user_id: value.from_user_id } : {}),
      created_at: typeof value.created_at === "string" && value.created_at.length <= 40
        ? value.created_at
        : new Date().toISOString(),
    };
    const saved = await this.db.botUpdate.create({ data: { botId: bot.id, updateId, type, payload } });
    return { update_id: saved.updateId, type: saved.type, payload: saved.payload, created_at: saved.createdAt.toISOString(), webhook: bot.webhookUrl && bot.webhookSecretHash ? { url: bot.webhookUrl, secretHash: bot.webhookSecretHash } : null };
  }

  /**
   * Serializes webhook delivery per bot and always sends the oldest pending
   * update first. Failed deliveries stay in BotUpdate for the scheduled retry.
   * The transaction-scoped advisory lock prevents concurrent requests and the
   * scheduled dispatcher from delivering later updates out of order.
   */
  async deliverPendingWebhook(botId: string): Promise<boolean> {
    return this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${botId}, 0))`;
      const bot = await tx.bot.findFirst({
        where: { id: botId, ownerUserId: this.ownerUserId, isActive: true },
        select: { id: true, webhookUrl: true, webhookSecretHash: true, webhookLastError: true, webhookLastDeliveryAt: true },
      });
      if (!bot?.webhookUrl || !bot.webhookSecretHash) return false;
      // A failed attempt is retried by the minute cron, not on every new chat message.
      if (bot.webhookLastError && bot.webhookLastDeliveryAt &&
          Date.now() - bot.webhookLastDeliveryAt.getTime() < 60_000) return false;

      const pending = await tx.botUpdate.findFirst({
        where: { botId },
        orderBy: { updateId: "asc" },
        select: { updateId: true, payload: true },
      });
      if (!pending) return false;

      const body = JSON.stringify(pending.payload);
      let status = 0;
      let error: string | null = null;
      try {
        const key = await crypto.subtle.importKey(
          "raw",
          new TextEncoder().encode(bot.webhookSecretHash),
          { name: "HMAC", hash: "SHA-256" },
          false,
          ["sign"],
        );
        const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body));
        const hex = Array.from(new Uint8Array(signature), (byte) => byte.toString(16).padStart(2, "0")).join("");
        const response = await fetch(bot.webhookUrl, {
          method: "POST",
          headers: { "content-type": "application/json", "x-sallam-signature": "sha256=" + hex },
          body,
          redirect: "error",
          signal: AbortSignal.timeout(8000),
        });
        status = response.status;
        if (!response.ok) {
          error = "Webhook returned HTTP " + response.status;
          await response.body?.cancel().catch(() => undefined);
        } else {
          await response.body?.cancel().catch(() => undefined);
          await tx.botUpdate.deleteMany({ where: { botId, updateId: pending.updateId } });
        }
      } catch (cause) {
        error = cause instanceof Error ? cause.message.slice(0, 500) : "Webhook delivery failed.";
      }

      await tx.bot.updateMany({
        where: { id: botId, ownerUserId: this.ownerUserId },
        data: {
          webhookLastStatus: status || null,
          webhookLastError: error,
          webhookLastDeliveryAt: new Date(),
        },
      });
      return status >= 200 && status < 300 && error === null;
    }, { maxWait: 5000, timeout: 15000 });
  }

  // Keep the existing call signature during the staged rollout; delivery is
  // now taken from the persisted queue, never from an untrusted caller payload.
  async deliverWebhook(botId: string, _url: string, _secretHash: string, _update: unknown) {
    await this.deliverPendingWebhook(botId);
  }

  private async ownedBot(botId: string) {
    const bot = await this.db.bot.findFirst({ where: { id: botId, ownerUserId: this.ownerUserId } });
    if (!bot) throw new ApiError(404, "NOT_FOUND", "Bot not found.");
    return bot;
  }
}
