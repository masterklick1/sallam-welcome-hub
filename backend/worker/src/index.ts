import { classifyDatabaseEndpoint, createDatabase, createReusableDatabase } from "./lib/database";
import { isAuthorizedControlCenterMetricsRequest, readControlCenterMetrics } from "./lib/control-center-metrics";
import { ApiError, errorResponse, readJsonBody } from "./lib/api-error";
import { AuthService } from "./lib/auth-service";
import { PrismaRegistrationRepository } from "./lib/prisma-registration-repository";
import { RegistrationService } from "./lib/registration-service";
import { UnconfiguredVerificationProvider } from "./lib/verification-delivery";
import { ResendEmailVerificationProvider } from "./lib/resend-email-provider";
import { ChatService } from "./lib/chat-service";
import { PasswordResetService } from "./lib/password-reset-service";
import { LinkedDeviceService } from "./lib/linked-device-service";
import { E2EERelayService } from "./lib/e2ee-relay-service";
import { MessageMutationService } from "./lib/message-mutation-service";
import { MediaService } from "./lib/media-service";
import { createRealtimeTicket, verifyRealtimeTicket } from "./lib/realtime-ticket";
import { isUuid, markRealtimeDelivered } from "./lib/realtime-store";
import { SallamUserGateway } from "./lib/sallam-user-gateway";
import { PrivacyService, loadLivePrivacy, purgeExpiredMessages } from "./lib/privacy-service";
import { AccountSecurityService } from "./lib/account-security-service";
import { newDeviceNotice } from "./lib/security-notice";
import { isTranslationLanguage, translateText, type TranslationAI } from "./lib/translation";
import { buildSallamIceServers } from "./lib/ice-servers";
import { isHumanCallPair } from "./lib/call-identity";
import { BotService } from "./lib/bot-service";
import { BotKnowledgeService, searchBotKnowledge } from "./lib/bot-knowledge-service";
import { createBotMessageDispatcher } from "./lib/bot-message-dispatch";
import { createBotMessageEditDispatcher } from "./lib/bot-message-edit-dispatch";
import { generateBotReply } from "./lib/bot-ai-reply";
import { createBotAutoReplyHandler } from "./lib/bot-auto-reply-handler";
import { loadBotConversationHistory } from "./lib/bot-history";
import { BotRuntimeService, enqueueBotChatMemberUpdate, isolateBotUpdateFailure, requireBotClientMessageId } from "./lib/bot-runtime-service";
import { normalizeBotChatAction } from "./lib/bot-chat-action";
import { createBotInlineQuery } from "./lib/bot-inline-query";
import { purgeExpiredBotReceipts } from "./lib/bot-receipt-purge";
import { isBotRuntimeEnabled } from "./lib/bot-feature";
import { enforceBotApiRateLimit, type BotApiRateLimitBinding } from "./lib/bot-api-rate-limit";
import { hasInlineKeyboardCallback, normalizeInlineKeyboard } from "./lib/bot-inline-keyboard";
import { normalizeBotReplyMarkup } from "./lib/bot-reply-keyboard";
import { resolveBotMediaKind, validateBotMediaContentType } from "./lib/bot-media-method";
import { createBotPoll, stopBotPoll, voteBotPoll } from "./lib/bot-poll-service";

export interface Env {
  APP_ENV: string;
  ALLOWED_ORIGINS: string;
  DATABASE_URL?: string;
  BOT_RUNTIME_ENABLED?: string;
  BOT_API_RATE_LIMITER?: BotApiRateLimitBinding;
  BOT_API_POLL_RATE_LIMITER?: BotApiRateLimitBinding;
  BOT_API_WRITE_RATE_LIMITER?: BotApiRateLimitBinding;
  BOT_API_MEDIA_RATE_LIMITER?: BotApiRateLimitBinding;
  SALLAM_VERIFICATION_SECRET?: string;
  SALLAM_ACCESS_TOKEN_SECRET?: string;
  RESEND_API_KEY?: string;
  RESEND_FROM_EMAIL?: string;
  SALLAM_MEDIA?: R2Bucket;
  SALLAM_REALTIME?: DurableObjectNamespace;
  AI?: TranslationAI;
  TURN_URL?: string;
  TURN_USERNAME?: string;
  TURN_CREDENTIAL?: string;
  TURN_KEY_ID?: string;
  TURN_KEY_API_TOKEN?: string;
  CONTROL_CENTER_METRICS_SECRET?: string;
}

type HealthPayload = {
  service: "sallam-api";
  status: "ok" | "not_ready";
  environment: string;
  timestamp: string;
};

function json(data: unknown, status = 200, headers?: HeadersInit): Response {
  const responseHeaders = new Headers(headers);
  responseHeaders.set("content-type", "application/json; charset=utf-8");
  responseHeaders.set("cache-control", "no-store");
  return new Response(JSON.stringify(data), { status, headers: responseHeaders });
}

function corsHeaders(request: Request, env: Env): Headers {
  const origin = request.headers.get("origin");
  const allowed = new Set(
    (env.ALLOWED_ORIGINS ?? "")
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean),
  );
  const headers = new Headers({
    "access-control-allow-methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
    "access-control-allow-headers": "authorization, content-type, idempotency-key, x-request-id, x-file-name, x-sallam-e2ee-media",
    "access-control-max-age": "86400",
    vary: "Origin",
  });
  let previewOrLocalOrigin = false;
  if (origin) {
    try {
      const parsed = new URL(origin);
      const isLovablePreview =
        parsed.protocol === "https:" &&
        (parsed.hostname === "lovable.app" || parsed.hostname.endsWith(".lovable.app"));
      const isLocalDevelopment =
        parsed.protocol === "http:" && parsed.hostname === "localhost";
      previewOrLocalOrigin = isLovablePreview || isLocalDevelopment;
    } catch {
      // Invalid Origin values are never reflected into CORS headers.
    }
  }
  if (origin && (allowed.has(origin) || previewOrLocalOrigin)) {
    headers.set("access-control-allow-origin", origin);
  }
  return headers;
}

function requestId(request: Request): string {
  const supplied = request.headers.get("x-request-id");
  return supplied && /^[a-zA-Z0-9._-]{8,100}$/.test(supplied)
    ? supplied
    : crypto.randomUUID();
}

function registrationService(env: Env, prisma: ReturnType<typeof createDatabase>): RegistrationService {
  if (!env.SALLAM_VERIFICATION_SECRET || env.SALLAM_VERIFICATION_SECRET.length < 32) {
    throw new ApiError(503, "SERVICE_NOT_CONFIGURED", "Registration verification is not configured.");
  }
  return new RegistrationService(
    new PrismaRegistrationRepository(prisma),
    [
      env.RESEND_API_KEY
        ? new ResendEmailVerificationProvider(env.RESEND_API_KEY, env.RESEND_FROM_EMAIL || "SALLAM <auth@sallam.masterklick.co>")
        : new UnconfiguredVerificationProvider("EMAIL"),
    ],
    env.SALLAM_VERIFICATION_SECRET,
  );
}

/** Calls one account's realtime gateway. Never throws: these calls only speed things up. */
/** Delivers newly queued bot membership updates immediately; scheduled retries remain the fallback. */
function scheduleBotWebhookDelivery(env: Env, ctx: ExecutionContext | undefined, botId: string): void {
  if (!ctx || !env.DATABASE_URL) return;
  ctx.waitUntil((async () => {
    const webhookDb = createDatabase(env);
    try {
      const bot = await webhookDb.bot.findFirst({
        where: { id: botId, isActive: true, webhookUrl: { not: null }, webhookSecretHash: { not: null } },
        select: { ownerUserId: true },
      });
      if (bot) await new BotService(webhookDb, bot.ownerUserId).deliverWebhook(botId);
    } catch (error) {
      console.warn("[SALLAM_BOT] membership webhook delivery failed", String(error));
    } finally {
      await webhookDb.$disconnect().catch(() => undefined);
    }
  })());
}

async function callGateway(env: Env, userId: string, path: string, body: unknown): Promise<void> {
  if (!env.SALLAM_REALTIME) return;
  try {
    await env.SALLAM_REALTIME.get(env.SALLAM_REALTIME.idFromName(userId)).fetch("https://sallam-realtime" + path, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    });
  } catch (error) { console.warn("[SALLAM_RT] gateway call failed", path, String(error)); }
}

/** E2EE early delivery is part of the send result: network and non-2xx failures must propagate.
 * A 2xx response with delivered: 0 is still valid; offline devices recover from persisted envelopes.
 */
export async function callGatewayRequired(env: Env, userId: string, path: string, body: unknown): Promise<void> {
  if (!env.SALLAM_REALTIME) throw new Error("SALLAM realtime gateway is not configured.");
  const response = await env.SALLAM_REALTIME.get(env.SALLAM_REALTIME.idFromName(userId)).fetch("https://sallam-realtime" + path, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  if (!response.ok) {
    throw new Error(`SALLAM realtime gateway rejected ${path} with HTTP ${response.status}.`);
  }
}

/** Gives each account's gateway its current "who may see me online" snapshot. */
async function syncLivePrivacy(env: Env, prisma: ReturnType<typeof createDatabase>, userIds: string[]): Promise<void> {
  if (!env.SALLAM_REALTIME) return;
  await Promise.all([...new Set(userIds)].map(async (userId) => {
    try { await callGateway(env, userId, "/privacy", { userId, ...(await loadLivePrivacy(prisma, userId)) }); }
    catch (error) { console.warn("[SALLAM_RT] privacy sync failed", String(error)); }
  }));
}

async function handleAuth(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
  if (request.method !== "POST") throw new ApiError(405, "METHOD_NOT_ALLOWED", "Method not allowed.");
  if (!env.DATABASE_URL || !env.SALLAM_ACCESS_TOKEN_SECRET || env.SALLAM_ACCESS_TOKEN_SECRET.length < 32) {
    throw new ApiError(503, "SERVICE_NOT_CONFIGURED", "Authentication service is not configured.");
  }
  const body = await readJsonBody(request);
  const prisma = createDatabase(env);
  try {
    const auth = new AuthService(prisma, env.SALLAM_ACCESS_TOKEN_SECRET);
    const path = new URL(request.url).pathname;
    if (path === "/api/v1/auth/login") {
      const { newDevice, ...tokens } = await auth.login(body);
      if (newDevice && env.RESEND_API_KEY) {
        const notice = newDeviceNotice({
          locale: (body as { locale?: unknown } | null)?.locale, deviceName: newDevice.deviceName, at: new Date(),
        });
        const send = new ResendEmailVerificationProvider(env.RESEND_API_KEY, env.RESEND_FROM_EMAIL || "SALLAM <auth@sallam.masterklick.co>")
          .sendNotice({ to: newDevice.email, ...notice });
        if (ctx) ctx.waitUntil(send); else await send;
      }
      return json({ success: true, data: tokens, error: null });
    }
    if (path === "/api/v1/auth/password") {
      const session = await auth.authenticate(request.headers.get("authorization"));
      const result = await new AccountSecurityService(prisma, session.userId, session.sessionId).changePassword(body);
      await callGateway(env, session.userId, "/drop-sockets", { keepSessionId: session.sessionId });
      return json({ success: true, data: result, error: null });
    }
    if (path === "/api/v1/auth/refresh") return json({ success: true, data: await auth.refresh(body), error: null });
    if (path === "/api/v1/auth/logout") {
      const session = await auth.authenticate(request.headers.get("authorization"));
      return json({ success: true, data: await auth.logout(session.sessionId, session.userId), error: null });
    }
    throw new ApiError(404, "NOT_FOUND", "Route not found.");
  } finally { await prisma.$disconnect(); }
}
type RealtimePayload =
  | { event: "message_created" | "message_updated"; conversationId: string; message: unknown }
  | { event: "conversation_created"; conversationId: string }
  | { event: "bot_callback_answered"; messageId: string; text: string | null; showAlert: boolean }
  | { event: "bot_inline_results"; botId: string; inlineQueryId: string; results: unknown; cacheTime: number; isPersonal: boolean; nextOffset: string }
  | { event: "poll_updated"; conversationId: string; pollId: string; poll: unknown }
  | { event: "conversation_updated"; conversationId: string; disappearAfterSeconds?: number | null; encryptionMode?: "PLAINTEXT" | "E2EE"; pinnedMessageId?: string | null; title?: string | null; description?: string | null; avatarKey?: string | null; removedUserId?: string; deleted?: boolean }
  | { event: "receipts_updated"; conversationId: string; userId: string; readAt: string; receiptUpdates: Array<{ messageId: string; senderId: string; receipts: Array<{ userId: string; status: string; deliveredAt: Date | string | null; readAt: Date | string | null }> }> };
type MessageReceiptView = { userId: string; status: string; deliveredAt: Date | string | null; readAt: Date | string | null };

/** Relays an event and returns the accounts that had an open connection. */
async function publishRealtime(env: Env, userIds: string[], payload: RealtimePayload): Promise<string[]> {
  if (!env.SALLAM_REALTIME) return [];
  const body = JSON.stringify(payload);
  const results = await Promise.all([...new Set(userIds)].map(async (userId) => {
    try {
      const id = env.SALLAM_REALTIME!.idFromName(userId);
      const response = await env.SALLAM_REALTIME!.get(id).fetch("https://sallam-realtime/broadcast", {
        method: "POST", headers: { "content-type": "application/json" }, body,
      });
      if (!response.ok) return null;
      const result = await response.json().catch(() => null) as { delivered?: number } | null;
      return result?.delivered ? userId : null;
    } catch { return null; }
  }));
  return results.filter((userId): userId is string => userId !== null);
}

const receiptsOf = (message: unknown): MessageReceiptView[] => {
  const receipts = (message as { receipts?: unknown } | null)?.receipts;
  return Array.isArray(receipts) ? receipts.filter((receipt): receipt is MessageReceiptView => typeof receipt?.userId === "string") : [];
};

/**
 * Relays a stored message, then records and reports "delivered" for every
 * recipient whose device received it, so the sender sees the second tick at once.
 */
async function publishCreatedMessage(env: Env, senderId: string, conversationId: string, message: unknown): Promise<void> {
  const messageId = (message as { id?: unknown }).id;
  const receipts = receiptsOf(message);
  const reached = await publishRealtime(env, [...receipts.map((receipt) => receipt.userId), senderId], { event: "message_created", conversationId, message });
  const delivered = reached.filter((userId) => userId !== senderId);
  if (typeof messageId !== "string" || !delivered.length) return;
  const at = new Date().toISOString();
  const prisma = createDatabase(env);
  try {
    await markRealtimeDelivered((sql, params) => prisma.$queryRawUnsafe(sql, ...params) as Promise<Array<Record<string, unknown>>>, messageId, delivered, at);
  } finally { await prisma.$disconnect().catch(() => undefined); }
  await publishRealtime(env, [senderId], {
    event: "receipts_updated", conversationId, userId: delivered[0]!, readAt: at,
    receiptUpdates: [{
      messageId, senderId,
      receipts: receipts.map((receipt) => delivered.includes(receipt.userId) && receipt.status === "SENT"
        ? { ...receipt, status: "DELIVERED", deliveredAt: at } : receipt),
    }],
  });
}

async function publishE2EEMessageCreated(env: Env, senderId: string, conversationId: string, messageId: string): Promise<void> {
  const prisma = createDatabase(env);
  try {
    const message = await prisma.message.findUnique({
      where: { id: messageId },
      include: {
        sender: { select: { id: true, username: true, displayName: true, sallamGoNumber: true, avatarKey: true } },
        replyTo: { select: { id: true, conversationId: true, senderId: true, kind: true, text: true, deletedAt: true, sender: { select: { id: true, username: true, displayName: true } } } },
        attachments: { select: { id: true, fileName: true, mimeType: true, sizeBytes: true, width: true, height: true, durationMs: true } },
        receipts: { select: { userId: true, status: true, deliveredAt: true, readAt: true } },
      },
    });
    if (message) await publishCreatedMessage(env, senderId, conversationId, message);
  } finally {
    await prisma.$disconnect().catch(() => undefined);
  }
}

async function handleChat(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
  if (!env.DATABASE_URL || !env.SALLAM_ACCESS_TOKEN_SECRET || env.SALLAM_ACCESS_TOKEN_SECRET.length < 32) {
    throw new ApiError(503, "SERVICE_NOT_CONFIGURED", "Chat service is not configured.");
  }
  const prisma = createDatabase(env);
  let deferredDisconnect = false;
  try {
    const auth = new AuthService(prisma, env.SALLAM_ACCESS_TOKEN_SECRET);
    const session = await auth.authenticate(request.headers.get("authorization"));
    const service = new ChatService(prisma, session.userId, session.sessionId);
    const messageMutations = new MessageMutationService(prisma, session.userId);
    const privacy = new PrivacyService(prisma, session.userId);
    if (!env.SALLAM_MEDIA && (new URL(request.url).pathname.startsWith("/api/v1/media/") || new URL(request.url).pathname.includes("/attachments"))) {
      throw new ApiError(503, "SERVICE_NOT_CONFIGURED", "Private media storage is not configured.");
    }
    const media = env.SALLAM_MEDIA ? new MediaService(prisma, env.SALLAM_MEDIA, session.userId) : null;
    const url = new URL(request.url);
    const path = url.pathname;
    let data: unknown;
    let realtimePayload: RealtimePayload | null = null;
    let realtimeRecipients: string[] = [];
    let createdMessage: { conversationId: string; message: unknown } | null = null;
    let changedMessageId: string | null = null;
    const pollVoteMatch = path.match(/^\/api\/v1\/polls\/([0-9a-f-]{36})\/vote$/i);
    if (pollVoteMatch && request.method === "POST") {
      if (!isBotRuntimeEnabled(env.BOT_RUNTIME_ENABLED)) throw new ApiError(404, "NOT_FOUND", "Route not found.");
      const input = await readJsonBody(request);
      if (typeof input !== "object" || input === null || Array.isArray(input)) {
        throw new ApiError(422, "VALIDATION_FAILED", "Poll vote details are invalid.");
      }
      await enforceBotApiRateLimit(env.BOT_API_RATE_LIMITER, `user:${session.userId}`, "requests");
      const pollId = pollVoteMatch[1]!;
      const result = await voteBotPoll(prisma, pollId, session.userId, (input as Record<string, unknown>).option_ids);
      data = result;
      const pollConversation = await prisma.botPoll.findUnique({ where: { id: pollId }, select: { conversationId: true, botId: true } });
      realtimeRecipients = pollConversation
        ? (await prisma.conversationMember.findMany({ where: { conversationId: pollConversation.conversationId, leftAt: null }, select: { userId: true } })).map((member) => member.userId)
        : [session.userId];
      if (pollConversation) realtimePayload = { event: "poll_updated", conversationId: pollConversation.conversationId, pollId, poll: result };
      if (ctx && pollConversation) scheduleBotWebhookDelivery(env, ctx, pollConversation.botId);
    } else if (path === "/api/v1/bot-callbacks/answer" && request.method === "POST") {
      if (!isBotRuntimeEnabled(env.BOT_RUNTIME_ENABLED)) throw new ApiError(404, "NOT_FOUND", "Route not found.");
      const input = await readJsonBody(request);
      if (typeof input !== "object" || input === null || Array.isArray(input)) {
        throw new ApiError(422, "VALIDATION_FAILED", "Callback details are invalid.");
      }
      await enforceBotApiRateLimit(env.BOT_API_RATE_LIMITER, `user:${session.userId}`, "requests");
      const callbackInput = input as Record<string, unknown>;
      const messageId = typeof callbackInput.message_id === "string" ? callbackInput.message_id : "";
      const callbackData = typeof callbackInput.data === "string" ? callbackInput.data : "";
      if (!isUuid(messageId) || !callbackData || new TextEncoder().encode(callbackData).byteLength > 64) {
        throw new ApiError(422, "VALIDATION_FAILED", "Valid message_id and callback data (1–64 UTF-8 bytes) are required.");
      }
      const stored = await prisma.botMessageMarkup.findFirst({
        where: {
          messageId,
          bot: { isActive: true, runtimeUserId: { not: null } },
          message: {
            deletedAt: null,
            sender: { isBot: true, isActive: true },
            conversation: {
              encryptionMode: "PLAINTEXT",
              members: { some: { userId: session.userId, leftAt: null } },
            },
          },
        },
        select: { botId: true, conversationId: true, replyMarkup: true, bot: { select: { ownerUserId: true } } },
      });
      if (!stored || !hasInlineKeyboardCallback(stored.replyMarkup, callbackData)) {
        throw new ApiError(404, "NOT_FOUND", "Inline keyboard callback is unavailable.");
      }
      const botService = new BotService(prisma, stored.bot.ownerUserId);
      const callback = await botService.createCallbackQuery(stored.botId, {
        chatId: stored.conversationId,
        messageId,
        fromUserId: session.userId,
        data: callbackData,
      });
      if (callback.webhook && ctx) {
        ctx.waitUntil((async () => {
          const webhookDb = createDatabase(env);
          try { await new BotService(webhookDb, stored.bot.ownerUserId).deliverWebhook(stored.botId); }
          catch (error) { console.warn("[SALLAM_BOT] callback webhook delivery failed", String(error)); }
          finally { await webhookDb.$disconnect().catch(() => undefined); }
        })());
      }
      data = { callback_query_id: callback.callback_query_id, accepted: true };
    } else if ((path === "/api/calls/ice-servers" || path === "/api/v1/calls/ice-servers") && request.method === "GET") {
      data = { iceServers: await buildSallamIceServers(env) };
    } else if (path === "/api/v1/calls/authorize" && request.method === "POST") {
      const body = await readJsonBody(request) as Record<string, unknown>;
      const conversationId = body.conversationId;
      if (!isUuid(conversationId)) {
        throw new ApiError(400, "VALIDATION_FAILED", "Conversation ID is invalid.");
      }
      const conversation = await prisma.conversation.findFirst({
        where: {
          id: conversationId,
          type: "DIRECT",
          members: { some: { userId: session.userId, leftAt: null } },
        },
        select: {
          members: {
            where: { leftAt: null },
            select: { userId: true, user: { select: { isBot: true } } },
          },
        },
      });
      const participants = conversation?.members ?? [];
      const peer = participants.find((member) => member.userId !== session.userId);
      const peerId = peer?.userId;
      if (!conversation || !peerId || !isHumanCallPair(participants, session.userId, peerId)) {
        throw new ApiError(403, "FORBIDDEN", "Calls are available only in an active one-to-one conversation.");
      }
      if (!env.SALLAM_REALTIME) {
        throw new ApiError(503, "SERVICE_NOT_CONFIGURED", "Call signaling is not configured.");
      }
      const gateway = env.SALLAM_REALTIME.get(env.SALLAM_REALTIME.idFromName(session.userId));
      const authorization = await gateway.fetch("https://sallam-realtime/call-authorize", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ sessionId: session.sessionId, conversationId, peerId }),
      });
      if (!authorization.ok) {
        throw new ApiError(403, "PRIVACY_RESTRICTED", "Calls are unavailable for this conversation.");
      }
      data = { authorized: true, peerId };
    } else if (path === "/api/v1/calls/history" && request.method === "POST") {
      const body = await readJsonBody(request) as Record<string, unknown>;
      const callId = body.callId;
      const conversationId = body.conversationId;
      const callerId = body.callerId;
      const calleeId = body.calleeId;
      const mediaType = body.mediaType;
      const status = body.status;
      const startedAt = body.startedAt;
      const answeredAt = body.answeredAt;
      const endedAt = body.endedAt;
      const durationSeconds = body.durationSeconds;
      if (!isUuid(callId) || !isUuid(conversationId) || !isUuid(callerId) || !isUuid(calleeId) ||
          callerId === calleeId || (mediaType !== "AUDIO" && mediaType !== "VIDEO") ||
          !["MISSED", "REJECTED", "CANCELLED", "COMPLETED", "FAILED"].includes(String(status)) ||
          typeof startedAt !== "number" || !Number.isFinite(startedAt) ||
          startedAt > Date.now() + 300_000 || startedAt < Date.now() - 30 * 24 * 60 * 60_000 ||
          (answeredAt !== undefined && answeredAt !== null && (typeof answeredAt !== "number" || !Number.isFinite(answeredAt))) ||
          (endedAt !== undefined && endedAt !== null && (typeof endedAt !== "number" || !Number.isFinite(endedAt))) ||
          (durationSeconds !== undefined && durationSeconds !== null && (!Number.isInteger(durationSeconds) || Number(durationSeconds) < 0 || Number(durationSeconds) > 86_400))) {
        throw new ApiError(400, "VALIDATION_FAILED", "Call history details are invalid.");
      }
      if (session.userId !== callerId && session.userId !== calleeId) {
        throw new ApiError(403, "FORBIDDEN", "You are not a participant in this call.");
      }
      const conversation = await prisma.conversation.findFirst({
        where: { id: conversationId, type: "DIRECT" },
        select: { id: true },
      });
      if (!conversation) throw new ApiError(404, "NOT_FOUND", "Direct conversation was not found.");
      const members = await prisma.conversationMember.findMany({
        where: { conversationId, leftAt: null, userId: { in: [callerId, calleeId] } },
        select: { userId: true, user: { select: { isBot: true } } },
      });
      if (!isHumanCallPair(members, callerId, calleeId)) {
        throw new ApiError(403, "FORBIDDEN", "Both call participants must be human members of this conversation.");
      }
      const existing = await prisma.call.findUnique({ where: { id: callId } });
      if (existing && (existing.conversationId !== conversationId || existing.callerId !== callerId || existing.calleeId !== calleeId)) {
        throw new ApiError(409, "CONFLICT", "This call ID is already associated with another call.");
      }
      const callStatus = status as "MISSED" | "REJECTED" | "CANCELLED" | "COMPLETED" | "FAILED";
      data = await prisma.call.upsert({
        where: { id: callId },
        create: {
          id: callId, conversationId, callerId, calleeId,
          mediaType: mediaType === "VIDEO" ? "VIDEO" : "AUDIO",
          status: callStatus,
          startedAt: new Date(startedAt),
          answeredAt: typeof answeredAt === "number" ? new Date(answeredAt) : null,
          endedAt: typeof endedAt === "number" ? new Date(endedAt) : new Date(),
          durationSeconds: typeof durationSeconds === "number" ? durationSeconds : null,
        },
        update: {
          status: callStatus,
          ...(typeof answeredAt === "number" ? { answeredAt: new Date(answeredAt) } : {}),
          endedAt: typeof endedAt === "number" ? new Date(endedAt) : new Date(),
          ...(typeof durationSeconds === "number" ? { durationSeconds } : {}),
        },
      });
      const systemMessageClientId = `call:${callId}`;
      const existingSystemMessage = await prisma.message.findUnique({
        where: { senderId_clientMessageId: { senderId: callerId, clientMessageId: systemMessageClientId } },
        select: { id: true },
      });
      if (!existingSystemMessage) {
        const endedAtDate = typeof endedAt === "number" ? new Date(endedAt) : new Date();
        await prisma.conversation.update({ where: { id: conversationId }, data: { lastMessageAt: endedAtDate } });
        const systemMessage = await prisma.message.upsert({
          where: { senderId_clientMessageId: { senderId: callerId, clientMessageId: systemMessageClientId } },
          create: {
            conversationId,
            senderId: callerId,
            clientMessageId: systemMessageClientId,
            kind: "SYSTEM",
            text: `call:${mediaType}:${callStatus}:${typeof durationSeconds === "number" ? durationSeconds : 0}`,
            createdAt: endedAtDate,
            receipts: {
              create: members.filter((member) => member.userId !== callerId).map((member) => ({
                userId: member.userId,
                status: "SENT" as const,
              })),
            },
          },
          update: {},
          include: {
            sender: { select: { id: true, username: true, displayName: true, sallamGoNumber: true, avatarKey: true } },
            attachments: true,
            receipts: true,
          },
        });
        createdMessage = { conversationId, message: systemMessage };
        realtimeRecipients = members.map((member) => member.userId);
      }
    } else if (/^\/api\/v1\/conversations\/[0-9a-f-]{36}\/calls$/i.test(path) && request.method === "GET") {
      const conversationId = path.split("/")[4]!;
      const conversation = await prisma.conversation.findFirst({
        where: { id: conversationId, type: "DIRECT", members: { some: { userId: session.userId, leftAt: null } } },
        select: { id: true },
      });
      if (!conversation) throw new ApiError(404, "NOT_FOUND", "Direct conversation was not found.");
      data = await prisma.call.findMany({
        where: { conversationId },
        orderBy: { startedAt: "desc" },
        take: 50,
      });
    } else if (path === "/api/v1/realtime/ticket" && request.method === "POST") {
      data = await createRealtimeTicket(session.userId, session.sessionId, session.deviceId, env.SALLAM_ACCESS_TOKEN_SECRET!);
    } else if (path === "/api/v1/media/upload" && request.method === "POST" && media) {
      data = await media.upload(request);
    } else if (/^\/api\/v1\/media\/upload\/[0-9a-f-]{36}$/i.test(path) && request.method === "DELETE" && media) {
      data = await media.discardUpload(path.split("/").pop()!);
    } else if (/^\/api\/v1\/media\/[0-9a-f-]{36}$/i.test(path) && request.method === "GET" && media) {
      return await media.download(path.split("/").pop()!);
    } else if (/^\/api\/v1\/messages\/[0-9a-f-]{36}\/attachments$/i.test(path) && request.method === "POST" && media) {
      const body = await readJsonBody(request);
      const messageId = path.split("/")[4]!;
      data = await media.attach(messageId, typeof body === "object" && body !== null && "uploadId" in body ? body.uploadId : undefined);
      const updatedMessage = await prisma.message.findUnique({
        where: { id: messageId },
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
      if (updatedMessage) {
        realtimePayload = {
          event: "message_updated",
          conversationId: updatedMessage.conversationId,
          message: {
            ...updatedMessage,
            replyTo: updatedMessage.replyTo?.conversationId === updatedMessage.conversationId ? updatedMessage.replyTo : null,
            attachments: updatedMessage.attachments.map((attachment) => ({ ...attachment, sizeBytes: Number(attachment.sizeBytes) })),
          },
        };
        const members = await prisma.conversationMember.findMany({
          where: { conversationId: updatedMessage.conversationId, leftAt: null },
          select: { userId: true },
        });
        realtimeRecipients = members.map((member) => member.userId);
      }
    } else if (path === "/api/v1/presence/heartbeat" && request.method === "POST") {
      data = await service.heartbeat();
    } else if (path === "/api/v1/users/me" && request.method === "GET") {
      data = await service.getMyProfile();
    } else if (path === "/api/v1/users/me" && request.method === "PATCH") {
      data = await service.updateMyProfile(await readJsonBody(request));
    } else if (path === "/api/v1/users/search" && request.method === "GET") {
      data = await service.searchUsers(url.searchParams.get("q"));
    } else if (path === "/api/v1/contacts" && request.method === "GET") {
      data = await service.listContacts(url.searchParams.get("q") ?? undefined);
    } else if (path === "/api/v1/contacts" && request.method === "POST") {
      data = await service.addContact(await readJsonBody(request));
      await syncLivePrivacy(env, prisma, [session.userId]);
    } else if (path === "/api/v1/privacy" && request.method === "GET") {
      data = await privacy.getSettings();
    } else if (path === "/api/v1/privacy" && request.method === "PATCH") {
      data = await privacy.updateSettings(await readJsonBody(request));
      await syncLivePrivacy(env, prisma, [session.userId]);
    } else if (path === "/api/v1/blocks" && request.method === "GET") {
      data = await privacy.listBlocked();
    } else if (path === "/api/v1/blocks" && request.method === "POST") {
      const result = await privacy.block(await readJsonBody(request));
      data = result;
      await syncLivePrivacy(env, prisma, [session.userId, result.userId]);
    } else if (/^\/api\/v1\/blocks\/[0-9a-f-]{36}$/i.test(path) && request.method === "DELETE") {
      const result = await privacy.unblock(path.split("/").pop()!);
      data = result;
      // The block record is already deleted. Do not make the user's HTTP response
      // wait for two separate Realtime Gateway privacy refreshes.
      const privacySync = syncLivePrivacy(env, prisma, [session.userId, result.userId]);
      if (ctx) ctx.waitUntil(privacySync);
      else await privacySync;
    } else if (/^\/api\/v1\/conversations\/[0-9a-f-]{36}$/i.test(path) && request.method === "PATCH") {
      const { memberIds, ...result } = await privacy.setDisappearing(path.split("/").pop()!, await readJsonBody(request));
      data = result;
      realtimePayload = { event: "conversation_updated", ...result };
      realtimeRecipients = memberIds;
    } else if (/^\/api\/v1\/conversations\/[0-9a-f-]{36}\/pin$/i.test(path) && request.method === "POST") {
      const conversationId = path.split("/")[4]!;
      const input = await readJsonBody(request);
      const result = await service.pinMessage(conversationId, (input as Record<string, unknown>)?.messageId);
      const { memberIds, ...pinData } = result;
      data = pinData;
      realtimePayload = { event: "conversation_updated", ...pinData };
      realtimeRecipients = memberIds;
    } else if (/^\/api\/v1\/conversations\/[0-9a-f-]{36}\/pin$/i.test(path) && request.method === "DELETE") {
      const conversationId = path.split("/")[4]!;
      const { memberIds, ...pinData } = await service.unpinMessage(conversationId);
      data = pinData;
      realtimePayload = { event: "conversation_updated", ...pinData };
      realtimeRecipients = memberIds;
    } else if (path === "/api/v1/users/me/avatar" && request.method === "POST" && media) {
      data = await media.uploadUserAvatar(request);
    } else if (path === "/api/v1/users/me/avatar" && request.method === "GET" && media) {
      return await media.downloadUserAvatar();
    } else if (new RegExp("^/api/v1/users/[0-9a-f-]{36}/avatar$", "i").test(path) && request.method === "GET" && media) {
      return await media.downloadPeerUserAvatar(path.split("/")[4]!);
    } else if (path === "/api/v1/groups/discover" && request.method === "GET") {
      data = await service.discoverPublicGroups(url.searchParams.get("q"));
    } else if (/^\/api\/v1\/groups\/[0-9a-f-]{36}\/join$/i.test(path) && request.method === "POST") {
      const result = await service.joinPublicGroup(path.split("/")[4]!);
      data = { conversationId: result.conversationId, joined: result.joined };
      realtimePayload = { event: "conversation_updated", conversationId: result.conversationId };
      realtimeRecipients = result.memberIds;
    } else if (/^\/api\/v1\/groups\/[0-9a-f-]{36}\/bots$/i.test(path) && request.method === "POST") {
      if (!isBotRuntimeEnabled(env.BOT_RUNTIME_ENABLED)) throw new ApiError(404, "NOT_FOUND", "Route not found.");
      const input = await readJsonBody(request);
      const result = await service.addGroupBot(path.split("/")[4]!, typeof input === "object" && input !== null && !Array.isArray(input) ? (input as Record<string, unknown>).botId : null);
      const update = await enqueueBotChatMemberUpdate(prisma, {
        botId: result.addedBotId, conversationId: result.conversationId, actorUserId: session.userId,
        oldStatus: "left", newStatus: "member",
      }).catch((error) => {
        console.error("[SALLAM_BOT] my_chat_member enqueue failed", String(error));
        return null;
      });
      if (update?.webhook) scheduleBotWebhookDelivery(env, ctx, result.addedBotId);
      data = { conversationId: result.conversationId, addedBotId: result.addedBotId };
      realtimePayload = { event: "conversation_updated", conversationId: result.conversationId };
      realtimeRecipients = result.memberIds;
    } else if (path === "/api/v1/groups" && request.method === "POST") {
      const result = await service.createGroup(await readJsonBody(request));
      data = { conversationId: result.conversationId, inviteCode: result.inviteCode };
      realtimePayload = { event: "conversation_created", conversationId: result.conversationId };
      realtimeRecipients = result.memberIds;
    } else if (/^\/api\/v1\/groups\/[0-9a-f-]{36}\/avatar$/i.test(path) && request.method === "GET" && media) {
      return await media.downloadGroupAvatar(path.split("/")[4]!);
    } else if (/^\/api\/v1\/groups\/[0-9a-f-]{36}\/avatar$/i.test(path) && request.method === "POST" && media) {
      const result = await media.uploadGroupAvatar(path.split("/")[4]!, request);
      data = { conversationId: result.conversationId, avatarKey: result.avatarKey };
      realtimePayload = { event: "conversation_updated", conversationId: result.conversationId, avatarKey: result.avatarKey };
      realtimeRecipients = result.memberIds;
    } else if (/^\/api\/v1\/groups\/[0-9a-f-]{36}$/i.test(path) && request.method === "GET") {
      data = await service.getGroupDetails(path.split("/")[4]!);
    } else if (/^\/api\/v1\/groups\/[0-9a-f-]{36}\/owner$/i.test(path) && request.method === "PATCH") {
      const input = await readJsonBody(request) as Record<string, unknown>;
      const result = await service.transferGroupOwnership(path.split("/")[4]!, input.userId);
      data = { conversationId: result.conversationId, ownerUserId: result.ownerUserId };
      realtimePayload = { event: "conversation_updated", conversationId: result.conversationId };
      realtimeRecipients = result.memberIds;
    } else if (/^\/api\/v1\/groups\/[0-9a-f-]{36}$/i.test(path) && request.method === "DELETE") {
      const result = await service.deleteGroup(path.split("/")[4]!);
      data = { conversationId: result.conversationId, deleted: result.deleted };
      realtimePayload = { event: "conversation_updated", conversationId: result.conversationId, deleted: true };
      realtimeRecipients = result.memberIds;
    } else if (/^\/api\/v1\/groups\/[0-9a-f-]{36}$/i.test(path) && request.method === "PATCH") {
      const result = await service.updateGroup(path.split("/")[4]!, await readJsonBody(request));
      const { memberIds, ...group } = result;
      data = group;
      realtimePayload = { event: "conversation_updated", conversationId: group.id, title: group.title, description: group.description, avatarKey: group.avatarKey };
      realtimeRecipients = memberIds;
    } else if (/^\/api\/v1\/groups\/[0-9a-f-]{36}\/members$/i.test(path) && request.method === "POST") {
      const input = await readJsonBody(request) as Record<string, unknown>;
      const result = await service.addGroupMember(path.split("/")[4]!, input.userId);
      data = { conversationId: result.conversationId, addedUserId: result.addedUserId };
      realtimePayload = { event: "conversation_updated", conversationId: result.conversationId };
      realtimeRecipients = result.memberIds;
    } else if (/^\/api\/v1\/groups\/[0-9a-f-]{36}\/members\/[0-9a-f-]{36}$/i.test(path) && request.method === "DELETE") {
      const parts = path.split("/");
      const result = await service.removeGroupMember(parts[4]!, parts[6]!);
      if (result.targetIsBot) {
        const targetBot = await prisma.bot.findFirst({ where: { runtimeUserId: result.removedUserId }, select: { id: true } });
        if (targetBot) {
          const update = await enqueueBotChatMemberUpdate(prisma, {
            botId: targetBot.id, conversationId: result.conversationId, actorUserId: session.userId,
            oldStatus: result.previousRole === "ADMIN" ? "administrator" : "member", newStatus: "left",
          }).catch((error) => {
            console.error("[SALLAM_BOT] my_chat_member enqueue failed", String(error));
            return null;
          });
          if (update?.webhook) scheduleBotWebhookDelivery(env, ctx, targetBot.id);
        }
      }
      data = { conversationId: result.conversationId, removedUserId: result.removedUserId, left: result.left };
      realtimePayload = { event: "conversation_updated", conversationId: result.conversationId, removedUserId: result.removedUserId };
      realtimeRecipients = [...result.memberIds, result.removedUserId];
    } else if (/^\/api\/v1\/groups\/[0-9a-f-]{36}\/members\/[0-9a-f-]{36}$/i.test(path) && request.method === "PATCH") {
      const parts = path.split("/");
      const input = await readJsonBody(request) as Record<string, unknown>;
      const result = await service.changeGroupMemberRole(parts[4]!, parts[6]!, input.role);
      if (result.targetIsBot && result.previousRole !== result.role) {
        const targetBot = await prisma.bot.findFirst({ where: { runtimeUserId: result.userId }, select: { id: true } });
        if (targetBot) {
          const update = await enqueueBotChatMemberUpdate(prisma, {
            botId: targetBot.id, conversationId: result.conversationId, actorUserId: session.userId,
            oldStatus: result.previousRole === "ADMIN" ? "administrator" : "member",
            newStatus: result.role === "ADMIN" ? "administrator" : "member",
          }).catch((error) => {
            console.error("[SALLAM_BOT] my_chat_member enqueue failed", String(error));
            return null;
          });
          if (update?.webhook) scheduleBotWebhookDelivery(env, ctx, targetBot.id);
        }
      }
      data = { conversationId: result.conversationId, userId: result.userId, role: result.role };
      realtimePayload = { event: "conversation_updated", conversationId: result.conversationId };
      realtimeRecipients = result.memberIds;
    } else if (/^\/api\/v1\/groups\/[0-9a-f-]{36}\/invite\/regenerate$/i.test(path) && request.method === "POST") {
      const result = await service.regenerateGroupInvite(path.split("/")[4]!);
      data = { inviteCode: result.inviteCode, inviteLink: result.inviteLink };
      realtimePayload = { event: "conversation_updated", conversationId: result.conversationId };
      realtimeRecipients = result.memberIds;
    } else if (/^\/api\/v1\/groups\/join\/[A-Za-z0-9_-]{16,64}$/i.test(path) && request.method === "POST") {
      const result = await service.joinGroupByInvite(path.split("/")[5]!);
      data = { conversationId: result.conversationId, joined: result.joined };
      realtimePayload = { event: "conversation_updated", conversationId: result.conversationId };
      realtimeRecipients = result.memberIds;
    } else if (path === "/api/v1/conversations" && request.method === "GET") {
      data = await service.listConversations();
    } else if (path === "/api/v1/conversations" && request.method === "POST") {
      data = await service.createDirectConversation(await readJsonBody(request));
    } else if (path === "/api/v1/translate" && request.method === "POST") {
      const input = await readJsonBody(request) as Record<string, unknown>;
      if (typeof input.text !== "string" || input.text.length > 4000 ||
          !isTranslationLanguage(input.sourceLanguage) || !isTranslationLanguage(input.targetLanguage)) {
        throw new ApiError(422, "VALIDATION_FAILED", "Translation details are invalid.");
      }
      data = { text: await translateText(env.AI, input.text, input.sourceLanguage, input.targetLanguage),
        sourceLanguage: input.sourceLanguage, targetLanguage: input.targetLanguage };
    } else if (path === "/api/v1/messages" && request.method === "POST") {
      const input = await readJsonBody(request) as Record<string, unknown>;
      await service.assertPlaintextAllowed(input.conversationId);
      if (input.translateTo !== undefined) {
        if (!isTranslationLanguage(input.translateTo) || !isTranslationLanguage(input.translateFrom)) {
          throw new ApiError(422, "VALIDATION_FAILED", "Translation languages are invalid.");
        }
        if (typeof input.text === "string" && input.text.trim()) {
          const originalText = input.text.trim();
          try {
            input.text = await translateText(env.AI, originalText, input.translateFrom, input.translateTo);
            input.originalText = originalText;
            input.translatedFrom = input.translateFrom;
            input.translatedTo = input.translateTo;
          } catch (error) {
            console.warn("[SALLAM_TRANSLATION] send fallback to original:", String(error));
            input.text = originalText;
          }
        }
      }
      let preparedMedia: Awaited<ReturnType<NonNullable<typeof media>["prepareMessageAttachment"]>> | undefined;
      let forwardedMedia: Awaited<ReturnType<NonNullable<typeof media>["prepareForwardAttachments"]>> | undefined;
      try {
        if (input.sourceAttachmentIds !== undefined) {
          if (!media) throw new ApiError(503, "SERVICE_NOT_CONFIGURED", "Private media storage is not configured.");
          if (input.uploadId !== undefined) throw new ApiError(422, "VALIDATION_FAILED", "Cannot combine a new upload with forwarded attachments.");
          forwardedMedia = await media.prepareForwardAttachments(input.sourceAttachmentIds);
        } else if (input.uploadId !== undefined) {
          if (!media) throw new ApiError(503, "SERVICE_NOT_CONFIGURED", "Private media storage is not configured.");
          preparedMedia = await media.prepareMessageAttachment(input.uploadId);
        }
        data = await service.sendMessage(input, undefined, forwardedMedia ?? preparedMedia);
        if (preparedMedia) await media!.finalizeMessageAttachment(preparedMedia).catch((cleanupError) => {
          console.warn("[SALLAM_MEDIA] Staging cleanup deferred after committed message:", cleanupError);
        });
      } catch (error) {
        if (preparedMedia) await media!.rollbackMessageAttachment(preparedMedia).catch((cleanupError) => {
          console.error("[SALLAM_MEDIA] Atomic message attachment rollback failed:", cleanupError);
        });
        if (forwardedMedia?.length) await media!.rollbackForwardAttachments(forwardedMedia).catch((cleanupError) => {
          console.error("[SALLAM_MEDIA] Forwarded R2 rollback failed:", cleanupError);
        });
        throw error;
      }
      if (typeof input.conversationId === "string" && !(data as { duplicate?: boolean }).duplicate) {
        // The stored receipts already name every recipient; no extra lookup.
        createdMessage = { conversationId: input.conversationId, message: data };
      }
    } else if (path === "/api/v1/receipts/read" && request.method === "POST") {
      const input = await readJsonBody(request) as Record<string, unknown>;
      data = await service.markRead(input);
      if (typeof input.conversationId === "string") {
        const readResult = data as { readAt: string; receiptUpdates: Array<{ messageId: string; senderId: string; receipts: Array<{ userId: string; status: string; deliveredAt: Date | null; readAt: Date | null }> }> };
        realtimePayload = {
          event: "receipts_updated", conversationId: input.conversationId,
          userId: session.userId, readAt: readResult.readAt, receiptUpdates: readResult.receiptUpdates,
        };
        // Only the people whose messages were read need the update.
        realtimeRecipients = [...new Set(readResult.receiptUpdates.map((item) => item.senderId))];
      }
    } else if (/^\/api\/v1\/messages\/[0-9a-f-]{36}\/reaction$/i.test(path) && request.method === "POST") {
      data = await messageMutations.setReaction(path.split("/")[4], await readJsonBody(request));
      changedMessageId = path.split("/")[4]!;
    } else if (/^\/api\/v1\/messages\/[0-9a-f-]{36}\/hide$/i.test(path) && request.method === "POST") {
      data = await messageMutations.hideMessage(path.split("/")[4]);
    } else if (/^\/api\/v1\/messages\/[0-9a-f-]{36}$/i.test(path) && request.method === "PATCH") {
      data = await messageMutations.editMessage(path.split("/").pop(), await readJsonBody(request));
      changedMessageId = path.split("/").pop()!;
    } else if (/^\/api\/v1\/messages\/[0-9a-f-]{36}$/i.test(path) && request.method === "DELETE") {
      data = await messageMutations.deleteMessage(path.split("/").pop());
      changedMessageId = path.split("/").pop()!;
    } else {
      const typingMatch = path.match(/^\/api\/v1\/conversations\/([0-9a-f-]{36})\/typing$/i);
      const syncMatch = path.match(/^\/api\/v1\/conversations\/([0-9a-f-]{36})\/sync$/i);
      const messagesMatch = path.match(/^\/api\/v1\/conversations\/([0-9a-f-]{36})\/messages$/i);
      if (typingMatch && request.method === "POST") {
        const body = await readJsonBody(request);
        data = await service.setTyping(typingMatch[1], typeof body === "object" && body !== null && "typing" in body ? body.typing : undefined);
      } else if (syncMatch && request.method === "GET") {
        data = await service.syncMessages(syncMatch[1], url.searchParams.get("after") ?? undefined);
      } else if (messagesMatch && request.method === "GET") {
        data = await service.listMessages(messagesMatch[1], url.searchParams.get("before") ?? undefined);
      } else {
        throw new ApiError(404, "NOT_FOUND", "Route not found.");
      }
    }
    if (changedMessageId) {
      // An edited or deleted message must change on the other person's screen too.
      const conversationId = (data as { conversationId?: unknown } | null)?.conversationId;
      const changed = typeof conversationId === "string"
        ? await (service as unknown as { loadFullMessage(id: string, conversationId: string): Promise<Record<string, unknown> | null> })
          .loadFullMessage(changedMessageId, conversationId).catch(() => null)
        : null;
      if (changed && typeof conversationId === "string") {
        realtimePayload = { event: "message_updated", conversationId, message: changed };
        // Receipts name everyone but the sender; a reaction by a recipient must reach the sender too.
        const senderId = typeof changed.senderId === "string" ? [changed.senderId] : [];
        realtimeRecipients = [...new Set([...receiptsOf(changed).map((receipt) => receipt.userId), ...senderId, session.userId])];

        if (request.method === "PATCH" && ctx && isBotRuntimeEnabled(env.BOT_RUNTIME_ENABLED)) {
          const edited = data as { id?: unknown; text?: unknown; createdAt?: unknown; editedAt?: unknown };
          const createdAt = edited.createdAt instanceof Date
            ? edited.createdAt.toISOString()
            : typeof edited.createdAt === "string" ? edited.createdAt : new Date().toISOString();
          const editedAt = edited.editedAt instanceof Date
            ? edited.editedAt.toISOString()
            : typeof edited.editedAt === "string" ? edited.editedAt : new Date().toISOString();
          if (typeof edited.id === "string" && typeof edited.text === "string") {
            ctx.waitUntil((async () => {
              let botDb: ReturnType<typeof createDatabase> | null = null;
              try {
                botDb = createDatabase(env);
                await createBotMessageEditDispatcher(botDb, isBotRuntimeEnabled(env.BOT_RUNTIME_ENABLED))({
                  senderId: session.userId,
                  conversationId,
                  messageId: edited.id as string,
                  text: edited.text as string,
                  createdAt,
                  editedAt,
                });
              } catch (error) {
                console.warn("[SALLAM_BOT] edited-message dispatch failed", String(error));
              } finally {
                if (botDb) await botDb.$disconnect().catch(() => undefined);
              }
            })());
          }
        }
      }
    }
    if (createdMessage) {
      ctx?.waitUntil(publishCreatedMessage(env, session.userId, createdMessage.conversationId, createdMessage.message)
        .catch((error) => console.warn("[SALLAM_RT] message relay failed", String(error))));

      const dispatchInput = {
        senderId: session.userId,
        conversationId: createdMessage.conversationId,
        messageId: typeof (createdMessage.message as Record<string, unknown>).id === "string"
          ? (createdMessage.message as Record<string, unknown>).id as string
          : "",
        text: typeof (createdMessage.message as Record<string, unknown>).text === "string"
          ? (createdMessage.message as Record<string, unknown>).text as string
          : "",
        createdAt: (createdMessage.message as Record<string, unknown>).createdAt instanceof Date
          ? ((createdMessage.message as Record<string, unknown>).createdAt as Date).toISOString()
          : typeof (createdMessage.message as Record<string, unknown>).createdAt === "string"
            ? (createdMessage.message as Record<string, unknown>).createdAt as string
            : new Date().toISOString(),
      };
      if (ctx) {
        // Bot update creation and webhook network delivery must never hold the
        // user's message request open. Use a separate DB client for background work.
        ctx.waitUntil((async () => {
          const botDb = createDatabase(env);
          try {
            await isolateBotUpdateFailure(
              () => createBotMessageDispatcher(
                botDb,
                isBotRuntimeEnabled(env.BOT_RUNTIME_ENABLED),
                undefined,
                createBotAutoReplyHandler({
                  loadHistory: (bot, incoming) =>
                    loadBotConversationHistory(botDb, bot.runtimeUserId, incoming),
                  loadKnowledge: (bot, incoming) =>
                    searchBotKnowledge(botDb, bot.id, incoming.text, env.AI),
                  generate: (bot, text, history, knowledge) => generateBotReply(env.AI, {
                    instructions: bot.instructions,
                    welcomeMessage: bot.welcomeMessage,
                  }, text, history, knowledge),
                  send: async (bot, message) => new ChatService(botDb, bot.runtimeUserId).sendMessage(message),
                  publish: async (bot, conversationId, message) => {
                    await publishCreatedMessage(env, bot.runtimeUserId, conversationId, message);
                  },
                }),
              )(dispatchInput),
              { conversationId: dispatchInput.conversationId, ...(dispatchInput.messageId ? { messageId: dispatchInput.messageId } : {}) },
            );
          } finally {
            await botDb.$disconnect().catch(() => undefined);
          }
        })());
      } else {
        await isolateBotUpdateFailure(
          () => createBotMessageDispatcher(prisma, isBotRuntimeEnabled(env.BOT_RUNTIME_ENABLED))(dispatchInput),
          { conversationId: dispatchInput.conversationId, ...(dispatchInput.messageId ? { messageId: dispatchInput.messageId } : {}) },
        );
      }
    }
    if (realtimePayload && realtimeRecipients.length) {
      ctx?.waitUntil(publishRealtime(env, realtimeRecipients, realtimePayload));
    }
    return json({ success: true, data, error: null });
  } finally { if (!deferredDisconnect) await prisma.$disconnect(); }
}

async function handleBots(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
  if (!isBotRuntimeEnabled(env.BOT_RUNTIME_ENABLED)) throw new ApiError(404, "NOT_FOUND", "Route not found.");
  if (!env.DATABASE_URL || !env.SALLAM_ACCESS_TOKEN_SECRET || env.SALLAM_ACCESS_TOKEN_SECRET.length < 32) {
    throw new ApiError(503, "SERVICE_NOT_CONFIGURED", "Bot management is not configured.");
  }
  const path = new URL(request.url).pathname;
  const isRead = request.method === "GET" && path === "/api/v1/bots";
  const isDiscover = request.method === "GET" && path === "/api/v1/bots/discover";
  const isKnowledgeUpload = /^\/api\/v1\/bots\/[0-9a-f-]{36}\/knowledge$/i.test(path) && request.method === "POST";
  const isKnowledgeBackfill = /^\/api\/v1\/bots\/[0-9a-f-]{36}\/knowledge\/backfill$/i.test(path) && request.method === "POST";
  const body = (request.method === "POST" || request.method === "PATCH" || request.method === "PUT") && !isKnowledgeUpload ? await readJsonBody(request) : null;
  const prisma = createDatabase(env);
  let deferred = false;
  try {
    const auth = new AuthService(prisma, env.SALLAM_ACCESS_TOKEN_SECRET);
    const session = await auth.authenticate(request.headers.get("authorization"));
    const service = new BotService(prisma, session.userId);
    let data: unknown;
    let status = 200;
    if (isDiscover) data = await service.discover(new URL(request.url).searchParams.get("q") ?? "");
    else if (isRead) data = await service.list();
    else if (path === "/api/v1/bots" && request.method === "POST") { data = await service.create(body); status = 201; }
    else {
      const match = path.match(/^\/api\/v1\/bots\/([0-9a-f-]{36})(?:\/(tokens\/(?:regenerate|revoke)|webhook|chat|inline-query|commands|public-commands|updates\/(?:test|incoming|status)|analytics|knowledge(?:\\/(?:backfill|[0-9a-f-]{36}))?))?$/i);
      if (!match) throw new ApiError(404, "NOT_FOUND", "Route not found.");
      const botId = match[1]!;
      const action = match[2] || "";
      if ((action === "inline-query" || action === "knowledge" || action === "knowledge/backfill") && request.method === "POST") {
        await enforceBotApiRateLimit(env.BOT_API_RATE_LIMITER, action.startsWith("knowledge") ? `bot-knowledge:${session.userId}` : `user:${session.userId}`, "requests");
      }
      if (action === "commands" && request.method === "GET") data = await service.listCommands(botId);
      else if (action === "public-commands" && request.method === "GET") data = await service.listPublicCommands(botId);
      else if (action === "updates/status" && request.method === "GET") data = await service.getUpdateQueueStatus(botId);
      else if (action === "analytics" && request.method === "GET") {
        await enforceBotApiRateLimit(env.BOT_API_RATE_LIMITER, `user:${session.userId}`, "requests");
        const requestedDays = new URL(request.url).searchParams.get("days") ?? "7";
        if (requestedDays !== "7" && requestedDays !== "30") {
          throw new ApiError(422, "VALIDATION_FAILED", "days must be 7 or 30.");
        }
        data = await service.getAnalytics(botId, Number(requestedDays) as 7 | 30);
      }
      else if (action === "commands" && request.method === "PUT") data = await service.updateCommands(botId, body);
      else if (action === "inline-query" && request.method === "POST") {
        const receipt = await createBotInlineQuery(prisma, botId, session.userId, body);
        const { _webhookOwnerUserId, ...publicReceipt } = receipt;
        data = publicReceipt;
        status = 202;
        if (ctx && _webhookOwnerUserId) {
          deferred = true;
          ctx.waitUntil(new BotService(prisma, _webhookOwnerUserId).deliverWebhook(botId)
            .catch((error) => console.error("[SALLAM_BOT] inline webhook task failed", String(error)))
            .finally(() => prisma.$disconnect()));
        }
      }
      else if (action === "knowledge" && request.method === "GET") {
        if (!env.SALLAM_MEDIA) throw new ApiError(503, "SERVICE_NOT_CONFIGURED", "Knowledge storage is not configured.");
        data = await new BotKnowledgeService(prisma, env.SALLAM_MEDIA, session.userId).list(botId);
      } else if (action === "knowledge" && request.method === "POST") {
        if (!env.SALLAM_MEDIA) throw new ApiError(503, "SERVICE_NOT_CONFIGURED", "Knowledge storage is not configured.");
        let form: FormData;
        try { form = await request.formData(); } catch { throw new ApiError(422, "VALIDATION_FAILED", "A multipart form with a file is required."); }
        const file = form.get("file");
        if (!(file instanceof File)) throw new ApiError(422, "VALIDATION_FAILED", "A file field is required.");
        data = await new BotKnowledgeService(prisma, env.SALLAM_MEDIA, session.userId, env.AI).upload(botId, file);
        status = 201;
      } else if (action === "knowledge/backfill" && request.method === "POST") {
        if (!env.SALLAM_MEDIA || !env.AI) throw new ApiError(503, "SERVICE_NOT_CONFIGURED", "Knowledge indexing is not configured.");
        const input = body as Record<string, unknown> | null;
        const limit = input?.limit === undefined ? 50 : input.limit;
        if (!Number.isInteger(limit) || (limit as number) < 1 || (limit as number) > 200) throw new ApiError(422, "VALIDATION_FAILED", "limit must be an integer between 1 and 200.");
        data = await new BotKnowledgeService(prisma, env.SALLAM_MEDIA, session.userId, env.AI).backfill(botId, limit as number);
      } else if (action?.startsWith("knowledge/") && request.method === "DELETE") {
        if (!env.SALLAM_MEDIA) throw new ApiError(503, "SERVICE_NOT_CONFIGURED", "Knowledge storage is not configured.");
        data = await new BotKnowledgeService(prisma, env.SALLAM_MEDIA, session.userId).delete(botId, action.slice("knowledge/".length));
      } else if (!action && request.method === "PATCH") data = await service.update(botId, body);
      else if (!action && request.method === "DELETE") data = await service.delete(botId);
      else if (action === "tokens/regenerate" && request.method === "POST") data = await service.regenerateToken(botId);
      else if (action === "tokens/revoke" && request.method === "POST") data = await service.revokeToken(botId);
      else if (action === "webhook" && request.method === "POST") data = await service.setWebhook(botId, body);
      else if (action === "webhook" && request.method === "DELETE") data = await service.deleteWebhook(botId);
      else if (action === "chat" && request.method === "POST") data = await service.openChat(botId, session.userId);
      else if ((action === "updates/test" || action === "updates/incoming") && request.method === "POST") {
        const result = await service.createUpdate(botId, body, action === "updates/test" ? "test" : "message");
        const { webhook, ...publicUpdate } = result;
        data = publicUpdate;
        if (ctx && webhook) {
          deferred = true;
          ctx.waitUntil(service.deliverWebhook(botId)
            .catch((error) => console.error("[SALLAM_BOT] webhook task failed", String(error)))
            .finally(() => prisma.$disconnect()));
        }
      } else throw new ApiError(405, "METHOD_NOT_ALLOWED", "Method not allowed.");
    }
    return json({ success: true, data, error: null }, status);
  } finally { if (!deferred) await prisma.$disconnect(); }
}


async function handleBotRuntime(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
  if (!isBotRuntimeEnabled(env.BOT_RUNTIME_ENABLED)) throw new ApiError(404, "NOT_FOUND", "Route not found.");
  if (!env.DATABASE_URL) throw new ApiError(503, "SERVICE_NOT_CONFIGURED", "Bot runtime is not configured.");
  const url = new URL(request.url);
  const getMethods = ["/api/v1/bot-api/getMe", "/api/v1/bot-api/getUpdates", "/api/v1/bot-api/getWebhookInfo", "/api/v1/bot-api/getChat", "/api/v1/bot-api/getChatMember", "/api/v1/bot-api/getChatAdministrators", "/api/v1/bot-api/getChatMemberCount", "/api/v1/bot-api/getChatHistory", "/api/v1/bot-api/getFile", "/api/v1/bot-api/downloadFile", "/api/v1/bot-api/getMyCommands"];
  const postMethods = ["/api/v1/bot-api/sendPoll", "/api/v1/bot-api/stopPoll", "/api/v1/bot-api/leaveChat", "/api/v1/bot-api/exportChatInviteLink", "/api/v1/bot-api/forwardMessage", "/api/v1/bot-api/copyMessage", "/api/v1/bot-api/answerInlineQuery", "/api/v1/bot-api/setWebhook", "/api/v1/bot-api/deleteWebhook", "/api/v1/bot-api/sendMessage", "/api/v1/bot-api/sendChatAction", "/api/v1/bot-api/sendPhoto", "/api/v1/bot-api/sendVideo", "/api/v1/bot-api/sendDocument", "/api/v1/bot-api/sendAudio", "/api/v1/bot-api/sendVoice", "/api/v1/bot-api/pinChatMessage", "/api/v1/bot-api/unpinChatMessage", "/api/v1/bot-api/addChatMember", "/api/v1/bot-api/kickChatMember", "/api/v1/bot-api/promoteChatMember", "/api/v1/bot-api/demoteChatMember", "/api/v1/bot-api/setChatTitle", "/api/v1/bot-api/setChatDescription", "/api/v1/bot-api/editMessageText", "/api/v1/bot-api/editMessageCaption", "/api/v1/bot-api/editMessageReplyMarkup", "/api/v1/bot-api/deleteMessage", "/api/v1/bot-api/answerCallbackQuery", "/api/v1/bot-api/setMyCommands", "/api/v1/bot-api/deleteMyCommands"];
  if ((getMethods.includes(url.pathname) && request.method !== "GET") ||
      (postMethods.includes(url.pathname) && request.method !== "POST")) {
    throw new ApiError(405, "METHOD_NOT_ALLOWED", "Method not allowed.");
  }
  const prisma = createDatabase(env);
  try {
    const runtime = await BotRuntimeService.authenticate(prisma, request.headers.get("authorization"));
    const rateLimitKey = `bot:${runtime.botId}`;
    await enforceBotApiRateLimit(env.BOT_API_RATE_LIMITER, rateLimitKey, "requests");
    if (url.pathname === "/api/v1/bot-api/getUpdates") {
      await enforceBotApiRateLimit(env.BOT_API_POLL_RATE_LIMITER, rateLimitKey, "polling");
    }
    if (request.method === "POST") {
      await enforceBotApiRateLimit(env.BOT_API_WRITE_RATE_LIMITER, rateLimitKey, "writes");
    }
    if ([
      "/api/v1/bot-api/sendPhoto",
      "/api/v1/bot-api/sendVideo",
      "/api/v1/bot-api/sendDocument",
      "/api/v1/bot-api/sendAudio",
      "/api/v1/bot-api/sendVoice",
    ].includes(url.pathname)) {
      await enforceBotApiRateLimit(env.BOT_API_MEDIA_RATE_LIMITER, rateLimitKey, "media");
    }
    if (url.pathname === "/api/v1/bot-api/sendChatAction") {
      const actionInput = normalizeBotChatAction(await readJsonBody(request));
      if (!runtime.botRuntimeUserId) throw new ApiError(409, "CONFLICT", "Bot sender identity is unavailable.");
      const sender = await prisma.user.findFirst({
        where: { id: runtime.botRuntimeUserId, isBot: true, isActive: true },
        select: { id: true },
      });
      if (!sender) throw new ApiError(409, "CONFLICT", "Bot sender identity is unavailable.");
      const chatService = new ChatService(prisma, sender.id);
      await chatService.setTyping(actionInput.chat_id, true);
      return json({ success: true, data: { ok: true }, error: null });
    }
    if (url.pathname === "/api/v1/bot-api/answerInlineQuery") {
      const input = await readJsonBody(request);
      if (typeof input !== "object" || input === null || Array.isArray(input)) throw new ApiError(422, "VALIDATION_FAILED", "Inline query answer details are invalid.");
      const answerInput = input as Record<string, unknown>;
      const result = await runtime.answerInlineQuery(answerInput.inline_query_id, answerInput);
      if (ctx && result.notify && result.requesterUserId) ctx.waitUntil(publishRealtime(env, [result.requesterUserId], {
        event: "bot_inline_results", botId: runtime.botId, inlineQueryId: result.inlineQueryId,
        results: result.results, cacheTime: result.cacheTime, isPersonal: result.isPersonal, nextOffset: result.nextOffset,
      }));
      return json({ success: true, data: { ok: result.ok }, error: null });
    }
    if (url.pathname === "/api/v1/bot-api/answerCallbackQuery") {
      const input = await readJsonBody(request);
      if (typeof input !== "object" || input === null || Array.isArray(input)) {
        throw new ApiError(422, "VALIDATION_FAILED", "Callback answer details are invalid.");
      }
      const callbackInput = input as Record<string, unknown>;
      const result = await runtime.answerCallbackQuery(callbackInput.callback_query_id, callbackInput);
      if (ctx && result.notify && result.requesterUserId) {
        ctx.waitUntil(publishRealtime(env, [result.requesterUserId], {
          event: "bot_callback_answered",
          messageId: result.messageId,
          text: result.text,
          showAlert: result.showAlert,
        }));
      }
      return json({ success: true, data: { ok: result.ok }, error: null });
    }
    if (url.pathname === "/api/v1/bot-api/setChatTitle" || url.pathname === "/api/v1/bot-api/setChatDescription") {
      const input = await readJsonBody(request);
      if (typeof input !== "object" || input === null || Array.isArray(input)) {
        throw new ApiError(422, "VALIDATION_FAILED", "Chat details are invalid.");
      }
      if (!runtime.botRuntimeUserId) throw new ApiError(409, "CONFLICT", "Bot sender identity is unavailable.");
      const botInput = input as Record<string, unknown>;
      const chatId = typeof botInput.chat_id === "string" ? botInput.chat_id : "";
      if (!/^[0-9a-f-]{36}$/i.test(chatId)) throw new ApiError(422, "VALIDATION_FAILED", "A valid chat_id is required.");
      const isTitle = url.pathname.endsWith("/setChatTitle");
      const value = isTitle
        ? { title: botInput.title }
        : { description: botInput.description === undefined ? null : botInput.description };
      const chatService = new ChatService(prisma, runtime.botRuntimeUserId);
      const result = await chatService.updateGroup(chatId, value);
      if (ctx) ctx.waitUntil(publishRealtime(env, result.memberIds, {
        event: "conversation_updated",
        conversationId: result.id,
      }));
      return json({ success: true, data: { ok: true, chat: {
        id: result.id,
        title: result.title,
        description: result.description,
        visibility: result.visibility,
      } }, error: null });
    }
    if (url.pathname === "/api/v1/bot-api/promoteChatMember" || url.pathname === "/api/v1/bot-api/demoteChatMember") {
      const input = await readJsonBody(request);
      if (typeof input !== "object" || input === null || Array.isArray(input)) {
        throw new ApiError(422, "VALIDATION_FAILED", "Chat member details are invalid.");
      }
      if (!runtime.botRuntimeUserId) throw new ApiError(409, "CONFLICT", "Bot sender identity is unavailable.");
      const botInput = input as Record<string, unknown>;
      const chatId = typeof botInput.chat_id === "string" ? botInput.chat_id : "";
      const userId = typeof botInput.user_id === "string" ? botInput.user_id : "";
      if (!/^[0-9a-f-]{36}$/i.test(chatId) || !/^[0-9a-f-]{36}$/i.test(userId)) {
        throw new ApiError(422, "VALIDATION_FAILED", "Valid chat_id and user_id are required.");
      }
      const chatService = new ChatService(prisma, runtime.botRuntimeUserId);
      const role = url.pathname.endsWith("/promoteChatMember") ? "ADMIN" : "MEMBER";
      const result = await chatService.changeGroupMemberRole(chatId, userId, role);
      if (userId === runtime.botRuntimeUserId && result.targetIsBot && result.previousRole !== result.role) {
        const update = await enqueueBotChatMemberUpdate(prisma, {
          botId: runtime.botId, conversationId: result.conversationId, actorUserId: runtime.botRuntimeUserId,
          oldStatus: result.previousRole === "ADMIN" ? "administrator" : "member",
          newStatus: result.role === "ADMIN" ? "administrator" : "member",
        }).catch((error) => {
          console.error("[SALLAM_BOT] my_chat_member enqueue failed", String(error));
          return null;
        });
        if (update?.webhook) scheduleBotWebhookDelivery(env, ctx, runtime.botId);
      }
      if (ctx) ctx.waitUntil(publishRealtime(env, result.memberIds, {
        event: "conversation_updated",
        conversationId: result.conversationId,
      }));
      return json({ success: true, data: { ok: true, role: result.role }, error: null });
    }
    if (url.pathname === "/api/v1/bot-api/addChatMember" || url.pathname === "/api/v1/bot-api/kickChatMember") {
      const input = await readJsonBody(request);
      if (typeof input !== "object" || input === null || Array.isArray(input)) {
        throw new ApiError(422, "VALIDATION_FAILED", "Chat member details are invalid.");
      }
      if (!runtime.botRuntimeUserId) throw new ApiError(409, "CONFLICT", "Bot sender identity is unavailable.");
      const botInput = input as Record<string, unknown>;
      const chatId = typeof botInput.chat_id === "string" ? botInput.chat_id : "";
      const userId = typeof botInput.user_id === "string" ? botInput.user_id : "";
      if (!/^[0-9a-f-]{36}$/i.test(chatId) || !/^[0-9a-f-]{36}$/i.test(userId)) {
        throw new ApiError(422, "VALIDATION_FAILED", "Valid chat_id and user_id are required.");
      }
      const chatService = new ChatService(prisma, runtime.botRuntimeUserId);
      const isAdd = url.pathname.endsWith("/addChatMember");
      if (isAdd) {
        const result = await chatService.addGroupMember(chatId, userId);
        if (ctx) ctx.waitUntil(publishRealtime(env, result.memberIds, {
          event: "conversation_updated",
          conversationId: result.conversationId,
        }));
      } else {
        const result = await chatService.removeGroupMember(chatId, userId);
        if (result.targetIsBot) {
          const targetBot = await prisma.bot.findFirst({ where: { runtimeUserId: userId }, select: { id: true } });
          if (targetBot) {
            const update = await enqueueBotChatMemberUpdate(prisma, {
              botId: targetBot.id, conversationId: result.conversationId, actorUserId: runtime.botRuntimeUserId,
              oldStatus: result.previousRole === "ADMIN" ? "administrator" : "member", newStatus: "left",
            }).catch((error) => {
              console.error("[SALLAM_BOT] my_chat_member enqueue failed", String(error));
              return null;
            });
            if (update?.webhook) scheduleBotWebhookDelivery(env, ctx, targetBot.id);
          }
        }
        if (ctx) ctx.waitUntil(publishRealtime(env, result.memberIds, {
          event: "conversation_updated",
          conversationId: result.conversationId,
          removedUserId: result.removedUserId,
        }));
      }
      return json({ success: true, data: { ok: true }, error: null });
    }
    if (url.pathname === "/api/v1/bot-api/pinChatMessage" || url.pathname === "/api/v1/bot-api/unpinChatMessage") {
      const input = await readJsonBody(request);
      if (typeof input !== "object" || input === null || Array.isArray(input)) {
        throw new ApiError(422, "VALIDATION_FAILED", "Chat details are invalid.");
      }
      if (!runtime.botRuntimeUserId) throw new ApiError(409, "CONFLICT", "Bot sender identity is unavailable.");
      const botInput = input as Record<string, unknown>;
      const chatId = typeof botInput.chat_id === "string" ? botInput.chat_id : "";
      await runtime.assertCanManageChat(chatId);
      if (!/^[0-9a-f-]{36}$/i.test(chatId)) {
        throw new ApiError(422, "VALIDATION_FAILED", "A valid chat_id is required.");
      }
      const chatService = new ChatService(prisma, runtime.botRuntimeUserId);
      const isPin = url.pathname.endsWith("/pinChatMessage");
      const result = isPin
        ? await chatService.pinMessage(chatId, botInput.message_id)
        : await chatService.unpinMessage(chatId);
      const { memberIds, ...pinData } = result;
      if (ctx) ctx.waitUntil(publishRealtime(env, memberIds, {
        event: "conversation_updated",
        ...pinData,
      }));
      return json({ success: true, data: pinData, error: null });
    }
    if (url.pathname === "/api/v1/bot-api/editMessageText" ||
        url.pathname === "/api/v1/bot-api/editMessageCaption" ||
        url.pathname === "/api/v1/bot-api/editMessageReplyMarkup" ||
        url.pathname === "/api/v1/bot-api/deleteMessage") {
      const input = await readJsonBody(request);
      if (typeof input !== "object" || input === null || Array.isArray(input)) {
        throw new ApiError(422, "VALIDATION_FAILED", "Message details are invalid.");
      }
      if (!runtime.botRuntimeUserId) throw new ApiError(409, "CONFLICT", "Bot sender identity is unavailable.");
      const botInput = input as Record<string, unknown>;
      const messageId = typeof botInput.message_id === "string" ? botInput.message_id : "";
      const service = new MessageMutationService(prisma, runtime.botRuntimeUserId);
      const isTextEdit = url.pathname.endsWith("/editMessageText");
      const isCaptionEdit = url.pathname.endsWith("/editMessageCaption");
      const isMarkupEdit = url.pathname.endsWith("/editMessageReplyMarkup");
      const message = isMarkupEdit
        ? await runtime.editMessageReplyMarkup(messageId, botInput.reply_markup)
        : isTextEdit
          ? await service.editMessage(messageId, { text: botInput.text })
          : isCaptionEdit
            ? await service.editMessageCaption(messageId, { caption: botInput.caption })
            : await service.deleteMessage(messageId);
      if (!message) throw new ApiError(404, "NOT_FOUND", "Message not found.");
      const memberIds = (await prisma.conversationMember.findMany({
        where: { conversationId: message.conversationId, leftAt: null },
        select: { userId: true },
      })).map((member) => member.userId);
      if (ctx) ctx.waitUntil(publishRealtime(env, memberIds, {
        event: "message_updated",
        conversationId: message.conversationId,
        message,
      }));
      return json({ success: true, data: message, error: null });
    }
    const botMediaKind = resolveBotMediaKind(url.pathname);
    if (botMediaKind) {
      if (!runtime.botRuntimeUserId) throw new ApiError(409, "CONFLICT", "Bot sender identity is unavailable.");
      if (!env.SALLAM_MEDIA) throw new ApiError(503, "SERVICE_NOT_CONFIGURED", "Private media storage is not configured.");
      const sender = await prisma.user.findFirst({
        where: { id: runtime.botRuntimeUserId, isBot: true, isActive: true },
        select: { id: true, username: true, displayName: true, sallamGoNumber: true, avatarKey: true },
      });
      if (!sender) throw new ApiError(409, "CONFLICT", "Bot sender identity is unavailable.");

      const conversationId = url.searchParams.get("chat_id") ?? "";
      const clientMessageId = requireBotClientMessageId(url.searchParams.get("client_message_id"));
      const caption = url.searchParams.get("caption") ?? "";
      const replyToId = url.searchParams.get("reply_to_message_id") ?? "";
      if (!/^[0-9a-f-]{36}$/i.test(conversationId) || caption.length > 4000) {
        throw new ApiError(422, "VALIDATION_FAILED", "Valid chat_id and caption (up to 4000 characters) are required.");
      }
      const expectedKind = botMediaKind;
      const contentType = (request.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
      validateBotMediaContentType(expectedKind, contentType);
      const media = new MediaService(prisma, env.SALLAM_MEDIA, sender.id);
      const uploaded = await media.upload(request);
      let prepared: Awaited<ReturnType<MediaService["prepareMessageAttachment"]>> | undefined;
      try {
        prepared = await media.prepareMessageAttachment(uploaded.uploadId);
        const service = new ChatService(prisma, sender.id);
        const message = await service.sendMessage({
          conversationId,
          clientMessageId,
          text: caption,
          kind: expectedKind,
          ...(replyToId ? { replyToId } : {}),
        }, { sender }, prepared);
        const duplicate = (message as { duplicate?: boolean }).duplicate === true;
        await media.finalizeMessageAttachment(prepared).catch((error) => {
          console.warn("[SALLAM_MEDIA] Bot upload cleanup deferred:", String(error));
        });
        if (!duplicate) {
          ctx?.waitUntil(publishCreatedMessage(env, sender.id, conversationId, message)
            .catch((error) => console.warn("[SALLAM_RT] bot media relay failed", String(error))));
        }
        return json({ success: true, data: message, error: null }, duplicate ? 200 : 201);
      } catch (error) {
        if (prepared) await media.rollbackMessageAttachment(prepared).catch((cleanupError) => {
          console.error("[SALLAM_MEDIA] Bot attachment rollback failed:", cleanupError);
        });
        else await media.discardUpload(uploaded.uploadId).catch(() => undefined);
        throw error;
      }
    }
    if (url.pathname === "/api/v1/bot-api/leaveChat") {
      const input = await readJsonBody(request);
      if (typeof input !== "object" || input === null || Array.isArray(input)) {
        throw new ApiError(422, "VALIDATION_FAILED", "Chat details are invalid.");
      }
      const rawChatId = (input as Record<string, unknown>).chat_id;
      const chatId = typeof rawChatId === "string" ? rawChatId.trim() : rawChatId;
      const previousMembership = await runtime.leaveChat(chatId);
      if (typeof chatId === "string") {
        const update = await enqueueBotChatMemberUpdate(prisma, {
          botId: runtime.botId, conversationId: chatId, actorUserId: runtime.botRuntimeUserId,
          oldStatus: previousMembership.role === "ADMIN" ? "administrator" : "member", newStatus: "left",
        }).catch((error) => {
          console.error("[SALLAM_BOT] my_chat_member enqueue failed", String(error));
          return null;
        });
        if (update?.webhook) scheduleBotWebhookDelivery(env, ctx, runtime.botId);
      }
      if (typeof chatId === "string" && ctx) {
        const memberIds = (await prisma.conversationMember.findMany({
          where: { conversationId: chatId, leftAt: null },
          select: { userId: true },
        })).map((member) => member.userId);
        ctx.waitUntil(publishRealtime(env, memberIds, { event: "conversation_updated", conversationId: chatId }));
      }
      return json({ success: true, data: { ok: true }, error: null });
    }
    if (url.pathname === "/api/v1/bot-api/exportChatInviteLink") {
      const input = await readJsonBody(request);
      if (typeof input !== "object" || input === null || Array.isArray(input)) {
        throw new ApiError(422, "VALIDATION_FAILED", "Chat details are invalid.");
      }
      const inviteLink = await runtime.exportChatInviteLink((input as Record<string, unknown>).chat_id);
      return json({ success: true, data: { invite_link: inviteLink }, error: null });
    }
    if (url.pathname === "/api/v1/bot-api/forwardMessage" || url.pathname === "/api/v1/bot-api/copyMessage") {
      const input = await readJsonBody(request);
      if (typeof input !== "object" || input === null || Array.isArray(input)) {
        throw new ApiError(422, "VALIDATION_FAILED", "Message transfer details are invalid.");
      }
      const botInput = input as Record<string, unknown>;
      const fromChatId = typeof botInput.from_chat_id === "string" ? botInput.from_chat_id.trim() : botInput.from_chat_id;
      const chatId = typeof botInput.chat_id === "string" ? botInput.chat_id.trim() : botInput.chat_id;
      const messageId = botInput.message_id;
      const source = await runtime.getMessageForTransfer(fromChatId, chatId, messageId);
      if (!runtime.botRuntimeUserId) throw new ApiError(409, "CONFLICT", "Bot sender identity is unavailable.");
      const sender = await prisma.user.findFirst({
        where: { id: runtime.botRuntimeUserId, isBot: true, isActive: true },
        select: { id: true, username: true, displayName: true, sallamGoNumber: true, avatarKey: true },
      });
      if (!sender) throw new ApiError(409, "CONFLICT", "Bot sender identity is unavailable.");
      if (source.attachments.length > 0) {
        await enforceBotApiRateLimit(env.BOT_API_MEDIA_RATE_LIMITER, `bot:${runtime.botId}`, "media");
      }
      const clientMessageId = botInput.client_message_id === undefined
        ? crypto.randomUUID()
        : requireBotClientMessageId(botInput.client_message_id);
      const preparedMedia = source.attachments.map((attachment) => ({
        storageKey: attachment.storageKey,
        fileName: attachment.fileName,
        mimeType: attachment.mimeType,
        sizeBytes: Number(attachment.sizeBytes),
        ...(attachment.width !== null ? { width: attachment.width } : {}),
        ...(attachment.height !== null ? { height: attachment.height } : {}),
        ...(attachment.durationMs !== null ? { durationMs: attachment.durationMs } : {}),
      }));
      const forwarded = url.pathname.endsWith("/forwardMessage");
      const service = new ChatService(prisma, sender.id);
      const message = await service.sendMessage({
        conversationId: typeof chatId === "string" ? chatId : "",
        clientMessageId,
        text: source.text ?? "",
        kind: source.kind,
        isForwarded: forwarded,
      }, { sender }, preparedMedia.length ? preparedMedia : undefined);
      const duplicate = (message as { duplicate?: boolean }).duplicate === true;
      if (!duplicate) {
        ctx?.waitUntil(publishCreatedMessage(env, sender.id, typeof chatId === "string" ? chatId : "", message)
          .catch((error) => console.warn("[SALLAM_RT] bot message transfer relay failed", String(error))));
      }
      return json({ success: true, data: message, error: null }, duplicate ? 200 : 201);
    }
    if (url.pathname === "/api/v1/bot-api/sendPoll") {
      const input = await readJsonBody(request);
      if (typeof input !== "object" || input === null || Array.isArray(input)) {
        throw new ApiError(422, "VALIDATION_FAILED", "Poll details are invalid.");
      }
      if (!runtime.botRuntimeUserId) throw new ApiError(409, "CONFLICT", "Bot sender identity is unavailable.");
      const pollInput = input as Record<string, unknown>;
      const chatId = typeof pollInput.chat_id === "string" ? pollInput.chat_id.trim() : "";
      if (!/^[0-9a-f-]{36}$/i.test(chatId)) throw new ApiError(422, "VALIDATION_FAILED", "A valid chat_id is required.");
      const question = typeof pollInput.question === "string" ? pollInput.question.trim() : "";
      if (!question || question.length > 300) throw new ApiError(422, "VALIDATION_FAILED", "question must contain 1–300 characters.");
      if (!Array.isArray(pollInput.options) || pollInput.options.length < 2 || pollInput.options.length > 10 ||
          pollInput.options.some((option) => typeof option !== "string" || !option.trim() || option.length > 100) ||
          new Set((pollInput.options as string[]).map((option) => option.trim().toLocaleLowerCase())).size !== pollInput.options.length) {
        throw new ApiError(422, "VALIDATION_FAILED", "options must contain 2–10 unique strings of 1–100 characters.");
      }
      if (pollInput.is_anonymous !== undefined && typeof pollInput.is_anonymous !== "boolean") {
        throw new ApiError(422, "VALIDATION_FAILED", "is_anonymous must be a boolean.");
      }
      if (pollInput.allows_multiple_answers !== undefined && typeof pollInput.allows_multiple_answers !== "boolean") {
        throw new ApiError(422, "VALIDATION_FAILED", "allows_multiple_answers must be a boolean.");
      }
      const conversation = await prisma.conversation.findFirst({
        where: { id: chatId, encryptionMode: "PLAINTEXT", members: { some: { userId: runtime.botRuntimeUserId, leftAt: null } } },
        select: { id: true },
      });
      if (!conversation) throw new ApiError(404, "NOT_FOUND", "Chat not found or unavailable for polls.");
      const sender = await prisma.user.findFirst({
        where: { id: runtime.botRuntimeUserId, isBot: true, isActive: true },
        select: { id: true, username: true, displayName: true, sallamGoNumber: true, avatarKey: true },
      });
      if (!sender) throw new ApiError(409, "CONFLICT", "Bot sender identity is unavailable.");
      const clientMessageId = pollInput.client_message_id === undefined
        ? crypto.randomUUID()
        : requireBotClientMessageId(pollInput.client_message_id);
      const service = new ChatService(prisma, sender.id);
      const message = await service.sendMessage({
        conversationId: chatId, clientMessageId,
        text: question + "\n\n" + (pollInput.options as string[]).map((option, index) => `${index + 1}. ${option.trim()}`).join("\n"), kind: "TEXT",
      }, { sender });
      const poll = await createBotPoll(prisma, {
        botId: runtime.botId, runtimeUserId: sender.id, conversationId: chatId,
        messageId: message.id, question, options: pollInput.options,
        isAnonymous: pollInput.is_anonymous, allowsMultipleAnswers: pollInput.allows_multiple_answers,
      });
      if (!(message as { duplicate?: boolean }).duplicate) {
        ctx?.waitUntil(publishCreatedMessage(env, sender.id, chatId, { ...message, poll })
          .catch((error) => console.warn("[SALLAM_RT] bot poll relay failed", String(error))));
      }
      if (ctx && runtime.botId) scheduleBotWebhookDelivery(env, ctx, runtime.botId);
      return json({ success: true, data: { ...message, poll }, error: null }, 201);
    }
    if (url.pathname === "/api/v1/bot-api/stopPoll") {
      const input = await readJsonBody(request);
      if (typeof input !== "object" || input === null || Array.isArray(input)) {
        throw new ApiError(422, "VALIDATION_FAILED", "Poll details are invalid.");
      }
      const result = await stopBotPoll(prisma, runtime.botId, (input as Record<string, unknown>).message_id);
      const stoppedPoll = await prisma.botPoll.findUnique({ where: { id: result.id }, select: { conversationId: true } });
      if (stoppedPoll && ctx) {
        const recipients = (await prisma.conversationMember.findMany({
          where: { conversationId: stoppedPoll.conversationId, leftAt: null }, select: { userId: true },
        })).map((member) => member.userId);
        ctx.waitUntil(publishRealtime(env, recipients, {
          event: "poll_updated", conversationId: stoppedPoll.conversationId, pollId: result.id, poll: result,
        }));
        scheduleBotWebhookDelivery(env, ctx, runtime.botId);
      }
      return json({ success: true, data: result, error: null });
    }
    if (url.pathname === "/api/v1/bot-api/sendMessage") {
      const input = await readJsonBody(request);
      if (typeof input !== "object" || input === null || Array.isArray(input)) {
        throw new ApiError(422, "VALIDATION_FAILED", "Message details are invalid.");
      }
      if (!runtime.botRuntimeUserId) throw new ApiError(409, "CONFLICT", "Bot sender identity is unavailable.");
      const sender = await prisma.user.findFirst({
        where: { id: runtime.botRuntimeUserId, isBot: true, isActive: true },
        select: { id: true, username: true, displayName: true, sallamGoNumber: true, avatarKey: true },
      });
      if (!sender) throw new ApiError(409, "CONFLICT", "Bot sender identity is unavailable.");
      const botInput = input as Record<string, unknown>;
      const conversationId = typeof botInput.chat_id === "string" ? botInput.chat_id : "";
      const text = typeof botInput.text === "string" ? botInput.text : "";
      if (!conversationId || !text.trim() || text.length > 4000) {
        throw new ApiError(422, "VALIDATION_FAILED", "chat_id and text (1–4000 characters) are required.");
      }
      const clientMessageId = requireBotClientMessageId(botInput.client_message_id);
      const replyMarkup = botInput.reply_markup === undefined ? null : normalizeBotReplyMarkup(botInput.reply_markup);
      const service = new ChatService(prisma, sender.id);
      const message = await service.sendMessage({
        conversationId, clientMessageId, text, kind: "TEXT",
        ...(typeof botInput.reply_to_message_id === "string" ? { replyToId: botInput.reply_to_message_id } : {}),
      }, { sender });
      const duplicate = (message as { duplicate?: boolean }).duplicate === true;
      const existingMarkup = (message as { reply_markup?: unknown }).reply_markup;
      if (replyMarkup && !existingMarkup) {
        await prisma.botMessageMarkup.upsert({
          where: { messageId: message.id },
          create: { messageId: message.id, conversationId, botId: runtime.botId, replyMarkup },
          update: {},
        });
      }
      const messageWithMarkup = { ...(message as Record<string, unknown>), reply_markup: existingMarkup ?? replyMarkup ?? null };
      if (!duplicate) {
        ctx?.waitUntil(publishCreatedMessage(
          env, sender.id, conversationId, messageWithMarkup,
        ).catch((error) => console.warn("[SALLAM_RT] bot message relay failed", String(error))));
      }
      return json({ success: true, data: messageWithMarkup, error: null }, duplicate ? 200 : 201);
    }
    if (url.pathname === "/api/v1/bot-api/getChatHistory") {
      if (!runtime.botRuntimeUserId) throw new ApiError(409, "CONFLICT", "Bot sender identity is unavailable.");
      const chatId = url.searchParams.get("chat_id") ?? "";
      if (!/^[0-9a-f-]{36}$/i.test(chatId)) throw new ApiError(422, "VALIDATION_FAILED", "A valid chat_id is required.");
      const cursor = url.searchParams.get("cursor");
      if (cursor !== null && cursor.length > 200) {
        throw new ApiError(422, "VALIDATION_FAILED", "cursor is invalid.");
      }
      const service = new ChatService(prisma, runtime.botRuntimeUserId);
      const history = await service.syncMessages(chatId, cursor ?? undefined);
      return json({ success: true, data: {
        messages: history.messages,
        has_more: history.hasMore,
        next_cursor: history.nextCursor,
        reaction_updates: history.reactionUpdates,
        receipt_updates: history.receiptUpdates,
        limit: 100,
      }, error: null });
    }
    if (url.pathname === "/api/v1/bot-api/getFile") {
      return json({ success: true, data: await runtime.getFile(url.searchParams.get("file_id")), error: null });
    }
    if (url.pathname === "/api/v1/bot-api/downloadFile") {
      const file = await runtime.getFile(url.searchParams.get("file_id"));
      if (!env.SALLAM_MEDIA) throw new ApiError(503, "SERVICE_NOT_CONFIGURED", "Private media storage is not configured.");
      if (!runtime.botRuntimeUserId) throw new ApiError(409, "CONFLICT", "Bot sender identity is unavailable.");
      const botSender = await prisma.user.findFirst({
        where: { id: runtime.botRuntimeUserId, isBot: true, isActive: true },
        select: { id: true },
      });
      if (!botSender) throw new ApiError(409, "CONFLICT", "Bot sender identity is unavailable.");
      return new MediaService(prisma, env.SALLAM_MEDIA, botSender.id).download(file.file_id);
    }
    if (url.pathname === "/api/v1/bot-api/getChatMemberCount") {
      return json({ success: true, data: { count: await runtime.getChatMemberCount(url.searchParams.get("chat_id")) }, error: null });
    }
    if (url.pathname === "/api/v1/bot-api/getChatAdministrators") {
      return json({ success: true, data: await runtime.getChatAdministrators(url.searchParams.get("chat_id")), error: null });
    }
    if (url.pathname === "/api/v1/bot-api/getChatMember") {
      return json({ success: true, data: await runtime.getChatMember(
        url.searchParams.get("chat_id"), url.searchParams.get("user_id"),
      ), error: null });
    }
    if (url.pathname === "/api/v1/bot-api/getChat") {
      return json({ success: true, data: await runtime.getChat(url.searchParams.get("chat_id")), error: null });
    }
    if (url.pathname === "/api/v1/bot-api/getMyCommands") {
      return json({ success: true, data: runtime.getMyCommands(), error: null });
    }
    if (url.pathname === "/api/v1/bot-api/setMyCommands") {
      const input = await readJsonBody(request);
      const commands = typeof input === "object" && input !== null && !Array.isArray(input)
        ? (input as Record<string, unknown>).commands
        : input;
      return json({ success: true, data: await runtime.setMyCommands(commands), error: null });
    }
    if (url.pathname === "/api/v1/bot-api/deleteMyCommands") {
      return json({ success: true, data: await runtime.deleteMyCommands(), error: null });
    }
    if (url.pathname === "/api/v1/bot-api/getMe") {
      return json({ success: true, data: runtime.getMe(), error: null });
    }
    if (url.pathname === "/api/v1/bot-api/getUpdates") {
      return json({ success: true, data: await runtime.getUpdates(url.searchParams.get("offset"), url.searchParams.get("limit"), url.searchParams.get("allowed_updates"), url.searchParams.get("timeout"), request.signal), error: null });
    }
    if (url.pathname === "/api/v1/bot-api/getWebhookInfo") {
      return json({ success: true, data: await runtime.getWebhookInfo(), error: null });
    }
    if (url.pathname === "/api/v1/bot-api/setWebhook") {
      return json({ success: true, data: await runtime.setWebhook(await readJsonBody(request)), error: null });
    }
    if (url.pathname === "/api/v1/bot-api/deleteWebhook") {
      const body = await readJsonBody(request);
      const drop = typeof body === "object" && body !== null && !Array.isArray(body) &&
        (body as Record<string, unknown>).drop_pending_updates === true;
      return json({ success: true, data: await runtime.deleteWebhook(drop), error: null });
    }
    throw new ApiError(404, "NOT_FOUND", "Bot API method not found.");
  } finally { await prisma.$disconnect(); }
}

async function handleRegistration(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST") {
    throw new ApiError(405, "METHOD_NOT_ALLOWED", "Method not allowed.");
  }
  if (!env.DATABASE_URL) {
    throw new ApiError(503, "SERVICE_NOT_CONFIGURED", "Registration service is not available.");
  }

  const body = await readJsonBody(request);
  const prisma = createDatabase(env);
  try {
    const service = registrationService(env, prisma);
    const url = new URL(request.url);
    if (url.pathname === "/api/v1/auth/register/start") {
      const result = await service.start(body);
      return json({
        success: true,
        data: result,
        error: null,
      }, 202);
    }

    if (url.pathname === "/api/v1/auth/register/verify") {
      if (typeof body !== "object" || body === null || Array.isArray(body)) {
        throw new ApiError(422, "VALIDATION_FAILED", "Verification details are invalid.");
      }
      const input = body as Record<string, unknown>;
      if (
        typeof input.registrationId !== "string" ||
        typeof input.challengeId !== "string" ||
        typeof input.code !== "string" ||
        input.channel !== "EMAIL"
      ) {
        throw new ApiError(422, "VALIDATION_FAILED", "Verification details are invalid.");
      }
      const result = await service.verify({
        registrationId: input.registrationId,
        challengeId: input.challengeId,
        code: input.code,
        channel: input.channel,
      });
      return json({ success: true, data: result, error: null });
    }
    throw new ApiError(404, "NOT_FOUND", "Route not found.");
  } finally { await prisma.$disconnect(); }
}


async function handleLinkedDevices(request: Request, env: Env): Promise<Response> {
  const accessTokenSecret = env.SALLAM_ACCESS_TOKEN_SECRET;
  if (!env.DATABASE_URL || !accessTokenSecret || accessTokenSecret.length < 32) {
    throw new ApiError(503, "SERVICE_NOT_CONFIGURED", "Device linking is not configured.");
  }
  const path = new URL(request.url).pathname;
  const isPublicPairing = path === "/api/v1/devices/link/request" || path === "/api/v1/devices/link/claim";
  if (isPublicPairing && request.method !== "POST") throw new ApiError(405, "METHOD_NOT_ALLOWED", "Method not allowed.");
  if (!isPublicPairing && !["GET", "DELETE", "POST"].includes(request.method)) {
    throw new ApiError(405, "METHOD_NOT_ALLOWED", "Method not allowed.");
  }
  const body = request.method === "POST" ? await readJsonBody(request) : null;
  const prisma = createDatabase(env);
  try {
    const service = new LinkedDeviceService(prisma, accessTokenSecret);
    if (path === "/api/v1/devices/link/request") {
      return json({ success: true, data: await service.createChallenge(body), error: null }, 201);
    }
    if (path === "/api/v1/devices/link/claim") {
      return json({ success: true, data: await service.claimApprovedDevice(body), error: null });
    }
    const auth = new AuthService(prisma, accessTokenSecret);
    const session = await auth.authenticate(request.headers.get("authorization"));
    if (path === "/api/v1/devices/link/approve" && request.method === "POST") {
      return json({ success: true, data: await service.approveChallenge(session.userId, body), error: null });
    }
    if (path === "/api/v1/devices/revoke-others" && request.method === "POST") {
      const result = await new AccountSecurityService(prisma, session.userId, session.sessionId).revokeOtherSessions();
      await callGateway(env, session.userId, "/drop-sockets", { keepSessionId: session.sessionId });
      return json({ success: true, data: result, error: null });
    }
    if (path === "/api/v1/devices" && request.method === "GET") {
      return json({ success: true, data: await service.listDevices(session.userId, session.sessionId), error: null });
    }
    const revokeMatch = path.match(/^\/api\/v1\/devices\/([0-9a-f-]{36})$/i);
    const deviceId = revokeMatch?.[1];
    if (deviceId && request.method === "DELETE") {
      const result = await service.revokeDevice(session.userId, session.sessionId, deviceId);
      // The ended device must stop receiving messages at once.
      await callGateway(env, session.userId, "/drop-sockets", result.currentSessionRevoked ? {} : { keepSessionId: session.sessionId });
      return json({ success: true, data: result, error: null });
    }
    throw new ApiError(404, "NOT_FOUND", "Route not found.");
  } finally { await prisma.$disconnect(); }
}

async function handleE2EE(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
  if (!env.DATABASE_URL || !env.SALLAM_ACCESS_TOKEN_SECRET || env.SALLAM_ACCESS_TOKEN_SECRET.length < 32) {
    throw new ApiError(503, "SERVICE_NOT_CONFIGURED", "Encrypted delivery is not configured.");
  }
  const path = new URL(request.url).pathname;
  const prisma = createDatabase(env);
  let disconnectDeferred = false;
  try {
    const auth = new AuthService(prisma, env.SALLAM_ACCESS_TOKEN_SECRET);
    const fastEnvelopeSend = request.method === "POST" &&
      /^\/api\/v1\/e2ee\/conversations\/[0-9a-f-]{36}\/envelopes$/i.test(path);
    const session = fastEnvelopeSend
      ? { ...(await auth.authenticateToken(request.headers.get("authorization"))), deviceId: "" }
      : await auth.authenticate(request.headers.get("authorization"));
    const media = env.SALLAM_MEDIA ? new MediaService(prisma, env.SALLAM_MEDIA, session.userId) : undefined;
    const service = new E2EERelayService(prisma);

    if (path === "/api/v1/e2ee/devices/slot" && request.method === "POST") {
      return json({ success: true, data: await service.getOrAssignProtocolDeviceId(session.userId, session.deviceId), error: null });
    }

    if (path === "/api/v1/e2ee/devices/keys" && request.method === "POST") {
      return json({ success: true, data: await service.registerDeviceKeys(session.userId, session.deviceId, await readJsonBody(request, 600_000)), error: null }, 201);
    }

    const acceptConversationMatch = path.match(/^\/api\/v1\/e2ee\/conversations\/([0-9a-f-]{36})\/accept$/i);
    if (acceptConversationMatch && request.method === "POST") {
      const conversationId = acceptConversationMatch[1]!;
      const result = await service.acceptConversationE2EE(session.userId, session.deviceId, conversationId);
      if (ctx && result.enabled) {
        const members = await prisma.conversationMember.findMany({
          where: { conversationId, leftAt: null },
          select: { userId: true },
        });
        ctx.waitUntil(Promise.all(members.map((member) => callGateway(env, member.userId, "/broadcast", {
          event: "conversation_updated",
          conversationId,
          encryptionMode: "E2EE",
        }))));
      } else if (ctx && !result.enabled && result.consentRequested === true) {
        const peer = await prisma.conversationMember.findFirst({
          where: { conversationId, userId: { not: session.userId }, leftAt: null },
          select: { userId: true },
        });
        if (peer) ctx.waitUntil(callGateway(env, peer.userId, "/broadcast", {
          event: "e2ee_consent_requested",
          conversationId,
          requesterUserId: session.userId,
        }));
      }
      return json({ success: true, data: result, error: null });
    }

    const disableConversationMatch = path.match(/^\/api\/v1\/e2ee\/conversations\/([0-9a-f-]{36})\/disable$/i);
    if (disableConversationMatch && request.method === "POST") {
      const conversationId = disableConversationMatch[1]!;
      const result = await service.disableConversationE2EE(session.userId, conversationId);
      if (ctx) ctx.waitUntil(Promise.all(result.memberIds.map((userId) => callGateway(env, userId, "/broadcast", {
        event: "conversation_updated",
        conversationId,
        encryptionMode: "PLAINTEXT",
      }))));
      return json({ success: true, data: { success: true }, error: null });
    }

    const declineConversationMatch = path.match(/^\/api\/v1\/e2ee\/conversations\/([0-9a-f-]{36})\/decline$/i);
    if (declineConversationMatch && request.method === "POST") {
      const conversationId = declineConversationMatch[1]!;
      const result = await service.declineConversationE2EE(session.userId, conversationId);
      const peer = await prisma.conversationMember.findFirst({
        where: { conversationId, userId: { not: session.userId }, leftAt: null },
        select: { userId: true },
      });
      if (ctx && peer) ctx.waitUntil(callGateway(env, peer.userId, "/broadcast", {
        event: "e2ee_consent_declined",
        conversationId,
        userId: session.userId,
      }));
      return json({ success: true, data: result, error: null });
    }

    const historyMatch = path.match(/^\/api\/v1\/e2ee\/conversations\/([0-9a-f-]{36})\/envelopes$/i);
    if (historyMatch && request.method === "GET") {
      return json({ success: true, data: await service.listConversationEnvelopes(session.userId, session.deviceId, historyMatch[1]!), error: null });
    }

    const bundlesMatch = path.match(/^\/api\/v1\/e2ee\/conversations\/([0-9a-f-]{36})\/bundles$/i);
    if (bundlesMatch && request.method === "POST") {
      return json({ success: true, data: await service.getConversationBundles(session.userId, session.deviceId, bundlesMatch[1]!, await readJsonBody(request)), error: null });
    }

    const envelopesMatch = path.match(/^\/api\/v1\/e2ee\/conversations\/([0-9a-f-]{36})\/envelopes$/i);
    if (envelopesMatch && request.method === "POST") {
      const body = await readJsonBody(request, 1_500_000);
      const input = typeof body === "object" && body !== null && !Array.isArray(body)
        ? { ...(body as Record<string, unknown>), conversationId: envelopesMatch[1] }
        : body;
      const result = await service.sendEnvelopesRelayFirst(session.userId, session.sessionId, input, {
        deliver: async (envelopes) => {
          const deliveries = await Promise.allSettled(envelopes.map((envelope) => callGatewayRequired(env, envelope.recipientUserId, "/broadcast", {
            event: "e2ee_envelope", id: envelope.id, envelopeId: envelope.id,
            conversationId: envelope.conversationId, senderUserId: envelope.senderUserId,
            senderDeviceId: envelope.senderDeviceId, senderProtocolDeviceId: envelope.senderProtocolDeviceId,
            targetDeviceId: envelope.recipientDeviceId, messageId: envelope.messageId,
            protocolVersion: envelope.protocolVersion, ciphertext: envelope.ciphertext,
            createdAt: envelope.createdAt.toISOString(),
          })));
          const failedDelivery = deliveries.find((delivery) => delivery.status === "rejected");
          if (failedDelivery?.status === "rejected") throw failedDelivery.reason;
        },
        retract: async (messageId, userIds) => {
          await Promise.all([...new Set(userIds)].map((userId) => callGateway(env, userId, "/broadcast", {
            event: "message_failed", conversationId: envelopesMatch[1]!, messageId,
          })));
        },
        ...(ctx ? {
          schedulePersistence: (task: Promise<{ inserted: number }>, messageId: string) => {
            disconnectDeferred = true;
            ctx.waitUntil(task
              .then(async (persisted) => {
                if (persisted.inserted > 0) {
                  await publishE2EEMessageCreated(env, session.userId, envelopesMatch[1]!, messageId);
                }
              })
              .catch((error) => {
                console.error("[SALLAM_E2EE] background persistence task failed", String(error));
              })
              .finally(() => prisma.$disconnect()));
          },
        } : {}),
      }, undefined, media);
      if (!ctx && result.inserted > 0) {
        await publishE2EEMessageCreated(env, session.userId, envelopesMatch[1]!, result.messageId);
      }
      return json({
        success: true,
        data: { messageId: result.messageId, accepted: result.accepted, inserted: result.inserted, envelopeIds: result.envelopes.map((item) => item.id) },
        error: null,
      }, 202);
    }

    if (path === "/api/v1/e2ee/envelopes/pending" && request.method === "GET") {
      return json({ success: true, data: await service.listPendingEnvelopes(session.deviceId), error: null });
    }
    if (path === "/api/v1/e2ee/envelopes/ack" && request.method === "POST") {
      return json({ success: true, data: await service.acknowledgeEnvelopes(session.deviceId, await readJsonBody(request)), error: null });
    }
    throw new ApiError(404, "NOT_FOUND", "Route not found.");
  } finally {
    if (!disconnectDeferred) await prisma.$disconnect();
  }
}

async function handlePasswordReset(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST") throw new ApiError(405, "METHOD_NOT_ALLOWED", "Method not allowed.");
  if (!env.DATABASE_URL || !env.SALLAM_VERIFICATION_SECRET || env.SALLAM_VERIFICATION_SECRET.length < 32) {
    throw new ApiError(503, "SERVICE_NOT_CONFIGURED", "Password recovery is not configured.");
  }
  if (!env.RESEND_API_KEY) throw new ApiError(503, "SERVICE_NOT_CONFIGURED", "Email delivery is not configured.");
  const body = await readJsonBody(request);
  const prisma = createDatabase(env);
  try {
    const service = new PasswordResetService(
      prisma,
      new ResendEmailVerificationProvider(env.RESEND_API_KEY, env.RESEND_FROM_EMAIL || "SALLAM <auth@sallam.masterklick.co>"),
      env.SALLAM_VERIFICATION_SECRET,
    );
    const path = new URL(request.url).pathname;
    if (path === "/api/v1/auth/password-reset/request") {
      return json({ success: true, data: await service.requestCode(body), error: null }, 202);
    }
    if (path === "/api/v1/auth/password-reset/confirm") {
      return json({ success: true, data: await service.confirm(body), error: null });
    }
    throw new ApiError(404, "NOT_FOUND", "Route not found.");
  } finally { await prisma.$disconnect(); }
}
async function dispatchPendingBotWebhooks(env: Env): Promise<void> {
  if (!isBotRuntimeEnabled(env.BOT_RUNTIME_ENABLED) || !env.DATABASE_URL) return;
  const prisma = createDatabase(env);
  try {
    // Select only bots whose oldest update is due and whose lease has expired.
    // This prevents a backoff-delayed bot at the top of the scan from starving
    // other bots when the bounded batch limit is reached.
    const bots = await prisma.$queryRaw<Array<{ id: string; ownerUserId: string }>>`
      SELECT b."id", b."ownerUserId"
      FROM "Bot" b
      WHERE b."isActive" = TRUE
        AND b."webhookUrl" IS NOT NULL
        AND b."webhookSecretHash" IS NOT NULL
        AND EXISTS (
          SELECT 1
          FROM "BotUpdate" u
          WHERE u."botId" = b."id"
            AND (
              b."webhookAllowedUpdates" IS NULL
              OR jsonb_array_length(b."webhookAllowedUpdates") = 0
              OR u."type" = 'test'
              OR u."type" IN (SELECT jsonb_array_elements_text(b."webhookAllowedUpdates"))
            )
            AND (u."nextAttemptAt" IS NULL OR u."nextAttemptAt" <= NOW())
            AND (u."deliveryLeaseExpiresAt" IS NULL OR u."deliveryLeaseExpiresAt" <= NOW())
        )
      ORDER BY COALESCE(b."webhookLastDeliveryAt", b."createdAt") ASC, b."createdAt" ASC
      LIMIT 100
    `;
    // Bounded concurrency across bots; each bot claims only one update per tick.
    for (let index = 0; index < bots.length; index += 10) {
      const batch = bots.slice(index, index + 10);
      await Promise.all(batch.map(async (bot) => {
        try {
          await new BotService(prisma, bot.ownerUserId).deliverPendingWebhook(bot.id);
        } catch (error) {
          console.error("[SALLAM_BOT] scheduled webhook retry failed", {
            botId: bot.id,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }));
    }
  } finally {
    await prisma.$disconnect().catch(() => undefined);
  }
}

export default {
  async fetch(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const cors = corsHeaders(request, env);
    const id = requestId(request);
    cors.set("x-request-id", id);

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: cors });
    }

    try {
      if (url.pathname === "/internal/control-center/metrics") {
        if (!(await isAuthorizedControlCenterMetricsRequest(request, env.CONTROL_CENTER_METRICS_SECRET))) {
          return json({ success: false, error: { code: "OWNER_ACCESS_REQUIRED" } }, 403);
        }
        if (request.method !== "GET") {
          return json({ success: false, error: { code: "METHOD_NOT_ALLOWED" } }, 405);
        }
        const prisma = createDatabase(env);
        try {
          const metrics = await readControlCenterMetrics(prisma);
          return json({ success: true, data: metrics, error: null, requestId: id }, 200, cors);
        } finally {
          await prisma.$disconnect().catch(() => undefined);
        }
      }

      if (url.pathname === "/health" && request.method === "GET") {
        const body: HealthPayload = {
          service: "sallam-api",
          status: "ok",
          environment: env.APP_ENV || "unknown",
          timestamp: new Date().toISOString(),
        };
        return json({ success: true, data: body, error: null, requestId: id }, 200, cors);
      }

      if (url.pathname === "/api/v1/realtime" && request.method === "GET") {
        if (!env.SALLAM_REALTIME || !env.SALLAM_ACCESS_TOKEN_SECRET) {
          throw new ApiError(503, "SERVICE_NOT_CONFIGURED", "SALLAM realtime is not configured.");
        }
        if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
          throw new ApiError(426, "BAD_REQUEST", "WebSocket upgrade required.");
        }
        const claims = await verifyRealtimeTicket(url.searchParams.get("ticket") || "", env.SALLAM_ACCESS_TOKEN_SECRET);
        if (!claims) throw new ApiError(401, "UNAUTHORIZED", "Realtime ticket is invalid or expired.");
        const id = env.SALLAM_REALTIME.idFromName(claims.userId);
        const stub = env.SALLAM_REALTIME.get(id);
        // Clone the original upgrade request instead of synthesizing a new
        // handshake. This preserves Cloudflare's WebSocket request metadata.
        const forwardedRequest = new Request("https://sallam-realtime/connect", request);
        forwardedRequest.headers.set("x-sallam-ticket-nonce", claims.nonce);
        forwardedRequest.headers.set("x-sallam-user-id", claims.userId);
        forwardedRequest.headers.set("x-sallam-session-id", claims.sessionId);
        forwardedRequest.headers.set("x-sallam-device-id", claims.deviceId);
        return stub.fetch(forwardedRequest);
      }

      if (url.pathname === "/ready" && request.method === "GET") {
        if (!env.DATABASE_URL) {
          return json({
            success: false,
            data: { service: "sallam-api", status: "not_ready", environment: env.APP_ENV || "unknown" },
            error: { code: "DATABASE_URL_MISSING", message: "Database connection is not configured." },
            requestId: id,
          }, 503, cors);
        }

        const prisma = createDatabase(env);
        try {
          await prisma.$queryRaw`SELECT 1`;
          return json({
            success: true,
            data: {
              service: "sallam-api",
              status: "ok",
              environment: env.APP_ENV || "unknown",
              database: "connected",
              databaseEndpoint: classifyDatabaseEndpoint(env.DATABASE_URL),
              timestamp: new Date().toISOString(),
            },
            error: null,
            requestId: id,
          }, 200, cors);
        } catch {
          return json({
            success: false,
            data: { service: "sallam-api", status: "not_ready", environment: env.APP_ENV || "unknown", databaseEndpoint: classifyDatabaseEndpoint(env.DATABASE_URL) },
            error: { code: "DATABASE_UNAVAILABLE", message: "Database connectivity check failed." },
            requestId: id,
          }, 503, cors);
        } finally {
          await prisma.$disconnect();
        }
      }

      if (url.pathname.startsWith("/api/v1/e2ee/")) {
        const response = await handleE2EE(request, env, ctx);
        const responseHeaders = new Headers(response.headers);
        cors.forEach((value, key) => responseHeaders.set(key, value));
        responseHeaders.set("x-request-id", id);
        responseHeaders.set("Cache-Control", "no-store");
        return new Response(response.body, { status: response.status, headers: responseHeaders });
      }


      if (url.pathname.startsWith("/api/v1/bot-api/")) {
        const response = await handleBotRuntime(request, env, ctx);
        const responseHeaders = new Headers(response.headers);
        cors.forEach((value, key) => responseHeaders.set(key, value));
        responseHeaders.set("x-request-id", id);
        return new Response(response.body, { status: response.status, headers: responseHeaders });
      }

      if (url.pathname === "/api/v1/bots" || url.pathname === "/api/v1/bots/discover" || /^\/api\/v1\/bots\/[0-9a-f-]{36}(?:\/(?:tokens\/(?:regenerate|revoke)|webhook|chat|inline-query|commands|public-commands|updates\/(?:test|incoming|status)|analytics|knowledge(?:\\/(?:backfill|[0-9a-f-]{36}))?))?$/i.test(url.pathname)) {
        const response = await handleBots(request, env, ctx);
        const responseHeaders = new Headers(response.headers);
        cors.forEach((value, key) => responseHeaders.set(key, value));
        responseHeaders.set("x-request-id", id);
        return new Response(response.body, { status: response.status, headers: responseHeaders });
      }

      if (
        url.pathname === "/api/v1/realtime/ticket" ||
        url.pathname === "/api/v1/calls/ice-servers" ||
        url.pathname === "/api/v1/calls/history" ||
        url.pathname === "/api/v1/calls/authorize" ||
        /^\/api\/v1\/conversations\/[0-9a-f-]{36}\/calls$/i.test(url.pathname) ||
        url.pathname === "/api/calls/ice-servers" ||
        url.pathname === "/api/v1/presence/heartbeat" ||
        url.pathname === "/api/v1/users/me" ||
        url.pathname === "/api/v1/users/me/avatar" ||
        new RegExp("^/api/v1/users/[0-9a-f-]{36}/avatar$", "i").test(url.pathname) ||
        url.pathname === "/api/v1/users/search" ||
        url.pathname === "/api/v1/contacts" ||
        url.pathname === "/api/v1/privacy" ||
        url.pathname === "/api/v1/blocks" ||
        /^\/api\/v1\/blocks\/[0-9a-f-]{36}$/i.test(url.pathname) ||
        /^\/api\/v1\/conversations\/[0-9a-f-]{36}(?:\/pin)?$/i.test(url.pathname) ||
        url.pathname === "/api/v1/conversations" ||
        url.pathname === "/api/v1/groups" ||
        url.pathname === "/api/v1/groups/discover" ||
        /^\/api\/v1\/groups\/(?:join\/[A-Za-z0-9_-]{16,64}|[0-9a-f-]{36}(?:\/join|\/bots|\/members(?:\/[0-9a-f-]{36})?|\/invite\/regenerate|\/avatar|\/owner)?)$/i.test(url.pathname) ||
        url.pathname === "/api/v1/bot-callbacks/answer" ||
        /^\/api\/v1\/polls\/[0-9a-f-]{36}\/vote$/i.test(url.pathname) ||
        url.pathname === "/api/v1/messages" ||
        url.pathname === "/api/v1/translate" ||
        url.pathname === "/api/v1/media/upload" ||
        /^\/api\/v1\/media\/upload\/[0-9a-f-]{36}$/i.test(url.pathname) ||
        /^\/api\/v1\/media\/[0-9a-f-]{36}$/i.test(url.pathname) ||
        /^\/api\/v1\/messages\/[0-9a-f-]{36}\/attachments$/i.test(url.pathname) ||
        /^\/api\/v1\/messages\/[0-9a-f-]{36}\/(reaction|hide)$/i.test(url.pathname) ||
        /^\/api\/v1\/messages\/[0-9a-f-]{36}$/i.test(url.pathname) ||
        url.pathname === "/api/v1/receipts/read" ||
        /^\/api\/v1\/conversations\/[0-9a-f-]{36}\/(messages|sync|typing)$/i.test(url.pathname)
      ) {
        const response = await handleChat(request, env, ctx);
        const responseHeaders = new Headers(response.headers);
        cors.forEach((value, key) => responseHeaders.set(key, value));
        responseHeaders.set("x-request-id", id);
        return new Response(response.body, { status: response.status, headers: responseHeaders });
      }

      if (url.pathname === "/api/v1/auth/register/start" || url.pathname === "/api/v1/auth/register/verify") {
        const response = await handleRegistration(request, env);
        const responseHeaders = new Headers(response.headers);
        cors.forEach((value, key) => responseHeaders.set(key, value));
        responseHeaders.set("x-request-id", id);
        return new Response(response.body, { status: response.status, headers: responseHeaders });
      }

      if (
        ["/api/v1/devices/link/request", "/api/v1/devices/link/approve", "/api/v1/devices/link/claim", "/api/v1/devices", "/api/v1/devices/revoke-others"].includes(url.pathname) ||
        /^\/api\/v1\/devices\/[0-9a-f-]{36}$/i.test(url.pathname)
      ) {
        const response = await handleLinkedDevices(request, env);
        const responseHeaders = new Headers(response.headers);
        cors.forEach((value, key) => responseHeaders.set(key, value));
        responseHeaders.set("x-request-id", id);
        return new Response(response.body, { status: response.status, headers: responseHeaders });
      }

      if (url.pathname === "/api/v1/auth/password-reset/request" || url.pathname === "/api/v1/auth/password-reset/confirm") {
        const response = await handlePasswordReset(request, env);
        const responseHeaders = new Headers(response.headers);
        cors.forEach((value, key) => responseHeaders.set(key, value));
        responseHeaders.set("x-request-id", id);
        return new Response(response.body, { status: response.status, headers: responseHeaders });
      }
      if (["/api/v1/auth/login", "/api/v1/auth/refresh", "/api/v1/auth/logout", "/api/v1/auth/password"].includes(url.pathname)) {
        const response = await handleAuth(request, env, ctx);
        const responseHeaders = new Headers(response.headers);
        cors.forEach((value, key) => responseHeaders.set(key, value));
        responseHeaders.set("x-request-id", id);
        return new Response(response.body, { status: response.status, headers: responseHeaders });
      }

      if (url.pathname.startsWith("/api/v1/")) {
        return json({
          success: false,
          data: null,
          error: { code: "NOT_IMPLEMENTED", message: "This API endpoint is not implemented yet." },
          requestId: id,
        }, 501, cors);
      }

      return json({
        success: false,
        data: null,
        error: { code: "NOT_FOUND", message: "Route not found." },
        requestId: id,
      }, 404, cors);
    } catch (error) {
      const detail = error instanceof Error
        ? { name: error.name, message: error.message, stack: error.stack }
        : { value: String(error) };
      console.error(JSON.stringify({
        event: "sallam_api_unhandled_error",
        requestId: id,
        method: request.method,
        path: url.pathname,
        ...detail,
      }));
      const response = errorResponse(error, id, cors);
      return response;
    }
  },

  /** Scheduled webhook retries run every minute; existing retention purge stays on its 15-minute cron. */
  async scheduled(controller: ScheduledController, env: Env, _ctx?: ExecutionContext): Promise<void> {
    if (!env.DATABASE_URL) return;
    if (controller.cron === "* * * * *") {
      await dispatchPendingBotWebhooks(env);
      return;
    }
    if (controller.cron !== "*/15 * * * *") return;
    const prisma = createDatabase(env);
    try {
      const result = await purgeExpiredMessages(prisma, env.SALLAM_MEDIA);
      const encrypted = await new E2EERelayService(prisma).purgeExpiredEnvelopes();
      await purgeExpiredBotReceipts(prisma);
      if (result.deleted || encrypted.deleted) console.log("[SALLAM_PURGE]", JSON.stringify({ messages: result.deleted, encryptedEnvelopes: encrypted.deleted }));
    } catch (error) {
      console.error("[SALLAM_PURGE] failed", error instanceof Error ? error.message : String(error));
    } finally { await prisma.$disconnect().catch(() => undefined); }
  },
};
export { SallamUserGateway };
