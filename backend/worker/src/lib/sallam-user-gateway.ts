import { createDatabase } from "./database";
import { ChatService } from "./chat-service";

type GatewayEnv = {
  DATABASE_URL?: string;
  SALLAM_REALTIME?: DurableObjectNamespace;
};

type SocketIdentity = { userId: string; sessionId: string };
type RealtimeEvent =
  | { event: "message_created" | "message_updated"; conversationId: string; message: Record<string, unknown> }
  | { event: "receipts_updated"; conversationId: string; userId: string; readAt: string; receiptUpdates: Array<{ messageId: string; senderId: string; receipts: Array<{ userId: string; status: string; deliveredAt: string | null; readAt: string | null }> }> };

type ClientCommand =
  | { type: "send_message"; requestId: string; conversationId: string; clientMessageId: string; text: string; replyToId?: string }
  | { type: "mark_read"; requestId: string; conversationId: string };

export class SallamUserGateway {
  constructor(private readonly state: DurableObjectState, private readonly env: GatewayEnv = {}) {}

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === "POST" && url.pathname === "/broadcast") {
      const payload = await request.json().catch(() => null) as RealtimeEvent | null;
      if (!payload || !["message_created", "message_updated", "receipts_updated"].includes(payload.event) || typeof payload.conversationId !== "string") {
        return new Response("Invalid realtime event", { status: 400 });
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
      const frame = JSON.stringify(payload);
      let delivered = 0;
      for (const socket of this.state.getWebSockets()) {
        try { socket.send(frame); delivered += 1; }
        catch { try { socket.close(1011, "Delivery failed"); } catch { /* already closed */ } }
      }
      return Response.json({ delivered });
    }

    if (request.method === "GET" && url.pathname === "/connect" && request.headers.get("upgrade")?.toLowerCase() === "websocket") {
      const nonce = request.headers.get("x-sallam-ticket-nonce");
      const userId = request.headers.get("x-sallam-user-id");
      const sessionId = request.headers.get("x-sallam-session-id");
      if (!nonce || nonce.length > 128 || !userId || userId.length > 64 || !sessionId || sessionId.length > 64) {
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

      const pair = new WebSocketPair();
      const client = pair[0];
      const server = pair[1];
      this.state.acceptWebSocket(server);
      server.serializeAttachment({ userId, sessionId } satisfies SocketIdentity);
      return new Response(null, { status: 101, webSocket: client });
    }
    return new Response("Not found", { status: 404 });
  }

  async webSocketMessage(socket: WebSocket, raw: string | ArrayBuffer): Promise<void> {
    if (raw === "ping") { try { socket.send("pong"); } catch { /* closing */ } return; }
    if (typeof raw !== "string" || raw.length > 16_384) {
      this.sendError(socket, "", "INVALID_FRAME", "Realtime frame is invalid."); return;
    }
    let command: ClientCommand;
    try { command = JSON.parse(raw) as ClientCommand; }
    catch { this.sendError(socket, "", "INVALID_FRAME", "Realtime frame is invalid."); return; }
    if (!command || typeof command !== "object" ||
      !["send_message", "mark_read"].includes(command.type) ||
      typeof command.requestId !== "string" || !/^[a-zA-Z0-9._:-]{8,128}$/.test(command.requestId) ||
      typeof command.conversationId !== "string" || command.conversationId.length > 64) {
      this.sendError(socket, typeof command?.requestId === "string" ? command.requestId : "", "VALIDATION_FAILED", "Realtime command is invalid."); return;
    }
    const identity = socket.deserializeAttachment() as SocketIdentity | null;
    if (!identity?.userId || !identity.sessionId) {
      this.sendError(socket, command.requestId, "UNAUTHORIZED", "Realtime session is missing."); return;
    }

    const eventStartedAt = performance.now();
    const timing: Record<string, number | string> = { operation: command.type, outcome: "ok" };
    const prismaStartedAt = performance.now();
    const prisma = createDatabase(this.env as Parameters<typeof createDatabase>[0]);
    timing.clientCreateMs = Math.round((performance.now() - prismaStartedAt) * 10) / 10;
    try {
      const sessionStartedAt = performance.now();
      const activeSession = await prisma.session.findFirst({
        where: { id: identity.sessionId, userId: identity.userId, revokedAt: null, expiresAt: { gt: new Date() }, user: { is: { isActive: true } } },
        select: {
          id: true,
          user: { select: { id: true, username: true, displayName: true, sallamGoNumber: true, avatarKey: true } },
        },
      });
      timing.sessionLookupMs = Math.round((performance.now() - sessionStartedAt) * 10) / 10;
      if (!activeSession) {
        timing.outcome = "inactive_session";
        this.sendError(socket, command.requestId, "UNAUTHORIZED", "Session is no longer active.");
        try { socket.close(1008, "Session expired"); } catch { /* already closing */ }
        return;
      }
      const service = new ChatService(prisma, identity.userId, identity.sessionId);
      if (command.type === "send_message") {
        if (typeof command.clientMessageId !== "string" || !/^[a-zA-Z0-9._:-]{8,128}$/.test(command.clientMessageId) ||
          typeof command.text !== "string" || !command.text.trim() || command.text.length > 4000 ||
          (command.replyToId !== undefined && (typeof command.replyToId !== "string" || command.replyToId.length > 64))) {
          this.sendError(socket, command.requestId, "VALIDATION_FAILED", "Text message details are invalid."); return;
        }
        const writeStartedAt = performance.now();
        const message = await service.sendMessage({
          conversationId: command.conversationId,
          clientMessageId: command.clientMessageId,
          text: command.text,
          kind: "TEXT",
          ...(command.replyToId ? { replyToId: command.replyToId } : {}),
        }, { sender: activeSession.user });
        timing.messageWriteMs = Math.round((performance.now() - writeStartedAt) * 10) / 10;
        // The message is already committed by ChatService. Acknowledge the sender
        // immediately; recipient fan-out must not delay the sender's UI.
        const ackStartedAt = performance.now();
        socket.send(JSON.stringify({ type: "command_ack", requestId: command.requestId, result: message }));
        timing.ackSendMs = Math.round((performance.now() - ackStartedAt) * 10) / 10;
        const receiptUserIds = Array.isArray((message as { receipts?: unknown }).receipts)
          ? (message as { receipts: Array<{ userId?: unknown }> }).receipts
            .map((receipt) => typeof receipt.userId === "string" ? receipt.userId : "")
            .filter(Boolean)
          : [];
        const payload: RealtimeEvent = { event: "message_created", conversationId: command.conversationId, message: message as unknown as Record<string, unknown> };
        // The persisted receipt rows already identify every active recipient;
        // avoid a second participant lookup after the message transaction.
        timing.recipientCount = receiptUserIds.length;
        const fanoutStartedAt = performance.now();
        await this.broadcastToUsers([...receiptUserIds, identity.userId], payload, identity.userId);
        timing.fanoutMs = Math.round((performance.now() - fanoutStartedAt) * 10) / 10;
      } else {
        const writeStartedAt = performance.now();
        const result = await service.markRead({ conversationId: command.conversationId });
        timing.messageWriteMs = Math.round((performance.now() - writeStartedAt) * 10) / 10;
        const payload: RealtimeEvent = {
          event: "receipts_updated",
          conversationId: command.conversationId,
          userId: identity.userId,
          readAt: result.readAt,
          receiptUpdates: result.receiptUpdates.map((item) => ({
            ...item,
            receipts: item.receipts.map((receipt) => ({
              ...receipt,
              deliveredAt: receipt.deliveredAt?.toISOString() ?? null,
              readAt: receipt.readAt?.toISOString() ?? null,
            })),
          })),
        };
        // Only users who sent affected messages need this receipt update.
        // Their IDs are already present in the read-result snapshot.
        const recipientIds = [...new Set(result.receiptUpdates.map((item) => item.senderId))];
        // Persisted read state is authoritative; return its ACK before remote fan-out.
        const ackStartedAt = performance.now();
        socket.send(JSON.stringify({ type: "command_ack", requestId: command.requestId, result }));
        timing.ackSendMs = Math.round((performance.now() - ackStartedAt) * 10) / 10;
        timing.recipientCount = recipientIds.length;
        const fanoutStartedAt = performance.now();
        await this.broadcastToUsers([...recipientIds, identity.userId], payload, identity.userId);
        timing.fanoutMs = Math.round((performance.now() - fanoutStartedAt) * 10) / 10;
      }
    } catch (error) {
      const candidate = error as { status?: number; code?: string; message?: string };
      timing.outcome = candidate.code || "request_failed";
      this.sendError(socket, command.requestId, candidate.code || "REQUEST_FAILED",
        candidate.status && candidate.status < 500 ? candidate.message || "Request failed." : "Realtime request failed.");
    } finally {
      const disconnectStartedAt = performance.now();
      await prisma.$disconnect().catch(() => undefined);
      timing.disconnectMs = Math.round((performance.now() - disconnectStartedAt) * 10) / 10;
      timing.totalMs = Math.round((performance.now() - eventStartedAt) * 10) / 10;
      console.log("[SALLAM_RT_TIMING]", JSON.stringify(timing));
    }
  }

  private async broadcastToUsers(userIds: string[], payload: RealtimeEvent, localUserId: string): Promise<void> {
    const uniqueUsers = [...new Set(userIds)];
    // Deliver to this user's other devices directly. Calling this Durable Object
    // through its own namespace stub while a socket event is running can block
    // behind the current input gate.
    if (uniqueUsers.includes(localUserId)) {
      const frame = JSON.stringify(payload);
      for (const socket of this.state.getWebSockets()) {
        try { socket.send(frame); } catch { try { socket.close(1011, "Delivery failed"); } catch { /* closing */ } }
      }
    }
    if (!this.env.SALLAM_REALTIME) return;
    await Promise.allSettled(uniqueUsers.filter((userId) => userId !== localUserId).map(async (userId) => {
      const id = this.env.SALLAM_REALTIME!.idFromName(userId);
      await this.env.SALLAM_REALTIME!.get(id).fetch("https://sallam-realtime/broadcast", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload),
      });
    }));
  }

  private sendError(socket: WebSocket, requestId: string, code: string, message: string): void {
    try { socket.send(JSON.stringify({ type: "command_error", requestId, error: { code, message } })); }
    catch { /* socket is closing */ }
  }

  webSocketClose(_socket: WebSocket, _code: number, _reason: string, _wasClean: boolean): void {}
  webSocketError(socket: WebSocket): void {
    try { socket.close(1011, "WebSocket error"); } catch { /* already closed */ }
  }
}
