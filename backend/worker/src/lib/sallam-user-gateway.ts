import {
  deterministicMessageId, isUuid, markRealtimeDelivered, persistRealtimeMessage, persistRealtimeRead,
  type RawQuery, type RealtimeSender,
} from "./realtime-store";
import { isTranslationLanguage, translateText, type TranslationAI } from "./translation";
import { createBotMessageDispatcher } from "./bot-message-dispatch";
import { createBotAutoReplyHandler } from "./bot-auto-reply-handler";
import { generateBotReply } from "./bot-ai-reply";
import { searchBotKnowledge } from "./bot-knowledge-service";
import type { E2EECachedAccessSnapshot, E2EEEarlyDeliveryHooks, E2EEPreparedEnvelope } from "./e2ee-relay-service";

type GatewayEnv = {
  DATABASE_URL?: string;
  SALLAM_REALTIME?: DurableObjectNamespace;
  SALLAM_MEDIA?: R2Bucket;
  AI?: TranslationAI;
  BOT_RUNTIME_ENABLED?: string;
};

type SocketIdentity = { userId: string; sessionId: string; deviceId?: string };
type CallMediaType = "audio" | "video";
type CallStatus = "ringing" | "accepted" | "rejected" | "cancelled" | "ended" | "missed";
type StoredCall = {
  callId: string;
  conversationId: string;
  callerId: string;
  calleeId: string;
  callerDeviceId: string;
  calleeDeviceId?: string;
  mediaType: CallMediaType;
  status: CallStatus;
  createdAt: number;
  expiresAt: number;
};
type CallAction = "accepted" | "rejected" | "cancelled" | "ended" | "missed";
const CALL_ACTIVE_KEY = "call:active";
const CALL_PREFIX = "call:";
const CALL_RING_TIMEOUT_MS = 40_000;

type ReceiptUpdate = { messageId: string; senderId: string; receipts: Array<{ userId: string; status: string; deliveredAt: string | null; readAt: string | null }> };
type RealtimeEvent =
  | { event: "message_created" | "message_updated"; conversationId: string; message: Record<string, unknown> }
  | { event: "receipts_updated"; conversationId: string; userId: string; readAt: string; receiptUpdates: ReceiptUpdate[] }
  // Sent before the read state is stored, so the sender's ticks turn blue at once.
  | { event: "conversation_read"; conversationId: string; userId: string; readAt: string }
  // Retracts a message that was relayed before storage and then rejected.
  | { event: "message_failed"; conversationId: string; messageId: string; clientMessageId?: string }
  // Never stored: "typing..." lives only as long as the sockets that carry it.
  | { event: "typing"; conversationId: string; userId: string; typing: boolean }
  // Sent to accounts that are watching this account's online state.
  | { event: "presence"; userId: string; online: boolean; lastSeenAt: string | null; hidden?: boolean }
  // A chat setting changed (how long new messages live).
  | { event: "conversation_updated"; conversationId: string; disappearAfterSeconds?: number | null; encryptionMode?: "PLAINTEXT" | "E2EE" }
  | { event: "e2ee_consent_requested"; conversationId: string; requesterUserId: string }
  | { event: "e2ee_consent_declined"; conversationId: string; userId: string }
  | { event: "e2ee_envelope"; id: string; envelopeId: string; messageId: string; conversationId: string; senderUserId: string; senderDeviceId: string; senderProtocolDeviceId: number; targetDeviceId: string; protocolVersion: number; ciphertext: string; createdAt: string }
  | { event: "call_invite"; callId: string; conversationId: string; callerId: string; calleeId: string; callerDeviceId: string; mediaType: CallMediaType; createdAt: number; expiresAt: number }
  | { event: "call_accepted" | "call_rejected" | "call_canceled" | "call_ended" | "call_missed" | "call_answered_elsewhere"; callId: string; conversationId: string; userId: string; mediaType: CallMediaType }
  | { event: "call_offer" | "call_answer"; callId: string; conversationId: string; userId: string; sdp: string }
  | { event: "call_ice_candidate"; callId: string; conversationId: string; userId: string; candidate: string; sdpMid?: string | null; sdpMLineIndex?: number | null };

type ClientCommand =
  | { type: "send_message"; requestId: string; conversationId: string; clientMessageId: string; text: string; replyToId?: string; translateFrom?: string; translateTo?: string; isForwarded?: boolean }
  | { type: "mark_read"; requestId: string; conversationId: string }
  | { type: "typing"; requestId: string; conversationId: string; typing: boolean }
  | { type: "watch_presence"; requestId: string; conversationId: string }
  | { type: "send_e2ee_envelopes"; requestId: string; conversationId: string; clientEnvelopeId: string; protocolVersion: 1; envelopes: Array<{ recipientDeviceId: string; ciphertext: string }>; isForwarded?: boolean; uploadId?: string; kind?: "TEXT" | "IMAGE" | "VIDEO" | "AUDIO" | "VOICE" | "FILE" }
  | { type: "call_start"; requestId: string; conversationId: string; callId: string; mediaType: CallMediaType }
  | { type: "call_accept" | "call_reject" | "call_cancel" | "call_end"; requestId: string; conversationId: string; callId: string }
  | { type: "call_offer"; requestId: string; conversationId: string; callId: string; sdp: string }
  | { type: "call_answer"; requestId: string; conversationId: string; callId: string; sdp: string }
  | { type: "call_ice_candidate"; requestId: string; conversationId: string; callId: string; candidate: string; sdpMid?: string | null; sdpMLineIndex?: number | null };

/** Database client retained for the lifetime of this Durable Object instance. */
export type GatewayDatabase = {
  query: RawQuery;
  loadMessage?: (userId: string, sessionId: string, messageId: string, conversationId: string) => Promise<Record<string, unknown> | null>;
  sendE2EEEnvelopes?: (userId: string, sessionId: string, value: unknown, hooks: E2EEEarlyDeliveryHooks, cachedAccess?: E2EECachedAccessSnapshot | null) => ReturnType<import("./e2ee-relay-service").E2EERelayService["sendEnvelopesRelayFirst"]>;
  dispatchBotMessage?: (input: { senderId: string; conversationId: string; messageId: string; text: string; createdAt: string }) => Promise<void>;
};
export type GatewayDatabaseFactory = (env: GatewayEnv) => Promise<GatewayDatabase>;

// A sender/recipient snapshot confirmed by the database for this session and
// conversation. While it is fresh, messages are relayed before they are stored;
// the stored write re-validates everything and retracts the message on failure.
type AccessSnapshot = { sender?: RealtimeSender; recipientIds: string[]; at: number; disappearAfterSeconds?: number | null; e2ee?: E2EECachedAccessSnapshot; directConversationId?: string };
// Who may see this account online. Pushed here by the API whenever it changes,
// so answering "is this person online?" never needs the database.
type StoredPrivacy = { showOnlineTo: "EVERYONE" | "CONTACTS" | "NOBODY"; blockedIds: string[] };
const PRIVACY_KEY = "privacy";
const PRIVACY_CONTACTS_KEY = "privacy-contacts";
const HIDDEN_PRESENCE = { online: false, lastSeenAt: null, hidden: true } as const;
const ACCESS_TTL_MS = 10 * 60_000;
const ID_PATTERN = /^[a-zA-Z0-9._:-]{8,128}$/;
const EVENTS = ["message_created", "message_updated", "receipts_updated", "conversation_read", "message_failed", "typing", "presence", "conversation_updated", "e2ee_consent_requested", "e2ee_consent_declined", "e2ee_envelope", "call_invite", "call_accepted", "call_rejected", "call_canceled", "call_ended", "call_missed", "call_answered_elsewhere", "call_offer", "call_answer", "call_ice_candidate"];
// A watcher asks again every minute while the chat is open; after this it is forgotten.
const WATCH_TTL_MS = 150_000;
const WATCHER_PREFIX = "watcher:";
const LAST_SEEN_KEY = "last-seen";

const defaultDatabaseFactory: GatewayDatabaseFactory = async (env) => {
  const [{ createDatabase }, { ChatService }, { E2EERelayService }, { MediaService }] = await Promise.all([
    import("./database"), import("./chat-service"), import("./e2ee-relay-service"), import("./media-service"),
  ]);
  const prisma = createDatabase(env);
  const e2ee = new E2EERelayService(prisma);
  return {
    query: (sql, params) => prisma.$queryRawUnsafe(sql, ...params) as Promise<Array<Record<string, unknown>>>,
    loadMessage: (userId, sessionId, messageId, conversationId) =>
      (new ChatService(prisma, userId, sessionId) as unknown as {
        loadFullMessage(id: string, conversationId: string): Promise<Record<string, unknown> | null>;
      }).loadFullMessage(messageId, conversationId),
    sendE2EEEnvelopes: (userId, sessionId, value, hooks, cachedAccess) =>
      e2ee.sendEnvelopesRelayFirst(
        userId, sessionId, value, hooks, cachedAccess,
        env.SALLAM_MEDIA ? new MediaService(prisma, env.SALLAM_MEDIA, userId) : undefined,
      ),
    dispatchBotMessage: createBotMessageDispatcher(
      prisma,
      env.BOT_RUNTIME_ENABLED === "true",
      undefined,
      createBotAutoReplyHandler({
        loadHistory: async (bot, incoming) => {
          const rows = await prisma.message.findMany({
            where: {
              conversationId: incoming.conversationId,
              id: { not: incoming.messageId },
              deletedAt: null,
              text: { not: null },
              senderId: { in: [incoming.senderId, bot.runtimeUserId] },
              conversation: { encryptionMode: "PLAINTEXT", type: "DIRECT" },
            },
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            take: 10,
            select: { senderId: true, text: true },
          });
          return rows.reverse().flatMap((row) => {
            const content = row.text?.trim();
            if (!content) return [];
            return [{ role: row.senderId === bot.runtimeUserId ? "assistant" as const : "user" as const, content: content.slice(0, 2000) }];
          });
        },
        loadKnowledge: async (bot, incoming) => searchBotKnowledge(prisma, bot.id, incoming.text),
        generate: (bot, text, history, knowledge) => generateBotReply(env.AI, {
          instructions: bot.instructions,
          welcomeMessage: bot.welcomeMessage,
        }, text, history, knowledge),
        send: async (bot, message) => new ChatService(prisma, bot.runtimeUserId).sendMessage(message),
        publish: async (bot, conversationId, message) => {
          const receipts = (message as { receipts?: Array<{ userId?: string }> }).receipts ?? [];
          const recipients = [...new Set([bot.runtimeUserId, ...receipts
            .map((receipt) => receipt.userId)
            .filter((userId): userId is string => typeof userId === "string")])];
          await Promise.all(recipients.map(async (userId) => {
            if (!env.SALLAM_REALTIME) return;
            try {
              const gateway = env.SALLAM_REALTIME.get(env.SALLAM_REALTIME.idFromName(userId));
              const response = await gateway.fetch("https://sallam-realtime/broadcast", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ event: "message_created", conversationId, message }),
              });
              if (!response.ok) throw new Error("Realtime bot reply broadcast failed: " + response.status);
            } catch (error) {
              console.warn("[SALLAM_BOT] reply relay failed", String(error));
            }
          }));
        },
      }),
    ),
  };
};

const ms = (startedAt: number) => Math.round((performance.now() - startedAt) * 10) / 10;

export class SallamUserGateway {
  private readonly access = new Map<string, AccessSnapshot>();
  // Reuse one small PostgreSQL pool for this Durable Object instead of
  // opening and disconnecting a new pool for every WebSocket command.
  private databasePromise: Promise<GatewayDatabase> | null = null;

  private getDatabase(): Promise<GatewayDatabase> {
    if (!this.databasePromise) {
      const pending = this.openDatabase(this.env);
      this.databasePromise = pending;
      void pending.catch(() => {
        if (this.databasePromise === pending) this.databasePromise = null;
      });
    }
    return this.databasePromise;
  }

  constructor(
    private readonly state: DurableObjectState,
    private readonly env: GatewayEnv = {},
    private readonly openDatabase: GatewayDatabaseFactory = defaultDatabaseFactory,
  ) {}

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === "POST" && url.pathname === "/broadcast") {
      const payload = await request.json().catch(() => null) as RealtimeEvent | null;
      if (!payload || !EVENTS.includes(payload.event)) {
        return new Response("Invalid realtime event", { status: 400 });
      }
      if (payload.event === "e2ee_envelope") {
        if (!isUuid(payload.envelopeId) || !isUuid(payload.conversationId) ||
            !isUuid(payload.senderUserId) || !isUuid(payload.senderDeviceId) ||
            !isUuid(payload.targetDeviceId) || !Number.isSafeInteger(payload.senderProtocolDeviceId) || payload.senderProtocolDeviceId < 1 || payload.protocolVersion !== 1 ||
            typeof payload.ciphertext !== "string" || payload.ciphertext.length < 24 || payload.ciphertext.length > 22_000 ||
            typeof payload.createdAt !== "string") {
          return new Response("Invalid encrypted envelope event", { status: 400 });
        }
        return Response.json({ delivered: this.sendLocal(payload, undefined, payload.targetDeviceId) });
      }
      if (payload.event === "presence") {
        if (typeof payload.userId !== "string" || typeof payload.online !== "boolean") {
          return new Response("Invalid presence payload", { status: 400 });
        }
        return Response.json({ delivered: this.sendLocal(payload) });
      }
      if (typeof payload.conversationId !== "string") {
        return new Response("Invalid realtime event", { status: 400 });
      }
      if (payload.event === "typing" && (typeof payload.userId !== "string" || typeof payload.typing !== "boolean")) {
        return new Response("Invalid typing payload", { status: 400 });
      }
      if ((payload.event === "message_created" || payload.event === "message_updated") &&
        (!payload.message || typeof payload.message !== "object" ||
          payload.message.conversationId !== payload.conversationId ||
          typeof payload.message.id !== "string" ||
          typeof payload.message.senderId !== "string")) {
        return new Response("Invalid message payload", { status: 400 });
      }
      if (payload.event === "receipts_updated" &&
        (typeof payload.userId !== "string" || typeof payload.readAt !== "string" || !Array.isArray(payload.receiptUpdates))) {
        return new Response("Invalid receipt payload", { status: 400 });
      }
      if (payload.event === "conversation_read" && (typeof payload.userId !== "string" || typeof payload.readAt !== "string")) {
        return new Response("Invalid read payload", { status: 400 });
      }
      if (payload.event === "message_failed" && typeof payload.messageId !== "string") {
        return new Response("Invalid retraction payload", { status: 400 });
      }
      if (payload.event === "conversation_updated") {
        const seconds = payload.disappearAfterSeconds;
        if (seconds !== undefined && seconds !== null && (typeof seconds !== "number" || seconds <= 0)) {
          return new Response("Invalid conversation payload", { status: 400 });
        }
        if (seconds !== undefined) {
          await this.updateLifetime(payload.conversationId, seconds);
        }
      }
      return Response.json({ delivered: this.sendLocal(payload) });
    }

    if (request.method === "POST" && url.pathname === "/call-authorize") {
      const body = await request.json().catch(() => null) as {
        sessionId?: unknown; conversationId?: unknown; peerId?: unknown;
      } | null;
      if (!body || !isUuid(body.sessionId) || !isUuid(body.conversationId) || !isUuid(body.peerId) ) {
        return new Response("Invalid call authorization", { status: 400 });
      }
      const privacy = await this.state.storage.get<StoredPrivacy>(PRIVACY_KEY);
      if (privacy?.blockedIds.includes(body.peerId)) return new Response("Peer is blocked", { status: 403 });
      const key = this.accessKey(body.sessionId, body.conversationId);
      const previous = await this.readAccess(key);
      await this.writeAccess(key, {
        ...(previous?.sender ? { sender: previous.sender } : {}),
        recipientIds: [body.peerId],
        at: Date.now(),
        ...(previous?.disappearAfterSeconds !== undefined ? { disappearAfterSeconds: previous.disappearAfterSeconds } : {}),
        ...(previous?.e2ee ? { e2ee: previous.e2ee } : {}),
        directConversationId: body.conversationId,
      });
      return Response.json({ authorized: true });
    }

    if (request.method === "POST" && url.pathname === "/call-invite") {
      const body = await request.json().catch(() => null) as Partial<StoredCall> | null;
      if (!body || !isUuid(body.callId) || !isUuid(body.conversationId) || !isUuid(body.callerId) ||
          !isUuid(body.calleeId) || !isUuid(body.callerDeviceId) || body.calleeId === body.callerId ||
          (body.mediaType !== "audio" && body.mediaType !== "video") ||
          typeof body.createdAt !== "number" || typeof body.expiresAt !== "number" ||
          body.expiresAt <= Date.now() || body.expiresAt - body.createdAt > CALL_RING_TIMEOUT_MS + 1000) {
        return new Response("Invalid call invite", { status: 400 });
      }
      const privacy = await this.state.storage.get<StoredPrivacy>(PRIVACY_KEY);
      if (privacy?.blockedIds.includes(body.callerId)) return new Response("Caller is blocked", { status: 403 });
      const active = await this.state.storage.transaction(async (tx) => {
        const currentId = await tx.get<string>(CALL_ACTIVE_KEY);
        if (currentId) {
          const current = await tx.get<StoredCall>(CALL_PREFIX + currentId);
          const isStale = !current ||
            (current.status === "ringing" && current.expiresAt <= Date.now()) ||
            (current.status === "accepted" && Date.now() - current.createdAt > 4 * 60 * 60 * 1000);
          if (!isStale) return false;
          await tx.delete(CALL_PREFIX + currentId);
          if (await tx.get<string>(CALL_ACTIVE_KEY) === currentId) await tx.delete(CALL_ACTIVE_KEY);
        }
        const call: StoredCall = { ...body as StoredCall, status: "ringing" };
        await tx.put(CALL_PREFIX + call.callId, call);
        await tx.put(CALL_ACTIVE_KEY, call.callId);
        return true;
      });
      if (!active) return new Response("User is busy", { status: 409 });
      // Both account Durable Objects keep their own reservation. Arm a local
      // timeout on the callee as a fallback if the caller's terminal event is lost.
      await this.state.storage.setAlarm(body.expiresAt);
      this.sendLocal({
        event: "call_invite", callId: body.callId, conversationId: body.conversationId,
        callerId: body.callerId, calleeId: body.calleeId, callerDeviceId: body.callerDeviceId,
        mediaType: body.mediaType, createdAt: body.createdAt, expiresAt: body.expiresAt,
      });
      return Response.json({ accepted: true });
    }

    if (request.method === "POST" && url.pathname === "/call-action") {
      const body = await request.json().catch(() => null) as {
        callId?: unknown; action?: unknown; actorId?: unknown; calleeDeviceId?: unknown;
      } | null;
      if (!body || typeof body.callId !== "string" || !isUuid(body.callId) ||
          !["accepted", "rejected", "cancelled", "ended", "missed"].includes(String(body.action)) ||
          typeof body.actorId !== "string" || !isUuid(body.actorId)) {
        return new Response("Invalid call action", { status: 400 });
      }
      const action = body.action as CallAction;
      if (action === "accepted") {
        const accepted = await this.state.storage.transaction(async (tx) => {
          const call = await tx.get<StoredCall>(CALL_PREFIX + body.callId);
          if (!call || body.actorId !== call.calleeId || call.status !== "ringing") return null;
          const next = { ...call, status: "accepted" as const,
            ...(typeof body.calleeDeviceId === "string" && isUuid(body.calleeDeviceId) ? { calleeDeviceId: body.calleeDeviceId } : {}) };
          await tx.put(CALL_PREFIX + body.callId, next);
          return next;
        });
        if (!accepted) return new Response("Call state conflict", { status: 409 });
        this.sendLocal({ event: "call_accepted", callId: accepted.callId, conversationId: accepted.conversationId,
          userId: body.actorId, mediaType: accepted.mediaType });
        return Response.json({ accepted: true, status: "accepted" });
      }
      const terminal = await this.state.storage.transaction(async (tx) => {
        const call = await tx.get<StoredCall>(CALL_PREFIX + body.callId);
        if (call && body.actorId !== call.callerId && body.actorId !== call.calleeId) return null;
        const activeId = await tx.get<string>(CALL_ACTIVE_KEY);
        if (activeId === body.callId) await tx.delete(CALL_ACTIVE_KEY);
        await tx.delete(CALL_PREFIX + body.callId);
        return call;
      });
      if (terminal === null && await this.state.storage.get<string>(CALL_ACTIVE_KEY) === body.callId) {
        return new Response("Call participant mismatch", { status: 403 });
      }
      if (terminal) {
        const event = action === "rejected" ? "call_rejected" : action === "cancelled" ? "call_canceled"
          : action === "missed" ? "call_missed" : "call_ended";
        this.sendLocal({ event, callId: terminal.callId, conversationId: terminal.conversationId,
          userId: body.actorId, mediaType: terminal.mediaType } as RealtimeEvent);
      }
      return Response.json({ accepted: true, status: action });
    }

    if (request.method === "POST" && url.pathname === "/call-signal") {
      const body = await request.json().catch(() => null) as {
        callId?: unknown; event?: unknown; conversationId?: unknown; userId?: unknown;
        sdp?: unknown; candidate?: unknown; sdpMid?: unknown; sdpMLineIndex?: unknown; targetDeviceId?: unknown;
      } | null;
      if (!body || typeof body.callId !== "string" || !isUuid(body.callId) ||
          (body.event !== "call_offer" && body.event !== "call_answer" && body.event !== "call_ice_candidate") ||
          typeof body.conversationId !== "string" || !isUuid(body.conversationId) ||
          typeof body.userId !== "string" || !isUuid(body.userId) ||
          typeof body.targetDeviceId !== "string" || !isUuid(body.targetDeviceId)) {
        return new Response("Invalid call signal", { status: 400 });
      }
      const call = await this.state.storage.get<StoredCall>(CALL_PREFIX + body.callId);
      if (!call || call.status !== "accepted" || call.conversationId !== body.conversationId ||
          (body.event === "call_offer" && (typeof body.sdp !== "string" || body.sdp.length > 100_000)) ||
          (body.event === "call_answer" && (typeof body.sdp !== "string" || body.sdp.length > 100_000)) ||
          (body.event === "call_ice_candidate" && (typeof body.candidate !== "string" || body.candidate.length > 8_000))) {
        return new Response("Call signal rejected", { status: 409 });
      }
      const targetDeviceId = call.callerId === body.userId ? call.calleeDeviceId : call.callerDeviceId;
      if (!targetDeviceId || targetDeviceId !== body.targetDeviceId) return new Response("Call device mismatch", { status: 403 });
      const event = body.event === "call_offer" ? {
        event: "call_offer" as const, callId: call.callId, conversationId: call.conversationId, userId: body.userId, sdp: body.sdp as string,
      } : body.event === "call_answer" ? {
        event: "call_answer" as const, callId: call.callId, conversationId: call.conversationId, userId: body.userId, sdp: body.sdp as string,
      } : {
        event: "call_ice_candidate" as const, callId: call.callId, conversationId: call.conversationId, userId: body.userId,
        candidate: body.candidate as string, sdpMid: typeof body.sdpMid === "string" ? body.sdpMid : null,
        sdpMLineIndex: typeof body.sdpMLineIndex === "number" ? body.sdpMLineIndex : null,
      };
      const delivered = this.sendLocal(event, undefined, targetDeviceId);
      return Response.json({ delivered });
    }

    if (request.method === "POST" && url.pathname === "/privacy") {
      const body = await request.json().catch(() => null) as { userId?: unknown; showOnlineTo?: unknown; contactIds?: unknown; blockedIds?: unknown } | null;
      const showOnlineTo = body?.showOnlineTo;
      if (showOnlineTo !== "EVERYONE" && showOnlineTo !== "CONTACTS" && showOnlineTo !== "NOBODY") {
        return new Response("Invalid privacy", { status: 400 });
      }
      const ids = (value: unknown, max: number) => Array.isArray(value)
        ? value.filter((item): item is string => typeof item === "string" && item.length <= 64).slice(0, max) : [];
      await this.state.storage.put(PRIVACY_KEY, { showOnlineTo, blockedIds: ids(body?.blockedIds, 1000) } satisfies StoredPrivacy);
      await this.state.storage.put(PRIVACY_CONTACTS_KEY, ids(body?.contactIds, 2500));
      if (typeof body?.userId === "string") await this.dropHiddenWatchers(body.userId);
      return Response.json({ stored: true });
    }

    if (request.method === "POST" && url.pathname === "/drop-sockets") {
      // Sessions were ended (other devices signed out, password changed): close their
      // connections now. A device that is still signed in reconnects by itself.
      const body = await request.json().catch(() => null) as { keepSessionId?: unknown } | null;
      const keep = typeof body?.keepSessionId === "string" ? body.keepSessionId : "";
      let closed = 0;
      for (const socket of this.state.getWebSockets()) {
        const identity = socket.deserializeAttachment() as SocketIdentity | null;
        if (keep && identity?.sessionId === keep) continue;
        try { socket.close(4001, "Session ended"); closed += 1; } catch { /* already closed */ }
      }
      return Response.json({ closed });
    }

    if (request.method === "POST" && url.pathname === "/watch") {
      // Another account's gateway asks to be told when this account goes online or offline.
      const body = await request.json().catch(() => null) as { watcherId?: unknown } | null;
      const watcherId = typeof body?.watcherId === "string" ? body.watcherId : "";
      if (!watcherId || watcherId.length > 64) return new Response("Invalid watcher", { status: 400 });
      if (!(await this.maySeeOnline(watcherId))) {
        await this.state.storage.delete(WATCHER_PREFIX + watcherId);
        return Response.json(HIDDEN_PRESENCE);
      }
      await this.state.storage.put(WATCHER_PREFIX + watcherId, Date.now() + WATCH_TTL_MS);
      const online = this.openSockets().length > 0;
      const lastSeenAt = online ? null : (await this.state.storage.get<string>(LAST_SEEN_KEY)) ?? null;
      return Response.json({ online, lastSeenAt });
    }

    if (request.method === "GET" && url.pathname === "/connect" && request.headers.get("upgrade")?.toLowerCase() === "websocket") {
      const nonce = request.headers.get("x-sallam-ticket-nonce");
      const userId = request.headers.get("x-sallam-user-id");
      const sessionId = request.headers.get("x-sallam-session-id");
      const deviceId = request.headers.get("x-sallam-device-id");
      if (!nonce || nonce.length > 128 || !userId || userId.length > 64 || !sessionId || sessionId.length > 64 || !deviceId || !isUuid(deviceId)) {
        return new Response("Invalid realtime identity", { status: 401 });
      }
      const key = "used-ticket:" + nonce;
      const claimed = await this.state.storage.transaction(async (transaction) => {
        if (await transaction.get<number>(key) !== undefined) return false;
        await transaction.put(key, Date.now());
        return true;
      });
      if (!claimed) return new Response("Ticket already used", { status: 409 });
      const usedTickets = await this.state.storage.list<number>({ prefix: "used-ticket:", limit: 500 });
      const cutoff = Date.now() - 120_000;
      for (const [storedKey, usedAt] of usedTickets) if (usedAt < cutoff) await this.state.storage.delete(storedKey);

      const wasOnline = this.openSockets().length > 0;
      const pair = new WebSocketPair();
      const client = pair[0];
      const server = pair[1];
      this.state.acceptWebSocket(server);
      server.serializeAttachment({ userId, sessionId, deviceId } satisfies SocketIdentity);
      if (!wasOnline) this.state.waitUntil(this.notifyPresence(userId, true));
      return new Response(null, { status: 101, webSocket: client });
    }
    return new Response("Not found", { status: 404 });
  }

  async webSocketMessage(socket: WebSocket, raw: string | ArrayBuffer): Promise<void> {
    if (raw === "ping") { try { socket.send("pong"); } catch { /* closing */ } return; }
    if (typeof raw !== "string" || raw.length > 1_500_000) {
      this.sendError(socket, "", "INVALID_FRAME", "Realtime frame is invalid."); return;
    }
    let command: ClientCommand;
    try { command = JSON.parse(raw) as ClientCommand; }
    catch { this.sendError(socket, "", "INVALID_FRAME", "Realtime frame is invalid."); return; }
    if (!command || typeof command !== "object" ||
      !["send_message", "mark_read", "typing", "watch_presence", "send_e2ee_envelopes", "call_start", "call_accept", "call_reject", "call_cancel", "call_end", "call_offer", "call_answer", "call_ice_candidate"].includes(command.type) ||
      typeof command.requestId !== "string" || !ID_PATTERN.test(command.requestId) ||
      !isUuid(command.conversationId)) {
      this.sendError(socket, typeof command?.requestId === "string" ? command.requestId : "", "VALIDATION_FAILED", "Realtime command is invalid."); return;
    }
    const identity = socket.deserializeAttachment() as SocketIdentity | null;
    if (!identity?.userId || !identity.sessionId) {
      this.sendError(socket, command.requestId, "UNAUTHORIZED", "Realtime session is missing."); return;
    }
    if (command.type.startsWith("call_")) {
      await this.handleCallCommand(socket, identity, command as Extract<ClientCommand, { type: `call_${string}` }>);
      return;
    }

    if (command.type === "send_message" &&
      (typeof command.clientMessageId !== "string" || !ID_PATTERN.test(command.clientMessageId) ||
        typeof command.text !== "string" || !command.text.trim() || command.text.length > 4000 ||
        (command.replyToId !== undefined && !isUuid(command.replyToId)) ||
        (command.translateTo !== undefined && (!isTranslationLanguage(command.translateTo) || !isTranslationLanguage(command.translateFrom))) ||
        (command.isForwarded !== undefined && typeof command.isForwarded !== "boolean"))) {
      this.sendError(socket, command.requestId, "VALIDATION_FAILED", "Text message details are invalid."); return;
    }

    if (command.type === "send_e2ee_envelopes" &&
      (typeof command.clientEnvelopeId !== "string" || !ID_PATTERN.test(command.clientEnvelopeId) ||
        command.protocolVersion !== 1 || (command.isForwarded !== undefined && typeof command.isForwarded !== "boolean") || (command.kind !== undefined && !["TEXT", "IMAGE", "VIDEO", "AUDIO", "VOICE", "FILE"].includes(command.kind)) || (command.uploadId !== undefined && (typeof command.uploadId !== "string" || !ID_PATTERN.test(command.uploadId))) || !Array.isArray(command.envelopes) || command.envelopes.length < 1 || command.envelopes.length > 64 ||
        command.envelopes.some((item) => !item || typeof item.recipientDeviceId !== "string" || !isUuid(item.recipientDeviceId) ||
          typeof item.ciphertext !== "string" || item.ciphertext.length < 24 || item.ciphertext.length > 22_000))) {
      this.sendError(socket, command.requestId, "VALIDATION_FAILED", "Encrypted envelope details are invalid."); return;
    }

    if (command.type === "typing" || command.type === "watch_presence") {
      await this.handleLive(socket, identity, command);
      return;
    }

    const startedAt = performance.now();
    const timing: Record<string, number | string> = { operation: command.type, outcome: "ok" };
    try {
      const open = async () => this.getDatabase();
      if (command.type === "send_message") await this.handleSend(socket, identity, command, open, timing);
      else if (command.type === "send_e2ee_envelopes") await this.handleE2EESend(socket, identity, command, timing);
      else if (command.type === "mark_read") await this.handleRead(socket, identity, command, open, timing);
    } catch (error) {
      const candidate = error as { status?: number; code?: string; message?: string };
      timing.outcome = candidate.code || "request_failed";
      this.sendError(socket, command.requestId, candidate.code || "REQUEST_FAILED",
        candidate.status && candidate.status < 500 ? candidate.message || "Request failed." : "Realtime request failed.");
    } finally {
      timing.totalMs = ms(startedAt);
      console.log("[SALLAM_RT_TIMING]", JSON.stringify(timing));
    }
  }

  private async handleCallCommand(
    socket: WebSocket,
    identity: SocketIdentity,
    command: Extract<ClientCommand, { type: `call_${string}` }>,
  ): Promise<void> {
    const namespace = this.env.SALLAM_REALTIME;
    if (!namespace) {
      this.sendError(socket, command.requestId, "SERVICE_NOT_CONFIGURED", "Call signaling is not configured.");
      return;
    }
    const deviceId = identity.deviceId;
    if (!deviceId || !isUuid(deviceId)) {
      this.sendError(socket, command.requestId, "UNAUTHORIZED", "A registered device is required for calls.");
      return;
    }
    const peerGateway = (userId: string) => namespace.get(namespace.idFromName(userId));
    const callKey = (callId: string) => CALL_PREFIX + callId;

    if (command.type === "call_start") {
      if (!isUuid(command.callId) || (command.mediaType !== "audio" && command.mediaType !== "video")) {
        this.sendError(socket, command.requestId, "VALIDATION_FAILED", "Call details are invalid.");
        return;
      }
      const snapshot = await this.readAccess(this.accessKey(identity.sessionId, command.conversationId));
      const peerId = snapshot?.recipientIds.length === 1 ? snapshot.recipientIds[0] : undefined;
      const privacy = await this.state.storage.get<StoredPrivacy>(PRIVACY_KEY);
      if (!snapshot || snapshot.directConversationId !== command.conversationId ||
          snapshot.recipientIds.length !== 1 || snapshot.recipientIds[0] === identity.userId ||
          (peerId && privacy?.blockedIds.includes(peerId))) {
        this.sendError(socket, command.requestId, "ACCESS_NOT_READY", "Open a direct conversation before calling.");
        return;
      }
      const now = Date.now();
      const call: StoredCall = {
        callId: command.callId, conversationId: command.conversationId, callerId: identity.userId,
        calleeId: snapshot.recipientIds[0]!, callerDeviceId: deviceId, mediaType: command.mediaType,
        status: "ringing", createdAt: now, expiresAt: now + CALL_RING_TIMEOUT_MS,
      };
      const reserved = await this.state.storage.transaction(async (tx) => {
        const activeId = await tx.get<string>(CALL_ACTIVE_KEY);
        if (activeId) {
          const active = await tx.get<StoredCall>(callKey(activeId));
          const isStale = !active ||
            (active.status === "ringing" && active.expiresAt <= Date.now()) ||
            (active.status === "accepted" && Date.now() - active.createdAt > 4 * 60 * 60 * 1000);
          if (!isStale) return false;
          await tx.delete(callKey(activeId));
          if (await tx.get<string>(CALL_ACTIVE_KEY) === activeId) await tx.delete(CALL_ACTIVE_KEY);
        }
        await tx.put(callKey(call.callId), call);
        await tx.put(CALL_ACTIVE_KEY, call.callId);
        return true;
      });
      if (!reserved) {
        this.sendError(socket, command.requestId, "CALL_BUSY", "You are already in another call.");
        return;
      }
      await this.state.storage.setAlarm(call.expiresAt);
      const invite = await peerGateway(call.calleeId).fetch("https://sallam-realtime/call-invite", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(call),
      });
      if (!invite.ok) {
        await this.state.storage.transaction(async (tx) => {
          await tx.delete(callKey(call.callId));
          if (await tx.get<string>(CALL_ACTIVE_KEY) === call.callId) await tx.delete(CALL_ACTIVE_KEY);
        });
        this.sendError(socket, command.requestId, invite.status === 409 ? "CALL_BUSY" : "CALL_UNAVAILABLE",
          invite.status === 409 ? "The other person is busy." : "Could not reach the other person.");
        return;
      }
      this.send(socket, { type: "command_ack", requestId: command.requestId, result: { callId: call.callId, status: "ringing", expiresAt: call.expiresAt, calleeId: call.calleeId } });
      return;
    }

    if (!isUuid(command.callId)) {
      this.sendError(socket, command.requestId, "VALIDATION_FAILED", "Call ID is invalid.");
      return;
    }
    const call = await this.state.storage.get<StoredCall>(callKey(command.callId));
    if (!call || call.conversationId !== command.conversationId) {
      this.sendError(socket, command.requestId, "CALL_NOT_FOUND", "This call is no longer available.");
      return;
    }
    const isCaller = identity.userId === call.callerId;
    const isCallee = identity.userId === call.calleeId;
    if (!isCaller && !isCallee) {
      this.sendError(socket, command.requestId, "FORBIDDEN", "You are not a participant in this call.");
      return;
    }

    if (command.type === "call_accept" || command.type === "call_reject") {
      if (!isCallee || call.status !== "ringing") {
        this.sendError(socket, command.requestId, "CALL_STATE_CONFLICT", "This call can no longer be answered.");
        return;
      }
      const action: CallAction = command.type === "call_accept" ? "accepted" : "rejected";
      const updated = await this.state.storage.transaction(async (tx) => {
        const current = await tx.get<StoredCall>(callKey(command.callId));
        if (!current || current.status !== "ringing") return null;
        const next = { ...current, status: action === "accepted" ? "accepted" as const : "rejected" as const, calleeDeviceId: deviceId };
        await tx.put(callKey(command.callId), next);
        if (action === "rejected" && await tx.get<string>(CALL_ACTIVE_KEY) === command.callId) {
          await tx.delete(CALL_ACTIVE_KEY);
        }
        return next;
      });
      if (!updated) {
        this.sendError(socket, command.requestId, "CALL_STATE_CONFLICT", "Another device already answered this call.");
        return;
      }
      if (action === "accepted") {
        this.sendLocal({ event: "call_answered_elsewhere", callId: call.callId, conversationId: call.conversationId, userId: identity.userId, mediaType: call.mediaType }, socket);
      } else {
        this.sendLocal({ event: "call_rejected", callId: call.callId, conversationId: call.conversationId, userId: identity.userId, mediaType: call.mediaType }, socket);
        await this.state.storage.delete(callKey(call.callId));
      }
      const response = await peerGateway(call.callerId).fetch("https://sallam-realtime/call-action", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ callId: call.callId, action, actorId: identity.userId, calleeDeviceId: deviceId }),
      });
      if (!response.ok) {
        this.sendError(socket, command.requestId, "CALL_STATE_CONFLICT", "The other device could not update the call.");
        return;
      }
      this.send(socket, { type: "command_ack", requestId: command.requestId, result: { callId: call.callId, status: action } });
      return;
    }

    if (command.type === "call_cancel" || command.type === "call_end") {
      // Either participant may terminate a call in ringing, connecting or accepted state.
      const action: CallAction = call.status === "accepted" ? "ended" : "cancelled";
      const updated = await this.state.storage.transaction(async (tx) => {
        const current = await tx.get<StoredCall>(callKey(command.callId));
        if (!current) {
          if (await tx.get<string>(CALL_ACTIVE_KEY) === command.callId) await tx.delete(CALL_ACTIVE_KEY);
          return call;
        }
        if (current.callerId !== identity.userId && current.calleeId !== identity.userId) return null;
        await tx.delete(callKey(command.callId));
        if (await tx.get<string>(CALL_ACTIVE_KEY) === command.callId) await tx.delete(CALL_ACTIVE_KEY);
        return current;
      });
      if (!updated) {
        this.sendError(socket, command.requestId, "FORBIDDEN", "You are not a participant in this call.");
        return;
      }
      const peerId = isCaller ? call.calleeId : call.callerId;
      const response = await peerGateway(peerId).fetch("https://sallam-realtime/call-action", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ callId: call.callId, action, actorId: identity.userId }),
      }).catch(() => null);
      this.sendLocal({
        event: action === "cancelled" ? "call_canceled" : "call_ended",
        callId: call.callId, conversationId: call.conversationId, userId: identity.userId, mediaType: call.mediaType,
      });
      this.send(socket, { type: "command_ack", requestId: command.requestId, result: {
        callId: call.callId, status: action, peerNotified: Boolean(response?.ok),
      } });
      return;
    }

    if (command.type === "call_offer" || command.type === "call_answer" || command.type === "call_ice_candidate") {
      if ((command.type === "call_offer" && !isCaller) || (command.type === "call_answer" && !isCallee)) {
        this.sendError(socket, command.requestId, "FORBIDDEN", "Call signaling direction is invalid.");
        return;
      }
      if (call.status !== "accepted" || (isCaller && call.callerDeviceId !== deviceId) ||
          (isCallee && call.calleeDeviceId !== deviceId)) {
        this.sendError(socket, command.requestId, "CALL_STATE_CONFLICT", "This device is not the active call endpoint.");
        return;
      }
      if ((command.type === "call_offer" || command.type === "call_answer") &&
          (typeof command.sdp !== "string" || !command.sdp.trim() || command.sdp.length > 100_000)) {
        this.sendError(socket, command.requestId, "VALIDATION_FAILED", "Session description is invalid.");
        return;
      }
      if (command.type === "call_ice_candidate" &&
          (typeof command.candidate !== "string" || command.candidate.length > 8_000 ||
           (command.sdpMid !== undefined && command.sdpMid !== null && typeof command.sdpMid !== "string") ||
           (command.sdpMLineIndex !== undefined && command.sdpMLineIndex !== null && !Number.isInteger(command.sdpMLineIndex)))) {
        this.sendError(socket, command.requestId, "VALIDATION_FAILED", "ICE candidate is invalid.");
        return;
      }
      const peerId = isCaller ? call.calleeId : call.callerId;
      const peerDeviceId = isCaller ? call.calleeDeviceId : call.callerDeviceId;
      let signal: Record<string, unknown>;
      if (command.type === "call_offer") {
        signal = { event: "call_offer", sdp: command.sdp };
      } else if (command.type === "call_answer") {
        signal = { event: "call_answer", sdp: command.sdp };
      } else {
        signal = {
          event: "call_ice_candidate", candidate: command.candidate,
          sdpMid: command.sdpMid ?? null, sdpMLineIndex: command.sdpMLineIndex ?? null,
        };
      }
      const response = await peerGateway(peerId).fetch("https://sallam-realtime/call-signal", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({
          ...signal, callId: call.callId, conversationId: call.conversationId,
          userId: identity.userId, targetDeviceId: peerDeviceId,
        }),
      });
      if (!response.ok) {
        this.sendError(socket, command.requestId, "CALL_SIGNAL_FAILED", "Could not deliver call signaling.");
        return;
      }
      this.send(socket, { type: "command_ack", requestId: command.requestId, result: { accepted: true } });
    }
  }

  async alarm(): Promise<void> {
    const call = await this.state.storage.transaction(async (tx) => {
      const activeId = await tx.get<string>(CALL_ACTIVE_KEY);
      if (!activeId) return null;
      const current = await tx.get<StoredCall>(CALL_PREFIX + activeId);
      if (!current || current.status !== "ringing" || current.expiresAt > Date.now()) return null;
      await tx.delete(CALL_PREFIX + activeId);
      if (await tx.get<string>(CALL_ACTIVE_KEY) === activeId) await tx.delete(CALL_ACTIVE_KEY);
      return current;
    });
    if (!call) return;
    this.sendLocal({
      event: "call_missed", callId: call.callId, conversationId: call.conversationId,
      userId: call.calleeId, mediaType: call.mediaType,
    });
    const namespace = this.env.SALLAM_REALTIME;
    if (namespace) {
      // This alarm can run on either participant's Durable Object. Notify the
      // opposite account; never self-fetch the current Durable Object.
      const ownId = this.state.id?.toString();
      const callerObjectId = namespace.idFromName(call.callerId).toString();
      const peerId = ownId && ownId === callerObjectId ? call.calleeId : call.callerId;
      await namespace.get(namespace.idFromName(peerId)).fetch("https://sallam-realtime/call-action", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ callId: call.callId, action: "missed", actorId: call.callerId }),
      }).catch(() => undefined);
    }
  }

  private async handleE2EESend(
    socket: WebSocket, identity: SocketIdentity,
    command: Extract<ClientCommand, { type: "send_e2ee_envelopes" }>,
    timing: Record<string, number | string>,
  ): Promise<void> {
    const database = await this.getDatabase();
    if (!database.sendE2EEEnvelopes) throw new Error("E2EE realtime transport is unavailable.");
    const accessKey = this.accessKey(identity.sessionId, command.conversationId);
    const startedAt = performance.now();
    const priorSnapshot = await this.readAccess(accessKey);
    let result: Awaited<ReturnType<NonNullable<GatewayDatabase["sendE2EEEnvelopes"]>>>;
    try {
      const { type: _type, requestId: _requestId, ...envelopePayload } = command;
      result = await database.sendE2EEEnvelopes(identity.userId, identity.sessionId, envelopePayload, {
      deliver: async (envelopes: E2EEPreparedEnvelope[]) => {
        await Promise.all(envelopes.map(async (envelope) => {
          const payload: RealtimeEvent = {
            event: "e2ee_envelope", id: envelope.id, envelopeId: envelope.id,
            messageId: envelope.messageId, conversationId: envelope.conversationId,
            senderUserId: envelope.senderUserId, senderDeviceId: envelope.senderDeviceId,
            senderProtocolDeviceId: envelope.senderProtocolDeviceId, targetDeviceId: envelope.recipientDeviceId,
            protocolVersion: 1, ciphertext: envelope.ciphertext, createdAt: envelope.createdAt.toISOString(),
          };
          if (envelope.recipientUserId === identity.userId) {
            this.sendLocal(payload, undefined, envelope.recipientDeviceId);
          } else {
            // Complete realtime fan-out before acknowledging the sender. Offline
            // recipients still receive the persisted envelope through pending sync.
            await this.relay([envelope.recipientUserId], payload).catch((error) => {
              console.warn("[SALLAM_E2EE] realtime push deferred to pending-envelope sync", String(error));
              return [];
            });
          }
        }));
      },
      retract: async (messageId, userIds) => {
        const failed: RealtimeEvent = { event: "message_failed", conversationId: command.conversationId, messageId };
        this.sendLocal(failed);
        await this.relay(userIds.filter((userId) => userId !== identity.userId), failed);
      },
      schedulePersistence: (task, messageId) => {
        this.state.waitUntil(task.then(async (persisted) => {
          if (persisted.inserted < 1) return;
          const message = await database.loadMessage?.(identity.userId, identity.sessionId, messageId, command.conversationId);
          if (!message) return;
          const event: RealtimeEvent = { event: "message_created", conversationId: command.conversationId, message };
          const snapshot = await this.readAccess(accessKey);
          this.sendLocal(event);
          if (snapshot?.recipientIds.length) await this.relay(snapshot.recipientIds, event);
        }).catch((error) => console.error("[SALLAM_E2EE] realtime background persistence failed", String(error))));
      },
      }, priorSnapshot?.e2ee ?? null);
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (priorSnapshot?.e2ee && code === "E2EE_DEVICE_SET_CHANGED") {
        const { e2ee: _cachedE2EE, ...withoutE2EE } = priorSnapshot;
        await this.writeAccess(accessKey, { ...withoutE2EE, at: 0 });
      }
      throw error;
    }
    if (result.accessSnapshot) {
      await this.writeAccess(accessKey, {
        ...(priorSnapshot?.sender ? { sender: priorSnapshot.sender } : {}),
        recipientIds: [...new Set(result.envelopes.map((item) => item.recipientUserId).filter((id) => id !== identity.userId))],
        at: Date.now(),
        disappearAfterSeconds: result.accessSnapshot.disappearAfterSeconds,
        e2ee: result.accessSnapshot,
      });
    }
    timing.path = priorSnapshot?.e2ee ? "e2ee_access_cache" : "e2ee_access_preflight";
    timing.preflightAndRelayMs = ms(startedAt);
    this.send(socket, {
      type: "command_ack", requestId: command.requestId,
      result: { messageId: result.messageId, accepted: result.accepted, envelopeIds: result.envelopes.map((item) => item.id) },
    });
  }

  private async handleSend(
    socket: WebSocket, identity: SocketIdentity, command: Extract<ClientCommand, { type: "send_message" }>,
    open: () => Promise<GatewayDatabase>, timing: Record<string, number | string>,
  ): Promise<void> {
    const { conversationId, clientMessageId } = command;
    const database = await open();
    const modeCheckStartedAt = performance.now();
    const modeRows = await database.query(
      'SELECT c."encryptionMode" FROM "Conversation" c INNER JOIN "ConversationMember" m ON m."conversationId" = c."id" WHERE c."id" = $1::uuid AND m."userId" = $2::uuid AND m."leftAt" IS NULL LIMIT 1',
      [conversationId, identity.userId],
    );
    timing.modeCheckMs = ms(modeCheckStartedAt);
    if (modeRows[0]?.encryptionMode === "E2EE") {
      this.sendError(socket, command.requestId, "E2EE_REQUIRED", "This conversation requires the encrypted message transport.");
      return;
    }
    const originalText = command.text.trim();
    let text = originalText;
    let translatedFrom: string | null = null;
    let translatedTo: string | null = null;
    if (command.translateTo && isTranslationLanguage(command.translateFrom) && isTranslationLanguage(command.translateTo)) {
      try {
        text = await translateText(this.env.AI, originalText, command.translateFrom, command.translateTo);
        translatedFrom = command.translateFrom;
        translatedTo = command.translateTo;
      } catch (error) {
        console.warn("[SALLAM_TRANSLATION] realtime send fallback to original:", String(error));
        text = originalText;
      }
    }
    const replyToId = command.replyToId ?? null;
    const createdAt = new Date().toISOString();
    const messageId = await deterministicMessageId(identity.userId, clientMessageId);
    const expiryOf = (lifetime: number | null | undefined) =>
      lifetime ? new Date(new Date(createdAt).getTime() + lifetime * 1000).toISOString() : null;
    let lifetime: number | null = null;
    const buildMessage = (sender: RealtimeSender, recipientIds: string[], delivered: string[], replyTo: Record<string, unknown> | null) => ({
      id: messageId, conversationId, senderId: identity.userId, clientMessageId, replyToId, isForwarded: command.isForwarded === true,
      kind: "TEXT", text, originalText: translatedFrom ? originalText : null, translatedFrom, translatedTo, ciphertext: null, encryptionVersion: null, editedAt: null, deletedAt: null,
      expiresAt: expiryOf(lifetime),
      createdAt, updatedAt: createdAt, sender, replyTo, attachments: [],
      receipts: recipientIds.map((userId) => delivered.includes(userId)
        ? { userId, status: "DELIVERED", deliveredAt: createdAt, readAt: null }
        : { userId, status: "SENT", deliveredAt: null, readAt: null }),
    });
    const publish = async (sender: RealtimeSender, recipientIds: string[], replyTo: Record<string, unknown> | null) => {
      const fanoutStartedAt = performance.now();
      const delivered = await this.relay(recipientIds, {
        event: "message_created", conversationId, message: buildMessage(sender, recipientIds, [], replyTo),
      });
      timing.fanoutMs = ms(fanoutStartedAt);
      timing.recipientCount = recipientIds.length;
      timing.deliveredCount = delivered.length;
      const message = buildMessage(sender, recipientIds, delivered, replyTo);
      // Echo to this account's other devices, then confirm to the sending socket.
      this.sendLocal({ event: "message_created", conversationId, message }, socket);
      this.send(socket, { type: "command_ack", requestId: command.requestId, result: { ...message, duplicate: false } });
      return delivered;
    };

    const accessKey = this.accessKey(identity.sessionId, conversationId);
    // Replies need the quoted message from the database, so they are stored first.
    const cachedSnapshot = replyToId ? null : await this.readAccess(accessKey);
    const snapshot = cachedSnapshot?.sender ? cachedSnapshot : null;
    let relayed: string[] | null = null;
    if (snapshot) {
      timing.path = "relay_first";
      lifetime = snapshot.disappearAfterSeconds ?? null;
      relayed = await publish(snapshot.sender!, snapshot.recipientIds, null);
    } else {
      timing.path = "store_first";
    }
    const retract = async (recipientIds: string[]) => {
      const failed: RealtimeEvent = { event: "message_failed", conversationId, messageId, clientMessageId };
      await this.relay(recipientIds, failed);
      this.sendLocal(failed);
      await this.forgetAccess(accessKey);
    };

    let stored;
    const storeStartedAt = performance.now();
    try {
      const database = await open();
      timing.connectMs = ms(storeStartedAt);
      const persistStartedAt = performance.now();
      stored = await persistRealtimeMessage(database.query, {
        sessionId: identity.sessionId, userId: identity.userId, conversationId, messageId,
        clientMessageId, text, originalText: translatedFrom ? originalText : null, translatedFrom, translatedTo, replyToId, createdAt, deliveredUserIds: relayed ?? [], isForwarded: command.isForwarded === true,
      });
      timing.persistQueryMs = ms(persistStartedAt);
      timing.storeMs = ms(storeStartedAt);
    } catch (error) {
      if (snapshot) { timing.outcome = "store_failed"; await retract(snapshot.recipientIds); return; }
      throw error;
    }

    const reject = async (code: string, message: string, closeSocket = false) => {
      timing.outcome = code;
      if (snapshot) await retract(snapshot.recipientIds);
      else this.sendError(socket, command.requestId, code, message);
      if (closeSocket) { try { socket.close(1008, "Session expired"); } catch { /* already closing */ } }
    };
    if (!stored.sender) return reject("UNAUTHORIZED", "Session is no longer active.", true);
    if (!stored.member) return reject("NOT_FOUND", "Conversation not found.");
    if (stored.blocked) return reject("UNAUTHORIZED", "This conversation is unavailable.");
    if (!stored.replyOk) return reject("VALIDATION_FAILED", "Reply target is invalid.");
    if (stored.existingId && stored.existingConversationId !== conversationId) {
      return reject("CONFLICT", "This message ID was already used in another conversation.");
    }
    if (!stored.inserted) {
      // The idempotency key was already stored (a retry). Return the stored message.
      timing.outcome = "duplicate";
      const existingId = stored.existingId ?? messageId;
      if (snapshot && existingId !== messageId) await retract(snapshot.recipientIds);
      const database = await open();
      const existing = await database.loadMessage?.(identity.userId, identity.sessionId, existingId, conversationId);
      if (!existing) return reject("REQUEST_FAILED", "Realtime request failed.");
      if (snapshot) this.sendLocal({ event: "message_created", conversationId, message: existing });
      else this.send(socket, { type: "command_ack", requestId: command.requestId, result: { ...existing, duplicate: true } });
      return;
    }

    await this.writeAccess(accessKey, {
      sender: stored.sender, recipientIds: stored.recipientIds, at: Date.now(), disappearAfterSeconds: stored.disappearAfterSeconds,
      ...(cachedSnapshot?.e2ee ? { e2ee: cachedSnapshot.e2ee } : {}),
    });
    if (stored.inserted && this.env.BOT_RUNTIME_ENABLED === "true" && database.dispatchBotMessage) {
      const dispatch = database.dispatchBotMessage({
        senderId: identity.userId, conversationId, messageId, text,
        createdAt,
      }).catch((error) => console.warn("[SALLAM_BOT] realtime incoming message dispatch failed", String(error)));
      this.state.waitUntil?.(dispatch);
    }
    const relayedLifetime = lifetime;
    lifetime = stored.disappearAfterSeconds;
    if (relayed) {
      // The timer changed since the snapshot: everyone gets the message again with the stored lifetime.
      const corrected = relayedLifetime !== lifetime;
      // Members who joined since the snapshot still receive the stored message.
      const missed = corrected ? stored.recipientIds : stored.recipientIds.filter((userId) => !snapshot!.recipientIds.includes(userId));
      if (missed.length || corrected) {
        const message = buildMessage(stored.sender, stored.recipientIds, relayed, null);
        await this.relay(missed, { event: "message_created", conversationId, message });
        if (corrected) this.sendLocal({ event: "message_created", conversationId, message });
      }
      return;
    }
    const delivered = await publish(stored.sender, stored.recipientIds, stored.reply);
    if (delivered.length) {
      const database = await open();
      await markRealtimeDelivered(database.query, messageId, delivered, createdAt)
        .catch((error) => console.warn("[SALLAM_RT] delivered receipt write failed", String(error)));
    }
  }

  private async handleRead(
    socket: WebSocket, identity: SocketIdentity, command: Extract<ClientCommand, { type: "mark_read" }>,
    open: () => Promise<GatewayDatabase>, timing: Record<string, number | string>,
  ): Promise<void> {
    const { conversationId } = command;
    const readAt = new Date().toISOString();
    const accessKey = this.accessKey(identity.sessionId, conversationId);
    const snapshot = await this.readAccess(accessKey);
    // In a one-to-one chat the other person is the only possible sender, so
    // tell them now; the stored receipt snapshot follows below.
    const early = !!snapshot && snapshot.recipientIds.length === 1;
    if (early) await this.relay(snapshot.recipientIds, { event: "conversation_read", conversationId, userId: identity.userId, readAt });
    timing.path = early ? "relay_first" : "store_first";

    const storeStartedAt = performance.now();
    const database = await open();
    timing.connectMs = ms(storeStartedAt);
    const persistStartedAt = performance.now();
    const stored = await persistRealtimeRead(database.query, {
      sessionId: identity.sessionId, userId: identity.userId, conversationId, readAt,
    });
    timing.persistQueryMs = ms(persistStartedAt);
    timing.storeMs = ms(storeStartedAt);
    if (!stored.sender || !stored.member) {
      await this.forgetAccess(accessKey);
      timing.outcome = stored.sender ? "NOT_FOUND" : "UNAUTHORIZED";
      this.sendError(socket, command.requestId, timing.outcome, stored.sender ? "Conversation not found." : "Session is no longer active.");
      if (!stored.sender) { try { socket.close(1008, "Session expired"); } catch { /* already closing */ } }
      return;
    }
    await this.writeAccess(accessKey, {
      sender: stored.sender, recipientIds: stored.recipientIds, at: Date.now(), disappearAfterSeconds: stored.disappearAfterSeconds,
      ...(snapshot?.e2ee ? { e2ee: snapshot.e2ee } : {}),
    });
    const payload: RealtimeEvent = {
      event: "receipts_updated", conversationId, userId: identity.userId, readAt, receiptUpdates: stored.receiptUpdates,
    };
    this.send(socket, { type: "command_ack", requestId: command.requestId, result: { conversationId, readAt, receiptUpdates: stored.receiptUpdates } });
    this.sendLocal(payload, socket);
    timing.recipientCount = stored.receiptUpdates.length;
    // Only users who sent affected messages need the stored receipt snapshot.
    await this.relay([...new Set(stored.receiptUpdates.map((item) => item.senderId))], payload);
  }

  /**
   * "Typing" and online state never touch the database. They are allowed only
   * for a conversation this session was already confirmed in (a message sent
   * or the chat marked read within the snapshot's lifetime).
   */
  private async handleLive(
    socket: WebSocket, identity: SocketIdentity,
    command: Extract<ClientCommand, { type: "typing" | "watch_presence" }>,
  ): Promise<void> {
    const { conversationId } = command;
    const snapshot = await this.readAccess(this.accessKey(identity.sessionId, conversationId));
    if (!snapshot) {
      this.sendError(socket, command.requestId, "ACCESS_NOT_READY", "Open the conversation first."); return;
    }
    if (command.type === "typing") {
      const typing = command.typing === true;
      await this.relay(snapshot.recipientIds, { event: "typing", conversationId, userId: identity.userId, typing });
      this.send(socket, { type: "command_ack", requestId: command.requestId, result: { typing } });
      return;
    }
    // Online state is shared only inside one-to-one chats.
    const peerId = snapshot.recipientIds.length === 1 ? snapshot.recipientIds[0] : undefined;
    // Hiding your own online state also hides other people's from you.
    const own = await this.state.storage.get<StoredPrivacy>(PRIVACY_KEY);
    const presence = !peerId ? null
      : own?.showOnlineTo === "NOBODY" ? HIDDEN_PRESENCE
      : await this.watchPeer(peerId, identity.userId);
    this.send(socket, {
      type: "command_ack", requestId: command.requestId,
      result: presence && peerId ? { userId: peerId, ...presence } : null,
    });
  }

  private async watchPeer(peerId: string, watcherId: string): Promise<{ online: boolean; lastSeenAt: string | null; hidden?: boolean } | null> {
    const namespace = this.env.SALLAM_REALTIME;
    if (!namespace) return null;
    try {
      const id = namespace.idFromName(peerId);
      if (this.state.id && id.toString() === this.state.id.toString()) return null;
      const response = await namespace.get(id).fetch("https://sallam-realtime/watch", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ watcherId }),
      });
      if (!response.ok) return null;
      const result = await response.json().catch(() => null) as { online?: unknown; lastSeenAt?: unknown; hidden?: unknown } | null;
      if (!result || typeof result.online !== "boolean") return null;
      if (result.hidden === true) return HIDDEN_PRESENCE;
      return { online: result.online, lastSeenAt: typeof result.lastSeenAt === "string" ? result.lastSeenAt : null };
    } catch { return null; }
  }

  private openSockets(except?: WebSocket): WebSocket[] {
    return this.state.getWebSockets().filter((socket) => socket !== except && (socket.readyState === undefined || socket.readyState === 1));
  }

  /** Tells the accounts watching this one that it came online or went offline. */
  private async notifyPresence(userId: string, online: boolean): Promise<void> {
    try {
      const lastSeenAt = online ? null : new Date().toISOString();
      if (lastSeenAt) await this.state.storage.put(LAST_SEEN_KEY, lastSeenAt);
      const watchers = await this.state.storage.list<number>({ prefix: WATCHER_PREFIX, limit: 200 });
      const now = Date.now();
      const live: string[] = [];
      for (const [key, expiresAt] of watchers) {
        const watcherId = key.slice(WATCHER_PREFIX.length);
        if (expiresAt < now || !(await this.maySeeOnline(watcherId))) await this.state.storage.delete(key);
        else live.push(watcherId);
      }
      if (live.length) await this.relay(live, { event: "presence", userId, online, lastSeenAt });
    } catch (error) {
      console.warn("[SALLAM_RT] presence notice failed", String(error));
    }
  }

  /** Whether another account is allowed to see this account's online state. */
  private async maySeeOnline(watcherId: string): Promise<boolean> {
    const privacy = await this.state.storage.get<StoredPrivacy>(PRIVACY_KEY);
    if (!privacy) return true;
    if (privacy.blockedIds.includes(watcherId) || privacy.showOnlineTo === "NOBODY") return false;
    if (privacy.showOnlineTo === "EVERYONE") return true;
    const contacts = (await this.state.storage.get<string[]>(PRIVACY_CONTACTS_KEY)) ?? [];
    return contacts.includes(watcherId);
  }

  /** After a privacy change, people who lost the right to see this account stop seeing it at once. */
  private async dropHiddenWatchers(userId: string): Promise<void> {
    const watchers = await this.state.storage.list<number>({ prefix: WATCHER_PREFIX, limit: 200 });
    const hidden: string[] = [];
    for (const key of watchers.keys()) {
      const watcherId = key.slice(WATCHER_PREFIX.length);
      if (!(await this.maySeeOnline(watcherId))) { hidden.push(watcherId); await this.state.storage.delete(key); }
    }
    if (hidden.length) await this.relay(hidden, { event: "presence", userId, ...HIDDEN_PRESENCE });
  }

  /** Keeps confirmed chat snapshots in step with a changed message lifetime. */
  private async updateLifetime(conversationId: string, disappearAfterSeconds: number | null): Promise<void> {
    const stored = await this.state.storage.list<AccessSnapshot>({ prefix: "access:", limit: 1000 });
    for (const [key, snapshot] of stored) {
      if (!key.endsWith(":" + conversationId)) continue;
      await this.writeAccess(key, { ...snapshot, disappearAfterSeconds });
    }
  }

  private async socketGone(socket: WebSocket): Promise<void> {
    const identity = socket.deserializeAttachment() as SocketIdentity | null;
    if (!identity?.userId || this.openSockets(socket).length !== 0) return;
    await this.notifyPresence(identity.userId, false);
    const namespace = this.env.SALLAM_REALTIME;
    const releaseCall = async (): Promise<StoredCall | null> => {
      const activeId = await this.state.storage.get<string>(CALL_ACTIVE_KEY);
      if (!activeId) return null;
      const current = await this.state.storage.get<StoredCall>(CALL_PREFIX + activeId);
      if (!current || (current.callerId !== identity.userId && current.calleeId !== identity.userId)) return null;
      await this.state.storage.delete(CALL_PREFIX + activeId);
      if (await this.state.storage.get<string>(CALL_ACTIVE_KEY) === activeId) {
        await this.state.storage.delete(CALL_ACTIVE_KEY);
      }
      return current;
    };
    // A WebSocket can close during mobile backgrounding or a transient
    // reconnect. An accepted WebRTC media session is independent of signaling;
    // keep its reservation until an explicit call_end or the 4-hour stale guard.
    const activeId = await this.state.storage.get<string>(CALL_ACTIVE_KEY);
    const activeCall = activeId ? await this.state.storage.get<StoredCall>(CALL_PREFIX + activeId) : null;
    if (activeCall?.status === "accepted") return;
    const call = await releaseCall();
    if (!call) return;
    this.sendLocal({ event: call.status === "ringing" ? "call_canceled" : "call_ended",
      callId: call.callId, conversationId: call.conversationId, userId: identity.userId, mediaType: call.mediaType });
    if (namespace) {
      const peerId = call.callerId === identity.userId ? call.calleeId : call.callerId;
      await namespace.get(namespace.idFromName(peerId)).fetch("https://sallam-realtime/call-action", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ callId: call.callId, action: call.status === "ringing" ? "cancelled" : "ended", actorId: identity.userId }),
      }).catch(() => undefined);
    }
  }

  private accessKey(sessionId: string, conversationId: string): string {
    return `access:${sessionId}:${conversationId}`;
  }

  private async readAccess(key: string): Promise<AccessSnapshot | null> {
    // The in-memory copy is lost when the object hibernates; storage keeps it.
    const snapshot = this.access.get(key) ?? await this.state.storage.get<AccessSnapshot>(key) ?? null;
    if (!snapshot || Date.now() - snapshot.at > ACCESS_TTL_MS) return null;
    this.access.set(key, snapshot);
    return snapshot;
  }

  private async writeAccess(key: string, snapshot: AccessSnapshot): Promise<void> {
    this.access.set(key, snapshot);
    await this.state.storage.put(key, snapshot);
  }

  private async forgetAccess(key: string): Promise<void> {
    this.access.delete(key);
    await this.state.storage.delete(key);
  }

  /** Sends a frame to this account's open sockets; returns how many accepted it. */
  private sendLocal(payload: RealtimeEvent, except?: WebSocket, targetDeviceId?: string): number {
    const frame = JSON.stringify(payload);
    let delivered = 0;
    for (const socket of this.state.getWebSockets()) {
      if (socket === except) continue;
      if (targetDeviceId) {
        const identity = socket.deserializeAttachment() as SocketIdentity | null;
        if (identity?.deviceId !== targetDeviceId) continue;
      }
      try { socket.send(frame); delivered += 1; }
      catch { try { socket.close(1011, "Delivery failed"); } catch { /* already closed */ } }
    }
    return delivered;
  }

  /**
   * Relays an event to other accounts' gateways and returns the accounts that
   * had at least one open socket. This object's own account is never called
   * through its namespace stub: that would wait behind the running event.
   */
  private async relay(userIds: string[], payload: RealtimeEvent): Promise<string[]> {
    const namespace = this.env.SALLAM_REALTIME;
    if (!namespace) return [];
    const own = this.state.id?.toString();
    const body = JSON.stringify(payload);
    const results = await Promise.all([...new Set(userIds)].map(async (userId) => {
      try {
        const id = namespace.idFromName(userId);
        if (own && id.toString() === own) return null;
        const response = await namespace.get(id).fetch("https://sallam-realtime/broadcast", {
          method: "POST", headers: { "content-type": "application/json" }, body,
        });
        if (!response.ok) return null;
        const result = await response.json().catch(() => null) as { delivered?: number } | null;
        return result?.delivered ? userId : null;
      } catch { return null; }
    }));
    return results.filter((userId): userId is string => userId !== null);
  }

  private send(socket: WebSocket, frame: Record<string, unknown>): void {
    try { socket.send(JSON.stringify(frame)); } catch { /* socket is closing */ }
  }

  private sendError(socket: WebSocket, requestId: string, code: string, message: string): void {
    this.send(socket, { type: "command_error", requestId, error: { code, message } });
  }

  async webSocketClose(socket: WebSocket, _code: number, _reason: string, _wasClean: boolean): Promise<void> {
    await this.socketGone(socket);
  }
  async webSocketError(socket: WebSocket): Promise<void> {
    try { socket.close(1011, "WebSocket error"); } catch { /* already closed */ }
    await this.socketGone(socket);
  }
}
