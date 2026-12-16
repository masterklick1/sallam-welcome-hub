type RealtimeEvent =
  | { event: "message_created" | "message_updated"; conversationId: string; message: Record<string, unknown> }
  | { event: "receipts_updated"; conversationId: string; userId: string; readAt: string; receiptUpdates: Array<{ messageId: string; senderId: string; receipts: Array<{ userId: string; status: string; deliveredAt: string | null; readAt: string | null }> }> };

export class SallamUserGateway {
  constructor(private readonly state: DurableObjectState) {}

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
        try {
          socket.send(frame);
          delivered += 1;
        } catch {
          try { socket.close(1011, "Delivery failed"); } catch { /* already closed */ }
        }
      }
      return Response.json({ delivered });
    }

    if (request.method === "GET" && url.pathname === "/connect" && request.headers.get("upgrade")?.toLowerCase() === "websocket") {
      const nonce = request.headers.get("x-sallam-ticket-nonce");
      if (!nonce || nonce.length > 128) return new Response("Invalid ticket nonce", { status: 401 });
      const key = "used-ticket:" + nonce;
      // Claim the one-time nonce atomically so simultaneous handshake attempts
      // cannot both pass the replay check.
      const claimed = await this.state.storage.transaction(async (transaction) => {
        if (await transaction.get<number>(key) !== undefined) return false;
        await transaction.put(key, Date.now());
        return true;
      });
      if (!claimed) return new Response("Ticket already used", { status: 409 });
      const usedTickets = await this.state.storage.list<number>({ prefix: "used-ticket:", limit: 500 });
      const cutoff = Date.now() - 120_000;
      for (const [storedKey, usedAt] of usedTickets) {
        if (usedAt < cutoff) await this.state.storage.delete(storedKey);
      }

      const pair = new WebSocketPair();
      const client = pair[0];
      const server = pair[1];
      this.state.acceptWebSocket(server);
      return new Response(null, { status: 101, webSocket: client });
    }

    return new Response("Not found", { status: 404 });
  }

  webSocketMessage(socket: WebSocket, message: string | ArrayBuffer): void {
    if (message === "ping") {
      try { socket.send("pong"); } catch { /* socket is closing */ }
    }
  }

  webSocketClose(_socket: WebSocket, _code: number, _reason: string, _wasClean: boolean): void {
    // Cloudflare removes closed sockets from the active WebSocket set.
  }

  webSocketError(socket: WebSocket): void {
    try { socket.close(1011, "WebSocket error"); } catch { /* already closed */ }
  }
}
