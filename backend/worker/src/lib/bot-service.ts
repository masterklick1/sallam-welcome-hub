import type { PrismaClient } from "../generated/prisma/client";
import { ApiError } from "./api-error";
import { generateOpaqueToken, hashOpaqueToken } from "./auth-crypto";

type Db = PrismaClient;
type BotView = {
  id: string; owner_user_id: string; username: string; display_name: string; about: string;
  welcome_message: string; instructions: string; auto_reply_enabled: boolean;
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
  about: bot.about, welcome_message: bot.welcomeMessage ?? "",
  instructions: bot.instructions ?? "", auto_reply_enabled: bot.autoReplyEnabled ?? false, is_active: bot.isActive, created_at: bot.createdAt.toISOString(),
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

  async discover(query = "") {
    const normalized = query.trim().slice(0, 80);
    const bots = await this.db.bot.findMany({
      where: {
        isActive: true,
        runtimeUser: { is: { isActive: true, isBot: true } },
        ...(normalized ? { OR: [
          { displayName: { contains: normalized, mode: "insensitive" } },
          { username: { contains: normalized, mode: "insensitive" } },
          { about: { contains: normalized, mode: "insensitive" } },
        ] } : {}),
      },
      select: { id: true, username: true, displayName: true, about: true },
      orderBy: { createdAt: "desc" },
      take: 50,
    });
    return bots.map((bot) => ({ id: bot.id, username: bot.username, display_name: bot.displayName, about: bot.about }));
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

  async listCommands(botId: string) {
    const bot = await this.ownedBot(botId);
    return Array.isArray(bot.commands) ? bot.commands : [];
  }

  async listPublicCommands(botId: string) {
    const bot = await this.db.bot.findFirst({
      where: {
        id: botId,
        isActive: true,
        runtimeUser: { is: { isBot: true, isActive: true } },
      },
      select: { commands: true },
    });
    if (!bot) throw new ApiError(404, "NOT_FOUND", "Bot not found.");
    return Array.isArray(bot.commands) ? bot.commands : [];
  }

  async getUpdateQueueStatus(botId: string) {
    const bot = await this.ownedBot(botId);
    const [pendingCount, oldest] = await Promise.all([
      this.db.botUpdate.count({ where: { botId: bot.id } }),
      this.db.botUpdate.findFirst({
        where: { botId: bot.id },
        orderBy: { updateId: "asc" },
        select: { updateId: true, createdAt: true, deliveryAttempts: true, nextAttemptAt: true, lastDeliveryError: true },
      }),
    ]);
    return {
      mode: bot.webhookUrl ? "webhook" : "polling",
      webhook_url: bot.webhookUrl ?? null,
      pending_update_count: pendingCount,
      oldest_pending: oldest ? {
        update_id: oldest.updateId,
        created_at: oldest.createdAt.toISOString(),
        delivery_attempts: oldest.deliveryAttempts,
        next_attempt_at: oldest.nextAttemptAt?.toISOString() ?? null,
        last_error: oldest.lastDeliveryError,
      } : null,
      last_webhook_http_status: bot.webhookLastStatus,
      last_webhook_error: bot.webhookLastError,
      last_webhook_delivery_at: bot.webhookLastDeliveryAt?.toISOString() ?? null,
    };
  }
  async getAnalytics(botId: string, days: 7 | 30 = 7) {
    const bot = await this.ownedBot(botId);
    const now = new Date();
    const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const from = new Date(today.getTime() - (days - 1) * 86_400_000);
    const to = new Date(today.getTime() + 86_400_000);
    const messageWhere = bot.runtimeUserId ? {
      senderId: bot.runtimeUserId,
      createdAt: { gte: from, lt: to },
      deletedAt: null,
      conversation: { encryptionMode: "PLAINTEXT" as const },
    } : null;
    const [stats, pendingUpdates, outgoing, aiReplies, activeChatRows] = await Promise.all([
      this.db.botDailyStat.findMany({
        where: { botId: bot.id, day: { gte: from, lt: to } },
        orderBy: { day: "asc" },
        select: { day: true, webhookDelivered: true, webhookFailed: true, webhookLatencyMsSum: true, webhookLatencyCount: true },
      }),
      this.db.botUpdate.count({ where: { botId: bot.id } }),
      messageWhere ? this.db.message.count({ where: messageWhere }) : Promise.resolve(0),
      messageWhere ? this.db.message.count({ where: { ...messageWhere, clientMessageId: { startsWith: "bot-reply:" } } }) : Promise.resolve(0),
      messageWhere ? this.db.message.findMany({
        where: messageWhere,
        select: { conversationId: true },
        distinct: ["conversationId"],
      }) : Promise.resolve([]),
    ]);
    const conversations = activeChatRows.map((message) => message.conversationId);
    const participants = conversations.length && bot.runtimeUserId ? await this.db.conversationMember.findMany({
      where: { conversationId: { in: conversations }, leftAt: null, userId: { not: bot.runtimeUserId } },
      select: { userId: true },
      distinct: ["userId"],
    }) : [];
    const statsByDay = new Map(stats.map((stat) => [stat.day.toISOString().slice(0, 10), stat]));
    const series = Array.from({ length: days }, (_, index) => {
      const day = new Date(from.getTime() + index * 86_400_000);
      const key = day.toISOString().slice(0, 10);
      const stat = statsByDay.get(key);
      return { day: key, webhook_delivered: stat?.webhookDelivered ?? 0, webhook_failed: stat?.webhookFailed ?? 0 };
    });
    const delivered = stats.reduce((sum, stat) => sum + stat.webhookDelivered, 0);
    const failed = stats.reduce((sum, stat) => sum + stat.webhookFailed, 0);
    const latencySum = stats.reduce((sum, stat) => sum + Number(stat.webhookLatencyMsSum), 0);
    const latencyCount = stats.reduce((sum, stat) => sum + stat.webhookLatencyCount, 0);
    return {
      days,
      messages: {
        outgoing,
        ai_replies: aiReplies,
        active_chats: conversations.length,
        active_users: participants.length,
      },
      webhook: {
        delivered,
        failed,
        avg_latency_ms: latencyCount ? Math.round(latencySum / latencyCount) : 0,
        pending_updates: pendingUpdates,
        last_status: bot.webhookLastStatus,
        last_error: bot.webhookLastError,
        last_delivery_at: bot.webhookLastDeliveryAt?.toISOString() ?? null,
      },
      series,
    };
  }

  async updateCommands(botId: string, value: unknown) {
    if (!record(value) || !Array.isArray(value.commands) || value.commands.length > 100) {
      throw new ApiError(422, "VALIDATION_FAILED", "commands must be an array with at most 100 entries.");
    }
    const seen = new Set<string>();
    const commands = value.commands.map((entry) => {
      if (!record(entry)) throw new ApiError(422, "VALIDATION_FAILED", "Each command must be an object.");
      const command = typeof entry.command === "string" ? entry.command : "";
      const description = typeof entry.description === "string" ? entry.description : "";
      if (!/^[a-z0-9_]{1,32}$/.test(command) || !description.trim() || description.length > 256 || seen.has(command)) {
        throw new ApiError(422, "VALIDATION_FAILED", "Command names must be unique and descriptions must contain 1–256 characters.");
      }
      seen.add(command);
      return { command, description };
    });
    const bot = await this.ownedBot(botId);
    await this.db.bot.update({ where: { id: bot.id }, data: { commands } });
    return commands;
  }
  async update(botId: string, value: unknown) {
    if (!record(value)) throw new ApiError(422, "VALIDATION_FAILED", "Bot details are invalid.");
    const current = await this.ownedBot(botId);
    const data: { displayName?: string; username?: string; about?: string; welcomeMessage?: string; instructions?: string; autoReplyEnabled?: boolean } = {};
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
    if ("welcome_message" in value) {
      if (typeof value.welcome_message !== "string" || value.welcome_message.length > 1000) {
        throw new ApiError(422, "VALIDATION_FAILED", "Welcome message must be a string of at most 1000 characters.");
      }
      data.welcomeMessage = value.welcome_message.trim();
    }
    if ("instructions" in value) {
      if (typeof value.instructions !== "string" || value.instructions.length > 4000) {
        throw new ApiError(422, "VALIDATION_FAILED", "Instructions must be a string of at most 4000 characters.");
      }
      data.instructions = value.instructions.trim();
    }
    if ("auto_reply_enabled" in value) {
      if (typeof value.auto_reply_enabled !== "boolean") {
        throw new ApiError(422, "VALIDATION_FAILED", "auto_reply_enabled must be a boolean.");
      }
      data.autoReplyEnabled = value.auto_reply_enabled;
    }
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

  async createCallbackQuery(botId: string, input: {
    chatId: string; messageId: string; fromUserId: string; data: string; createdAt?: string;
  }) {
    const bot = await this.ownedBot(botId);
    const callbackQueryId = crypto.randomUUID();
    const suppliedDate = input.createdAt ? new Date(input.createdAt) : new Date();
    const createdAt = Number.isFinite(suppliedDate.getTime()) ? suppliedDate.toISOString() : new Date().toISOString();
    const saved = await this.db.$transaction(async (tx) => {
      const allocated = await tx.bot.update({
        where: { id: bot.id },
        data: { nextUpdateId: { increment: 1 } },
        select: { nextUpdateId: true },
      });
      const updateId = allocated.nextUpdateId - 1;
      const payload = {
        update_id: updateId,
        type: "callback_query",
        callback_query: {
          id: callbackQueryId,
          from_user_id: input.fromUserId,
          chat_id: input.chatId,
          message_id: input.messageId,
          data: input.data,
          created_at: createdAt,
        },
      };
      await tx.botCallbackQuery.deleteMany({ where: { expiresAt: { lt: new Date() } } });
      await tx.botCallbackQuery.create({ data: {
        botId: bot.id,
        callbackQueryId,
        messageId: input.messageId,
        conversationId: input.chatId,
        requesterUserId: input.fromUserId,
        expiresAt: new Date(Date.now() + 15 * 60 * 1000),
      } });
      return tx.botUpdate.create({ data: { botId: bot.id, updateId, type: "callback_query", payload } });
    });
    return {
      callback_query_id: callbackQueryId,
      update_id: saved.updateId,
      webhook: Boolean(bot.webhookUrl && bot.webhookSecretHash),
    };
  }

  async createUpdate(botId: string, value: unknown, type: "message" | "test" | "edited_message") {
    if (!record(value)) throw new ApiError(422, "VALIDATION_FAILED", "Update payload is invalid.");
    const chatId = text(value.chat_id, 128);
    const message = text(value.text, type === "edited_message" ? 10000 : 4000);
    if (!chatId || !message) throw new ApiError(422, "VALIDATION_FAILED", "Chat ID and message text are required.");
    const messageId = typeof value.message_id === "string" ? value.message_id.trim() : "";
    const fromUserId = typeof value.from_user_id === "string" ? value.from_user_id.trim() : "";
    const editedAt = type === "edited_message" && typeof value.edited_at === "string" && value.edited_at.length <= 40
      ? new Date(value.edited_at)
      : null;
    if (type === "edited_message" &&
        (!messageId || messageId.length > 64 || !fromUserId || fromUserId.length > 64 ||
          !editedAt || !Number.isFinite(editedAt.getTime()))) {
      throw new ApiError(422, "VALIDATION_FAILED", "Edited message metadata is invalid.");
    }
    const bot = await this.ownedBot(botId);
    const payloadBase = {
      type,
      chat_id: chatId,
      text: message,
      ...(type === "edited_message"
        ? { message_id: messageId, from_user_id: fromUserId, edited_at: editedAt!.toISOString() }
        : {
            ...(typeof value.message_id === "string" && value.message_id.length <= 64 ? { message_id: value.message_id } : {}),
            ...(typeof value.from_user_id === "string" && value.from_user_id.length <= 64 ? { from_user_id: value.from_user_id } : {}),
          }),
      created_at: (() => {
        const supplied = typeof value.created_at === "string" && value.created_at.length <= 40
          ? new Date(value.created_at)
          : null;
        return supplied && Number.isFinite(supplied.getTime()) ? supplied.toISOString() : new Date().toISOString();
      })(),
    };

    // Allocate the monotonic update ID and persist its payload in the same
    // transaction. The Bot row update serializes concurrent producers so a
    // later update cannot become visible before an earlier one is inserted.
    const saved = await this.db.$transaction(async (tx) => {
      const allocated = await tx.bot.update({
        where: { id: bot.id },
        data: { nextUpdateId: { increment: 1 } },
        select: { nextUpdateId: true },
      });
      const updateId = allocated.nextUpdateId - 1;
      const payload = { update_id: updateId, ...payloadBase };
      return tx.botUpdate.create({
        data: { botId: bot.id, updateId, type, payload },
      });
    });

    return {
      update_id: saved.updateId,
      type: saved.type,
      payload: saved.payload,
      created_at: saved.createdAt.toISOString(),
      webhook: Boolean(bot.webhookUrl && bot.webhookSecretHash),
    };
  }

  /**
   * Claims only the oldest pending update in a short transaction, then sends
   * it outside the transaction. A lease prevents concurrent dispatchers from
   * delivering the same update; expiry recovers work after a Worker crash.
   * Failed attempts use per-update exponential backoff and remain pollable.
   */
  async deliverPendingWebhook(botId: string): Promise<boolean> {
    const leaseToken = crypto.randomUUID();
    const now = new Date();
    const claim = await this.db.$transaction(async (tx) => {
      const bot = await tx.bot.findFirst({
        where: { id: botId, ownerUserId: this.ownerUserId, isActive: true },
        select: { id: true, webhookUrl: true, webhookSecretHash: true, webhookAllowedUpdates: true },
      });
      if (!bot?.webhookUrl || !bot.webhookSecretHash) return null;

      const allowedUpdates = Array.isArray(bot.webhookAllowedUpdates)
        ? bot.webhookAllowedUpdates.filter((value): value is string => typeof value === "string")
        : [];
      // Select the oldest update that is actually eligible now. Filtering
      // retry backoff and active leases in the query prevents one delayed
      // update from blocking every newer update for this bot.
      const pending = await tx.botUpdate.findFirst({
        where: {
          botId,
          ...(allowedUpdates.length ? { type: { in: [...allowedUpdates, "test"] } } : {}),
          AND: [
            { OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }] },
            { OR: [{ deliveryLeaseExpiresAt: null }, { deliveryLeaseExpiresAt: { lte: now } }] },
          ],
        },
        orderBy: { updateId: "asc" },
        select: {
          id: true,
          updateId: true,
          payload: true,
          deliveryAttempts: true,
          nextAttemptAt: true,
          deliveryLeaseExpiresAt: true,
        },
      });
      if (!pending) return null;
      if (pending.nextAttemptAt && pending.nextAttemptAt.getTime() > now.getTime()) return null;
      if (pending.deliveryLeaseExpiresAt && pending.deliveryLeaseExpiresAt.getTime() > now.getTime()) return null;

      const claimed = await tx.botUpdate.updateMany({
        where: {
          id: pending.id,
          AND: [
            { OR: [{ deliveryLeaseExpiresAt: null }, { deliveryLeaseExpiresAt: { lte: now } }] },
            { OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }] },
          ],
        },
        data: {
          deliveryLeaseToken: leaseToken,
          deliveryLeaseExpiresAt: new Date(now.getTime() + 30_000),
          deliveryAttempts: { increment: 1 },
        },
      });
      if (claimed.count !== 1) return null;
      return {
        updateId: pending.updateId,
        payload: pending.payload,
        attempts: pending.deliveryAttempts + 1,
        webhookUrl: bot.webhookUrl,
        webhookSecretHash: bot.webhookSecretHash,
      };
    }, { maxWait: 5000, timeout: 8000 });

    if (!claim) return false;

    const body = JSON.stringify(claim.payload);
    let status: number | null = null;
    let deliveryError: string | null = null;
    let startedAt = 0;
    try {
      const key = await crypto.subtle.importKey(
        "raw",
        new TextEncoder().encode(claim.webhookSecretHash),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign"],
      );
      const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body));
      const hex = Array.from(new Uint8Array(signature), (byte) => byte.toString(16).padStart(2, "0")).join("");
      startedAt = Date.now();
      const response = await fetch(claim.webhookUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-sallam-signature": "sha256=" + hex,
          "x-sallam-bot-id": botId,
          "x-sallam-update-id": String(claim.updateId),
        },
        body,
        redirect: "error",
        signal: AbortSignal.timeout(8000),
      });
      status = response.status;
      if (!response.ok) deliveryError = "Webhook returned HTTP " + response.status;
      await response.body?.cancel().catch(() => undefined);
    } catch (cause) {
      // Never log the raw error: runtimes may include the webhook URL or other
      // request details. The stable error name and nested network code are
      // sufficient to distinguish timeout, DNS, TLS, and connection failures.
      const error = cause instanceof Error ? cause : null;
      const nested = error && typeof error.cause === "object" && error.cause !== null
        ? error.cause as { name?: unknown; code?: unknown }
        : null;
      const safeCode = typeof nested?.code === "string" && /^[A-Z0-9_]{1,48}$/.test(nested.code)
        ? nested.code
        : undefined;
      const safeCauseMessage = error?.cause instanceof Error
        ? error.cause.message.replace(/https?:\/\/[^\s"'<>]+/gi, "[redacted-url]").slice(0, 160)
        : undefined;
      console.error("[SALLAM_BOT] webhook fetch failed", {
        botId,
        updateId: claim.updateId,
        errorName: error?.name ?? "UnknownError",
        errorMessage: error?.message.replace(/https?:\/\/[^\s"\'<>]+/gi, "[redacted-url]").slice(0, 160),
        causeName: typeof nested?.name === "string" ? nested.name.slice(0, 48) : undefined,
        ...(safeCode ? { causeCode: safeCode } : {}),
        ...(safeCauseMessage ? { causeMessage: safeCauseMessage } : {}),
      });
      deliveryError = error?.name === "TimeoutError"
        ? "Webhook request timed out."
        : "Webhook network request failed.";
    }
    const latencyMs = startedAt > 0 ? Math.max(0, Date.now() - startedAt) : -1;

    const completedAt = new Date();
    if (deliveryError === null && status !== null && status >= 200 && status < 300) {
      const acknowledged = await this.db.$transaction(async (tx) => {
        const currentBot = await tx.bot.findFirst({
          where: { id: botId, ownerUserId: this.ownerUserId, isActive: true },
          select: { webhookUrl: true, webhookSecretHash: true },
        });
        const configurationUnchanged =
          currentBot?.webhookUrl === claim.webhookUrl &&
          currentBot.webhookSecretHash === claim.webhookSecretHash;
        if (configurationUnchanged) {
          await tx.botUpdate.deleteMany({
            where: { botId, updateId: claim.updateId, deliveryLeaseToken: leaseToken },
          });
        } else {
          // The endpoint changed while the request was in flight. Keep the
          // update for the new endpoint; delivery is at-least-once by design.
          await tx.botUpdate.updateMany({
            where: { botId, updateId: claim.updateId, deliveryLeaseToken: leaseToken },
            data: {
              deliveryLeaseToken: null,
              deliveryLeaseExpiresAt: null,
              nextAttemptAt: completedAt,
              lastDeliveryError: "Webhook configuration changed during delivery.",
            },
          });
        }
        await tx.bot.updateMany({
          where: { id: botId, ownerUserId: this.ownerUserId },
          data: {
            webhookLastStatus: status,
            webhookLastError: configurationUnchanged ? null : "Webhook configuration changed during delivery.",
            webhookLastDeliveryAt: completedAt,
          },
        });
        return configurationUnchanged;
      }, { maxWait: 5000, timeout: 8000 });
      await this.recordWebhookDeliveryStat(botId, acknowledged, latencyMs);
      return acknowledged;
    }

    const baseDelayMs = Math.min(60_000 * (2 ** Math.min(claim.attempts - 1, 6)), 3_600_000);
    const retryAt = new Date(completedAt.getTime() + baseDelayMs);
    const safeError = deliveryError ?? "Webhook delivery failed.";
    await this.db.$transaction(async (tx) => {
      await tx.botUpdate.updateMany({
        where: { botId, updateId: claim.updateId, deliveryLeaseToken: leaseToken },
        data: {
          deliveryLeaseToken: null,
          deliveryLeaseExpiresAt: null,
          nextAttemptAt: retryAt,
          lastDeliveryError: safeError,
        },
      });
      await tx.bot.updateMany({
        where: { id: botId, ownerUserId: this.ownerUserId },
        data: {
          webhookLastStatus: status,
          webhookLastError: safeError,
          webhookLastDeliveryAt: completedAt,
        },
      });
    }, { maxWait: 5000, timeout: 8000 });
    await this.recordWebhookDeliveryStat(botId, false, latencyMs);
    return false;
  }

  private async recordWebhookDeliveryStat(botId: string, ok: boolean, latencyMs: number) {
    try {
      const now = new Date();
      const day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
      await this.db.botDailyStat.upsert({
        where: { botId_day: { botId, day } },
        create: {
          botId, day,
          webhookDelivered: ok ? 1 : 0,
          webhookFailed: ok ? 0 : 1,
          webhookLatencyMsSum: latencyMs >= 0 ? BigInt(latencyMs) : 0n,
          webhookLatencyCount: latencyMs >= 0 ? 1 : 0,
        },
        update: {
          webhookDelivered: ok ? { increment: 1 } : undefined,
          webhookFailed: ok ? undefined : { increment: 1 },
          webhookLatencyMsSum: latencyMs >= 0 ? { increment: BigInt(latencyMs) } : undefined,
          webhookLatencyCount: latencyMs >= 0 ? { increment: 1 } : undefined,
        },
      });
    } catch (error) {
      console.warn("[SALLAM_BOT] webhook analytics write failed", {
        botId,
        errorName: error instanceof Error ? error.name : "UnknownError",
      });
    }
  }

  async deliverWebhook(botId: string) {
    // Drain a small bounded batch immediately after a new update. If the oldest
    // update is leased or in backoff, stop; the scheduled dispatcher retries it.
    for (let delivered = 0; delivered < 10; delivered += 1) {
      if (!(await this.deliverPendingWebhook(botId))) break;
    }
  }

  private async ownedBot(botId: string) {
    const bot = await this.db.bot.findFirst({ where: { id: botId, ownerUserId: this.ownerUserId } });
    if (!bot) throw new ApiError(404, "NOT_FOUND", "Bot not found.");
    return bot;
  }
}
