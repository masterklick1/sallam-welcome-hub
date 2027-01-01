import { Prisma, type PrismaClient } from "../generated/prisma/client";
import { ApiError } from "./api-error";
import { hashOpaqueToken } from "./auth-crypto";
import { normalizeInlineKeyboard } from "./bot-inline-keyboard";
import { normalizeInlineQueryAnswer } from "./bot-inline-query";

type Db = PrismaClient;

export const BOT_API_SUPPORTED_UPDATES = [
  "message",
  "edited_message",
  "callback_query",
  "inline_query",
  "my_chat_member",
  "poll",
  "poll_answer",
] as const;

export function normalizeBotAllowedUpdates(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length > 32 ||
      value.some((item) => typeof item !== "string" ||
        !BOT_API_SUPPORTED_UPDATES.includes(item as typeof BOT_API_SUPPORTED_UPDATES[number]))) {
    throw new ApiError(422, "VALIDATION_FAILED", "allowed_updates must be a JSON array of supported update types.");
  }
  return value.length ? [...new Set(value as string[])] : null;
}
type RuntimeBot = {
  id: string;
  runtimeUserId: string;
  username: string;
  displayName: string;
  about: string;
  commands: unknown;
  isActive: boolean;
  apiTokenHash: string | null;
  apiTokenPrefix: string | null;
  apiTokenRevokedAt: Date | null;
  webhookUrl: string | null;
  webhookAllowedUpdates: string[] | null;
  webhookLastStatus: number | null;
  webhookLastError: string | null;
  webhookLastDeliveryAt: Date | null;
  nextUpdateId: number;
};

/**
 * Bot message retries must reuse a stable client request ID. Keep this
 * validation aligned with ChatService.sendMessage's idempotency contract.
 */
export function requireBotClientMessageId(value: unknown): string {
  const clientMessageId = typeof value === "string" ? value.trim() : "";
  if (!/^[a-zA-Z0-9._:-]{8,128}$/.test(clientMessageId)) {
    throw new ApiError(422, "VALIDATION_FAILED", "A valid client_message_id (8–128 characters) is required.");
  }
  return clientMessageId;
}

function safeEqual(left: string, right: string): boolean {
  let difference = left.length ^ right.length;
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    difference |= (left.charCodeAt(index) || 0) ^ (right.charCodeAt(index) || 0);
  }
  return difference === 0;
}

function waitForBotUpdatePoll(delayMs: number, signal?: AbortSignal): Promise<void> {
  if (delayMs <= 0 || signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, delayMs);
    signal?.addEventListener("abort", finish, { once: true });
  });
}

export type BotChatMemberStatus = "left" | "member" | "administrator";

export async function enqueueBotChatMemberUpdate(
  db: Db,
  input: {
    botId: string;
    conversationId: string;
    actorUserId: string;
    oldStatus: BotChatMemberStatus;
    newStatus: BotChatMemberStatus;
  },
) {
  const botRecord = await db.bot.findFirst({
    where: { id: input.botId, isActive: true, runtimeUserId: { not: null } },
    select: {
      id: true, runtimeUserId: true, username: true, displayName: true,
      webhookUrl: true, webhookSecretHash: true,
    },
  });
  if (!botRecord?.runtimeUserId) throw new ApiError(404, "NOT_FOUND", "Bot not found.");
  const [conversation, botUser, actor] = await Promise.all([
    db.conversation.findFirst({
      where: { id: input.conversationId, type: "GROUP" },
      select: { id: true, title: true },
    }),
    db.user.findFirst({
      where: { id: botRecord.runtimeUserId, isBot: true, isActive: true },
      select: { id: true, username: true, displayName: true, isBot: true },
    }),
    db.user.findFirst({
      where: { id: input.actorUserId, isActive: true },
      select: { id: true, username: true, displayName: true, isBot: true },
    }),
  ]);
  if (!conversation || !botUser || !actor) {
    throw new ApiError(404, "NOT_FOUND", "Chat member update context was not found.");
  }
  const toPublicUser = (user: { id: string; username: string; displayName: string; isBot: boolean }) => ({
    id: user.id,
    is_bot: user.isBot,
    username: user.username,
    first_name: user.displayName,
  });
  const createdAt = new Date();
  const payload = {
    type: "my_chat_member",
    my_chat_member: {
      chat: {
        id: conversation.id,
        type: "group",
        ...(conversation.title ? { title: conversation.title } : {}),
      },
      from: toPublicUser(actor),
      date: Math.floor(createdAt.getTime() / 1000),
      old_chat_member: { user: toPublicUser(botUser), status: input.oldStatus },
      new_chat_member: { user: toPublicUser(botUser), status: input.newStatus },
    },
    created_at: createdAt.toISOString(),
  };
  const saved = await db.$transaction(async (tx) => {
    const allocated = await tx.bot.update({
      where: { id: botRecord.id },
      data: { nextUpdateId: { increment: 1 } },
      select: { nextUpdateId: true },
    });
    const updateId = allocated.nextUpdateId - 1;
    return tx.botUpdate.create({
      data: { botId: botRecord.id, updateId, type: "my_chat_member", payload: { update_id: updateId, ...payload } },
    });
  });
  return {
    update_id: saved.updateId,
    webhook: Boolean(botRecord.webhookUrl && botRecord.webhookSecretHash),
  };
}

export class BotRuntimeService {
  constructor(private readonly db: Db, private readonly bot: RuntimeBot) {}

  static async authenticate(db: Db, authorization: string | null): Promise<BotRuntimeService> {
    const match = authorization?.match(/^Bearer (sgo_bot_[A-Za-z0-9_-]{32,80})$/);
    if (!match) throw new ApiError(401, "UNAUTHORIZED", "A valid bot API token is required.");
    const token = match[1]!;
    const prefix = token.slice(0, 16);
    const candidates = await db.bot.findMany({
      where: { apiTokenPrefix: prefix, isActive: true, apiTokenRevokedAt: null, apiTokenHash: { not: null }, owner: { is: { isActive: true, isBot: false } } },
      select: {
        id: true, runtimeUserId: true, username: true, displayName: true, about: true, commands: true, isActive: true,
        apiTokenHash: true, apiTokenPrefix: true, apiTokenRevokedAt: true, webhookUrl: true, webhookAllowedUpdates: true,
        webhookLastStatus: true, webhookLastError: true, webhookLastDeliveryAt: true, nextUpdateId: true,
      },
    }) as RuntimeBot[];
    const tokenHash = await hashOpaqueToken(token);
    let bot: RuntimeBot | null = null;
    // Prefix collisions are improbable but valid tokens must remain usable if
    // two bots happen to share the short lookup prefix.
    for (const candidate of candidates) {
      if (candidate.apiTokenHash && safeEqual(tokenHash, candidate.apiTokenHash)) bot = candidate;
    }
    if (!bot) throw new ApiError(401, "UNAUTHORIZED", "Bot API token is invalid or revoked.");
    return new BotRuntimeService(db, bot);
  }

  get botRuntimeUserId(): string {
    return this.bot.runtimeUserId;
  }

  get botId(): string {
    return this.bot.id;
  }

  async assertCanManageChat(chatIdValue: string | null) {
    const chatId = chatIdValue?.trim() ?? "";
    if (!/^[0-9a-f-]{36}$/i.test(chatId)) {
      throw new ApiError(422, "VALIDATION_FAILED", "A valid chat_id is required.");
    }
    const membership = await this.db.conversationMember.findFirst({
      where: {
        conversationId: chatId,
        userId: this.bot.runtimeUserId,
        leftAt: null,
      },
      select: { role: true },
    });
    if (!membership) throw new ApiError(404, "NOT_FOUND", "Chat not found.");
    if (membership.role !== "OWNER" && membership.role !== "ADMIN") {
      throw new ApiError(403, "FORBIDDEN", "Bot must be a chat administrator to manage pinned messages.");
    }
  }

  async leaveChat(chatIdValue: unknown) {
    const chatId = typeof chatIdValue === "string" ? chatIdValue.trim() : "";
    if (!/^[0-9a-f-]{36}$/i.test(chatId)) {
      throw new ApiError(422, "VALIDATION_FAILED", "A valid chat_id is required.");
    }
    const membership = await this.db.conversationMember.findFirst({
      where: { conversationId: chatId, userId: this.bot.runtimeUserId, leftAt: null },
      select: { id: true, role: true, conversation: { select: { type: true } } },
    });
    if (!membership) throw new ApiError(404, "NOT_FOUND", "Chat not found.");
    if (membership.conversation.type !== "GROUP") {
      throw new ApiError(400, "BAD_REQUEST", "Bots can leave group chats only.");
    }
    const result = await this.db.conversationMember.updateMany({
      where: { id: membership.id, leftAt: null },
      data: { leftAt: new Date() },
    });
    if (result.count !== 1) throw new ApiError(400, "BAD_REQUEST", "Bot has already left this chat.");
    return { role: membership.role };
  }

  async exportChatInviteLink(chatIdValue: unknown) {
    const chatId = typeof chatIdValue === "string" ? chatIdValue.trim() : "";
    if (!/^[0-9a-f-]{36}$/i.test(chatId)) {
      throw new ApiError(422, "VALIDATION_FAILED", "A valid chat_id is required.");
    }
    await this.assertCanManageChat(chatId);
    const group = await this.db.conversation.findFirst({
      where: { id: chatId, type: "GROUP" },
      select: { inviteCode: true },
    });
    if (!group) throw new ApiError(400, "BAD_REQUEST", "Invite links are available for group chats only.");
    return group.inviteCode ? `https://sallam-go.lovable.app/invite/${group.inviteCode}` : null;
  }

  async getChat(chatIdValue: string | null) {
    const chatId = chatIdValue?.trim() ?? "";
    if (!/^[0-9a-f-]{36}$/i.test(chatId)) {
      throw new ApiError(422, "VALIDATION_FAILED", "A valid chat_id is required.");
    }
    const conversation = await this.db.conversation.findFirst({
      where: {
        id: chatId,
        members: { some: { userId: this.bot.runtimeUserId, leftAt: null } },
      },
      select: {
        id: true,
        type: true,
        title: true,
        description: true,
        createdAt: true,
        _count: { select: { members: { where: { leftAt: null } } } },
      },
    });
    if (!conversation) throw new ApiError(404, "NOT_FOUND", "Chat not found.");
    const isGroup = conversation.type === "GROUP";
    return {
      id: conversation.id,
      type: isGroup ? "group" : "private",
      ...(isGroup && conversation.title ? { title: conversation.title } : {}),
      ...(isGroup && conversation.description ? { description: conversation.description } : {}),
      ...(isGroup ? { member_count: conversation._count.members } : {}),
      ...(isGroup ? {} : { username: this.bot.username }),
      created_at: conversation.createdAt.toISOString(),
    };
  }

  async getMessageForTransfer(fromChatIdValue: unknown, chatIdValue: unknown, messageIdValue: unknown) {
    const fromChatId = typeof fromChatIdValue === "string" ? fromChatIdValue.trim() : "";
    const chatId = typeof chatIdValue === "string" ? chatIdValue.trim() : "";
    const messageId = typeof messageIdValue === "string" ? messageIdValue.trim() : "";
    if (![fromChatId, chatId, messageId].every((value) => /^[0-9a-f-]{36}$/i.test(value))) {
      throw new ApiError(422, "VALIDATION_FAILED", "Valid from_chat_id, chat_id and message_id are required.");
    }
    const chatIds = [...new Set([fromChatId, chatId])];
    const chats = await this.db.conversation.findMany({
      where: {
        id: { in: chatIds },
        members: { some: { userId: this.bot.runtimeUserId, leftAt: null } },
      },
      select: { id: true, encryptionMode: true },
    });
    if (chats.length !== chatIds.length) throw new ApiError(404, "NOT_FOUND", "Chat not found.");
    if (chats.some((chat) => chat.encryptionMode !== "PLAINTEXT")) {
      throw new ApiError(400, "BAD_REQUEST", "Messages from encrypted chats cannot be forwarded or copied.");
    }
    const message = await this.db.message.findFirst({
      where: { id: messageId, conversationId: fromChatId, deletedAt: null, kind: { not: "SYSTEM" } },
      select: {
        id: true,
        text: true,
        kind: true,
        attachments: {
          select: {
            storageKey: true, fileName: true, mimeType: true, sizeBytes: true,
            width: true, height: true, durationMs: true,
          },
        },
      },
    });
    if (!message) throw new ApiError(404, "NOT_FOUND", "Message not found.");
    if (!message.text && message.attachments.length === 0) {
      throw new ApiError(400, "BAD_REQUEST", "This message has no transferable content.");
    }
    return message;
  }

  async getFile(fileIdValue: string | null) {
    const fileId = fileIdValue?.trim() ?? "";
    if (!/^[0-9a-f-]{36}$/i.test(fileId)) {
      throw new ApiError(422, "VALIDATION_FAILED", "A valid file_id is required.");
    }
    const attachment = await this.db.attachment.findFirst({
      where: {
        id: fileId,
        message: {
          deletedAt: null,
          conversation: {
            encryptionMode: "PLAINTEXT",
            members: { some: { userId: this.bot.runtimeUserId, leftAt: null } },
          },
        },
      },
      select: {
        id: true,
        fileName: true,
        mimeType: true,
        sizeBytes: true,
      },
    });
    if (!attachment) throw new ApiError(404, "NOT_FOUND", "File not found.");
    return {
      file_id: attachment.id,
      file_unique_id: attachment.id,
      file_name: attachment.fileName,
      mime_type: attachment.mimeType,
      file_size: Number(attachment.sizeBytes),
      file_path: `/api/v1/bot-api/downloadFile?file_id=${encodeURIComponent(attachment.id)}`,
    };
  }

  async getChatMemberCount(chatIdValue: string | null) {
    const chatId = chatIdValue?.trim() ?? "";
    if (!/^[0-9a-f-]{36}$/i.test(chatId)) {
      throw new ApiError(422, "VALIDATION_FAILED", "A valid chat_id is required.");
    }
    const count = await this.db.conversationMember.count({
      where: {
        conversationId: chatId,
        leftAt: null,
        user: { isActive: true },
        conversation: {
          members: {
            some: { userId: this.bot.runtimeUserId, leftAt: null },
          },
        },
      },
    });
    // A zero count can mean the bot is not a member; distinguish it from an empty chat.
    if (count === 0) {
      const botMembership = await this.db.conversationMember.findFirst({
        where: {
          conversationId: chatId,
          userId: this.bot.runtimeUserId,
          leftAt: null,
        },
        select: { id: true },
      });
      if (!botMembership) throw new ApiError(404, "NOT_FOUND", "Chat not found.");
    }
    return count;
  }

  async getChatAdministrators(chatIdValue: string | null) {
    const chatId = chatIdValue?.trim() ?? "";
    if (!/^[0-9a-f-]{36}$/i.test(chatId)) {
      throw new ApiError(422, "VALIDATION_FAILED", "A valid chat_id is required.");
    }
    const membership = await this.db.conversationMember.findFirst({
      where: {
        conversationId: chatId,
        userId: this.bot.runtimeUserId,
        leftAt: null,
      },
      select: {
        conversation: {
          select: {
            members: {
              where: { leftAt: null, role: { in: ["OWNER", "ADMIN"] } },
              orderBy: { joinedAt: "asc" },
              select: {
                role: true,
                user: {
                  select: { id: true, username: true, displayName: true, isBot: true, isActive: true },
                },
              },
            },
          },
        },
      },
    });
    if (!membership) throw new ApiError(404, "NOT_FOUND", "Chat not found.");
    return membership.conversation.members
      .filter((member) => member.user.isActive)
      .map((member) => ({
        status: member.role === "OWNER" ? "creator" : "administrator",
        user: {
          id: member.user.id,
          is_bot: member.user.isBot,
          username: member.user.username,
          first_name: member.user.displayName,
        },
      }));
  }

  async getChatMember(chatIdValue: string | null, userIdValue: string | null) {
    const chatId = chatIdValue?.trim() ?? "";
    const userId = userIdValue?.trim() ?? "";
    if (!/^[0-9a-f-]{36}$/i.test(chatId) || !/^[0-9a-f-]{36}$/i.test(userId)) {
      throw new ApiError(422, "VALIDATION_FAILED", "Valid chat_id and user_id are required.");
    }
    const membership = await this.db.conversationMember.findFirst({
      where: {
        conversationId: chatId,
        userId: this.bot.runtimeUserId,
        leftAt: null,
        conversation: { members: { some: { userId: this.bot.runtimeUserId, leftAt: null } } },
      },
      select: {
        conversation: {
          select: {
            members: {
              where: { userId },
              take: 1,
              select: {
                role: true,
                joinedAt: true,
                leftAt: true,
                user: {
                  select: { id: true, username: true, displayName: true, isBot: true, isActive: true },
                },
              },
            },
          },
        },
      },
    });
    if (!membership) throw new ApiError(404, "NOT_FOUND", "Chat not found.");
    const target = membership.conversation.members[0];
    if (!target) throw new ApiError(404, "NOT_FOUND", "Chat member not found.");
    const status = target.leftAt || !target.user.isActive
      ? "left"
      : target.role === "OWNER" ? "creator"
        : target.role === "ADMIN" ? "administrator" : "member";
    return {
      status,
      user: {
        id: target.user.id,
        is_bot: target.user.isBot,
        username: target.user.username,
        first_name: target.user.displayName,
      },
      ...(status !== "left" ? { joined_at: Math.floor(target.joinedAt.getTime() / 1000) } : {}),
    };
  }

  async setMyCommands(value: unknown) {
    if (!Array.isArray(value) || value.length > 100) {
      throw new ApiError(422, "VALIDATION_FAILED", "commands must be an array with at most 100 entries.");
    }
    const seen = new Set<string>();
    const commands = value.map((entry) => {
      if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
        throw new ApiError(422, "VALIDATION_FAILED", "Each command must be an object.");
      }
      const item = entry as Record<string, unknown>;
      const command = typeof item.command === "string" ? item.command : "";
      const description = typeof item.description === "string" ? item.description : "";
      if (!/^[a-z0-9_]{1,32}$/.test(command) || !description.trim() || description.length > 256 || seen.has(command)) {
        throw new ApiError(422, "VALIDATION_FAILED", "Command names must be unique and descriptions must contain 1–256 characters.");
      }
      seen.add(command);
      return { command, description };
    });
    await this.db.bot.update({ where: { id: this.bot.id }, data: { commands } });
    this.bot.commands = commands;
    return true;
  }

  getMyCommands() {
    return Array.isArray(this.bot.commands) ? this.bot.commands : [];
  }

  async deleteMyCommands() {
    await this.db.bot.update({ where: { id: this.bot.id }, data: { commands: [] } });
    this.bot.commands = [];
    return true;
  }

  getMe() {
    return {
      id: this.bot.id,
      is_bot: true,
      username: this.bot.username,
      first_name: this.bot.displayName,
      about: this.bot.about,
      can_join_groups: true,
      can_read_all_group_messages: true,
      supports_inline_queries: true,
    };
  }

  async answerInlineQuery(queryIdValue: unknown, value: unknown) {
    const queryId = typeof queryIdValue === "string" ? queryIdValue.trim() : "";
    if (!/^[0-9a-f-]{36}$/i.test(queryId)) throw new ApiError(422, "VALIDATION_FAILED", "A valid inline_query_id is required.");
    const answer = normalizeInlineQueryAnswer(value);
    const now = new Date();
    const where = { botId: this.bot.id, queryId, expiresAt: { gt: now } };
    const receipt = await this.db.botInlineQuery.findFirst({ where, select: { requesterUserId: true, answeredAt: true } });
    if (!receipt) throw new ApiError(404, "NOT_FOUND", "Inline query was not found or has expired.");
    if (receipt.answeredAt) return { ok: true, notify: false as const };
    const updated = await this.db.botInlineQuery.updateMany({
      where: { ...where, answeredAt: null },
      data: { answeredAt: now, results: answer.results, cacheTime: answer.cache_time, isPersonal: answer.is_personal, nextOffset: answer.next_offset || null },
    });
    if (updated.count === 0) return { ok: true, notify: false as const };
    return {
      ok: true, notify: true as const, requesterUserId: receipt.requesterUserId, inlineQueryId: queryId,
      results: answer.results, cacheTime: answer.cache_time, isPersonal: answer.is_personal, nextOffset: answer.next_offset,
    };
  }

  async answerCallbackQuery(callbackQueryIdValue: unknown, value: unknown) {
    const callbackQueryId = typeof callbackQueryIdValue === "string" ? callbackQueryIdValue.trim() : "";
    if (!/^[0-9a-f-]{36}$/i.test(callbackQueryId)) {
      throw new ApiError(422, "VALIDATION_FAILED", "A valid callback_query_id is required.");
    }
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      throw new ApiError(422, "VALIDATION_FAILED", "Callback answer details are invalid.");
    }
    const input = value as Record<string, unknown>;
    if (Object.keys(input).some((key) => !["callback_query_id", "text", "show_alert"].includes(key))) {
      throw new ApiError(422, "VALIDATION_FAILED", "Callback answer contains unsupported fields.");
    }
    if (input.text !== undefined && (typeof input.text !== "string" || input.text.length > 200)) {
      throw new ApiError(422, "VALIDATION_FAILED", "Callback answer text must contain at most 200 characters.");
    }
    if (input.show_alert !== undefined && typeof input.show_alert !== "boolean") {
      throw new ApiError(422, "VALIDATION_FAILED", "show_alert must be a boolean.");
    }
    const now = new Date();
    const updated = await this.db.botCallbackQuery.updateMany({
      where: { botId: this.bot.id, callbackQueryId, expiresAt: { gt: now }, answeredAt: null },
      data: {
        answeredAt: now,
        answerText: typeof input.text === "string" && input.text.trim() ? input.text.trim() : null,
        showAlert: input.show_alert === true,
      },
    });
    if (updated.count === 0) {
      const existing = await this.db.botCallbackQuery.findFirst({
        where: { botId: this.bot.id, callbackQueryId },
        select: { expiresAt: true, answeredAt: true },
      });
      if (!existing || existing.expiresAt <= now) {
        throw new ApiError(404, "NOT_FOUND", "Callback query was not found or has expired.");
      }
      // A repeated answer is harmless and remains idempotent, but it must not
      // send a second realtime notice to the person who tapped the button.
      return { ok: true, notify: false as const };
    }
    const receipt = await this.db.botCallbackQuery.findFirst({
      where: { botId: this.bot.id, callbackQueryId },
      select: { requesterUserId: true, messageId: true, answerText: true, showAlert: true },
    });
    if (!receipt) throw new ApiError(404, "NOT_FOUND", "Callback query was not found.");
    return {
      ok: true,
      notify: true as const,
      requesterUserId: receipt.requesterUserId,
      messageId: receipt.messageId,
      text: receipt.answerText,
      showAlert: receipt.showAlert,
    };
  }

  async editMessageReplyMarkup(messageIdValue: unknown, value: unknown) {
    const messageId = typeof messageIdValue === "string" ? messageIdValue.trim() : "";
    if (!/^[0-9a-f-]{36}$/i.test(messageId)) {
      throw new ApiError(422, "VALIDATION_FAILED", "A valid message_id is required.");
    }
    const message = await this.db.message.findFirst({
      where: {
        id: messageId,
        senderId: this.bot.runtimeUserId,
        deletedAt: null,
        encryptionVersion: null,
        kind: "TEXT",
        conversation: {
          encryptionMode: "PLAINTEXT",
          members: { some: { userId: this.bot.runtimeUserId, leftAt: null } },
        },
      },
      select: {
        id: true, conversationId: true, senderId: true, kind: true, text: true,
        editedAt: true, deletedAt: true, createdAt: true, updatedAt: true,
      },
    });
    if (!message) throw new ApiError(404, "NOT_FOUND", "Message not found.");

    const removeMarkup = value === null || value === undefined ||
      (typeof value === "object" && value !== null && !Array.isArray(value) &&
        Object.keys(value).length === 1 &&
        Array.isArray((value as Record<string, unknown>).inline_keyboard) &&
        ((value as Record<string, unknown>).inline_keyboard as unknown[]).length === 0);
    const replyMarkup = removeMarkup ? null : normalizeInlineKeyboard(value);
    if (replyMarkup) {
      await this.db.botMessageMarkup.upsert({
        where: { messageId },
        create: { messageId, conversationId: message.conversationId, botId: this.bot.id, replyMarkup },
        update: { replyMarkup },
      });
    } else {
      await this.db.botMessageMarkup.deleteMany({ where: { messageId, botId: this.bot.id } });
    }
    return { ...message, reply_markup: replyMarkup };
  }


  async setWebhook(value: unknown) {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      throw new ApiError(422, "VALIDATION_FAILED", "Webhook details are invalid.");
    }
    const input = value as Record<string, unknown>;
    const rawUrl = typeof input.url === "string" ? input.url.trim() : "";
    const secret = typeof input.secret_token === "string" ? input.secret_token : "";
    let parsed: URL;
    try { parsed = new URL(rawUrl); } catch { throw new ApiError(422, "VALIDATION_FAILED", "Webhook URL is invalid."); }
    if (rawUrl.length > 2048 || parsed.protocol !== "https:" || !parsed.hostname || parsed.username || parsed.password ||
        parsed.hostname === "localhost" || parsed.hostname.endsWith(".localhost") || parsed.hostname.endsWith(".local") ||
        parsed.hostname.endsWith(".internal") || parsed.hostname === "metadata.google.internal" ||
        /^\d{1,3}(?:\.\d{1,3}){3}$/.test(parsed.hostname) || parsed.hostname.includes(":") ||
        !secret || secret.length < 16 || secret.length > 256) {
      throw new ApiError(422, "VALIDATION_FAILED", "Webhook must use HTTPS and a secret_token of 16–256 characters.");
    }
    if (input.drop_pending_updates !== undefined && typeof input.drop_pending_updates !== "boolean") {
      throw new ApiError(422, "VALIDATION_FAILED", "drop_pending_updates must be a boolean.");
    }
    const allowedUpdates = input.allowed_updates === undefined ? null : normalizeBotAllowedUpdates(input.allowed_updates);
    const secretDigest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret));
    const secretHash = Array.from(new Uint8Array(secretDigest), (byte) => byte.toString(16).padStart(2, "0")).join("");
    await this.db.$transaction(async (tx) => {
      await tx.bot.update({ where: { id: this.bot.id }, data: {
        webhookUrl: parsed.toString(), webhookSecretHash: secretHash,
        webhookAllowedUpdates: allowedUpdates ?? Prisma.DbNull,
        webhookLastError: null, webhookLastStatus: null, webhookLastDeliveryAt: null,
      } });
      if (input.drop_pending_updates === true) {
        await tx.botUpdate.deleteMany({ where: { botId: this.bot.id } });
      }
    });
    return true;
  }

  async deleteWebhook(dropPendingUpdates: boolean) {
    await this.db.$transaction(async (tx) => {
      await tx.bot.update({ where: { id: this.bot.id }, data: {
        webhookUrl: null, webhookSecretHash: null, webhookAllowedUpdates: Prisma.DbNull, webhookLastStatus: null,
        webhookLastError: null, webhookLastDeliveryAt: null,
      } });
      if (dropPendingUpdates) await tx.botUpdate.deleteMany({ where: { botId: this.bot.id } });
    });
    return true;
  }

  async getWebhookInfo() {
    const [pendingUpdateCount] = await Promise.all([
      this.db.botUpdate.count({ where: { botId: this.bot.id } }),
    ]);
    return {
      url: this.bot.webhookUrl ?? "",
      has_custom_certificate: false,
      pending_update_count: pendingUpdateCount,
      ...(this.bot.webhookAllowedUpdates ? { allowed_updates: this.bot.webhookAllowedUpdates } : {}),
      ...(this.bot.webhookLastError ? { last_error_message: this.bot.webhookLastError } : {}),
      ...(this.bot.webhookLastError && this.bot.webhookLastDeliveryAt ? { last_error_date: Math.floor(this.bot.webhookLastDeliveryAt.getTime() / 1000) } : {}),
      ...(this.bot.webhookLastStatus !== null ? { last_http_status: this.bot.webhookLastStatus } : {}),
    };
  }

  async getUpdates(
    offsetValue: string | null,
    limitValue: string | null,
    allowedUpdatesValue: string | null = null,
    timeoutValue: string | null = null,
    signal?: AbortSignal,
  ) {
    if (this.bot.webhookUrl) {
      throw new ApiError(409, "CONFLICT", "Disable the webhook before using long polling.");
    }
    const offset = offsetValue === null || offsetValue === "" ? null : Number(offsetValue);
    const limit = limitValue === null || limitValue === "" ? 100 : Number(limitValue);
    const timeout = timeoutValue === null || timeoutValue === "" ? 0 : Number(timeoutValue);
    if ((offset !== null && (!Number.isSafeInteger(offset) || offset < 0)) ||
        !Number.isInteger(limit) || limit < 1 || limit > 100 ||
        !Number.isInteger(timeout) || timeout < 0 || timeout > 25) {
      throw new ApiError(422, "VALIDATION_FAILED", "Update offset, limit, or timeout is invalid.");
    }
    let allowedUpdates: string[] | null = null;
    if (allowedUpdatesValue !== null && allowedUpdatesValue !== "") {
      try {
        const parsed: unknown = JSON.parse(allowedUpdatesValue);
        allowedUpdates = normalizeBotAllowedUpdates(parsed);
      } catch {
        throw new ApiError(422, "VALIDATION_FAILED", "allowed_updates must be a JSON array of update types.");
      }
    }
    if (offset !== null && offset > 0) {
      await this.db.botUpdate.deleteMany({ where: { botId: this.bot.id, updateId: { lt: offset } } });
    }

    const queryUpdates = () => this.db.botUpdate.findMany({
      where: {
        botId: this.bot.id,
        ...(offset === null ? {} : { updateId: { gte: offset } }),
        ...(allowedUpdates ? { type: { in: allowedUpdates } } : {}),
      },
      orderBy: { updateId: "asc" },
      take: limit,
      select: { updateId: true, type: true, payload: true, createdAt: true },
    });

    const toPublicUpdates = (updates: Awaited<ReturnType<typeof queryUpdates>>) => updates.map((update) => {
      const payload = typeof update.payload === "object" && update.payload !== null && !Array.isArray(update.payload)
        ? update.payload as Record<string, unknown>
        : {};
      const payloadCreatedAt = typeof payload.created_at === "string" && payload.created_at.length <= 40
        ? new Date(payload.created_at)
        : null;
      return {
        ...payload,
        update_id: update.updateId,
        type: update.type,
        created_at: payloadCreatedAt && Number.isFinite(payloadCreatedAt.getTime())
          ? payloadCreatedAt.toISOString()
          : update.createdAt.toISOString(),
      };
    });

    const deadline = Date.now() + timeout * 1000;
    let pollDelayMs = 250;
    while (true) {
      const updates = await queryUpdates();
      if (updates.length > 0 || timeout === 0 || signal?.aborted) {
        return toPublicUpdates(updates);
      }
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) return [];
      await waitForBotUpdatePoll(Math.min(pollDelayMs, remainingMs), signal);
      if (signal?.aborted) return [];
      pollDelayMs = Math.min(pollDelayMs * 2, 1000);
    }
  }
}

/**
 * Bot update creation is a secondary side effect of an already-persisted user
 * message. It must never turn that successful message request into an HTTP error.
 */
export async function isolateBotUpdateFailure(
  task: () => Promise<void>,
  context: { conversationId: string; messageId?: string },
): Promise<void> {
  try {
    await task();
  } catch (error) {
    console.error("[SALLAM_BOT] incoming update creation failed", {
      ...context,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
