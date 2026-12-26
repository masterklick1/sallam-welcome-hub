import { describe, expect, it, vi } from "vitest";
import { SallamUserGateway } from "./sallam-user-gateway";

describe("SallamUserGateway realtime payload fan-out", () => {
  it("forwards the complete committed message payload to connected user sockets", async () => {
    const send = vi.fn();
    const socket = { send, close: vi.fn() } as unknown as WebSocket;
    const state = { getWebSockets: () => [socket] } as unknown as DurableObjectState;
    const gateway = new SallamUserGateway(state);
    const payload = {
      event: "message_created",
      conversationId: "conversation-1",
      message: {
        id: "message-1",
        conversationId: "conversation-1",
        senderId: "user-1",
        text: "Hello",
        sender: { id: "user-1", username: "alice", displayName: "Alice" },
        receipts: [{ userId: "user-2", status: "SENT" }],
      },
    };

    const response = await gateway.fetch(new Request("https://sallam-realtime/broadcast", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    }));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ delivered: 1 });
    expect(socket.send).toHaveBeenCalledOnce();
    expect(JSON.parse(send.mock.calls[0]![0] as string)).toEqual(payload);
  });

  it("forwards conversation updates when disappearAfterSeconds is omitted", async () => {
    const send = vi.fn();
    const socket = { send, close: vi.fn() } as unknown as WebSocket;
    const state = { getWebSockets: () => [socket] } as unknown as DurableObjectState;
    const gateway = new SallamUserGateway(state);
    const payload = {
      event: "conversation_updated",
      conversationId: "00000000-0000-4000-8000-0000000000c1",
      encryptionMode: "E2EE",
    };

    const response = await gateway.fetch(new Request("https://sallam-realtime/broadcast", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    }));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ delivered: 1 });
    expect(send).toHaveBeenCalledOnce();
    expect(JSON.parse(send.mock.calls[0]![0] as string)).toEqual(payload);
  });

  it("forwards receipt snapshots without reducing them to a conversation ping", async () => {
    const send = vi.fn();
    const socket = { send, close: vi.fn() } as unknown as WebSocket;
    const state = { getWebSockets: () => [socket] } as unknown as DurableObjectState;
    const gateway = new SallamUserGateway(state);
    const payload = {
      event: "receipts_updated",
      conversationId: "conversation-1",
      userId: "user-2",
      readAt: "2026-12-16T04:00:00.000Z",
      receiptUpdates: [{
        messageId: "message-1",
        receipts: [{ userId: "user-2", status: "READ", readAt: "2026-12-16T04:00:00.000Z" }],
      }],
    };

    const response = await gateway.fetch(new Request("https://sallam-realtime/broadcast", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    }));

    expect(response.status).toBe(200);
    expect(socket.send).toHaveBeenCalledOnce();
    expect(JSON.parse(send.mock.calls[0]![0] as string)).toEqual(payload);
  });

  it("rejects a message payload for a different conversation", async () => {
    const state = { getWebSockets: () => [] } as unknown as DurableObjectState;
    const gateway = new SallamUserGateway(state);
    const response = await gateway.fetch(new Request("https://sallam-realtime/broadcast", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        event: "message_created",
        conversationId: "conversation-1",
        message: { id: "message-1", conversationId: "conversation-2", senderId: "user-1" },
      }),
    }));

    expect(response.status).toBe(400);
  });
});


describe("SallamUserGateway duplex commands", () => {
  it("rejects commands when the socket has no authenticated session identity", async () => {
    const send = vi.fn();
    const socket = {
      send,
      deserializeAttachment: () => null,
      close: vi.fn(),
    } as unknown as WebSocket;
    const state = { getWebSockets: () => [socket] } as unknown as DurableObjectState;
    const gateway = new SallamUserGateway(state);

    await gateway.webSocketMessage(socket, JSON.stringify({
      type: "mark_read",
      requestId: "request-12345678",
      conversationId: "00000000-0000-4000-8000-0000000000c1",
    }));

    expect(send).toHaveBeenCalledOnce();
    expect(JSON.parse(send.mock.calls[0]![0] as string)).toMatchObject({
      type: "command_error",
      requestId: "request-12345678",
      error: { code: "UNAUTHORIZED" },
    });
  });

  it("rejects oversized inbound websocket frames before parsing or database access", async () => {
    const send = vi.fn();
    const socket = { send, close: vi.fn() } as unknown as WebSocket;
    const state = { getWebSockets: () => [socket] } as unknown as DurableObjectState;
    const gateway = new SallamUserGateway(state);

    await gateway.webSocketMessage(socket, "x".repeat(16_385));

    expect(send).toHaveBeenCalledOnce();
    expect(JSON.parse(send.mock.calls[0]![0] as string)).toMatchObject({
      type: "command_error",
      error: { code: "INVALID_FRAME" },
    });
  });
});


describe("SallamUserGateway encrypted device delivery", () => {
  it("delivers an encrypted envelope only to the matching authenticated device socket", async () => {
    const targetSend = vi.fn();
    const otherSend = vi.fn();
    const target = {
      send: targetSend,
      close: vi.fn(),
      deserializeAttachment: () => ({
        userId: "00000000-0000-4000-8000-0000000000b1",
        sessionId: "00000000-0000-4000-8000-0000000000b2",
        deviceId: "00000000-0000-4000-8000-0000000000d1",
      }),
    } as unknown as WebSocket;
    const other = {
      send: otherSend,
      close: vi.fn(),
      deserializeAttachment: () => ({
        userId: "00000000-0000-4000-8000-0000000000b1",
        sessionId: "00000000-0000-4000-8000-0000000000b3",
        deviceId: "00000000-0000-4000-8000-0000000000d2",
      }),
    } as unknown as WebSocket;
    const state = { getWebSockets: () => [target, other] } as unknown as DurableObjectState;
    const gateway = new SallamUserGateway(state);
    const payload = {
      event: "e2ee_envelope",
      envelopeId: "00000000-0000-4000-8000-0000000000e1",
      conversationId: "00000000-0000-4000-8000-0000000000c1",
      senderUserId: "00000000-0000-4000-8000-0000000000a1",
      senderDeviceId: "00000000-0000-4000-8000-0000000000a2",
      senderProtocolDeviceId: 3,
      targetDeviceId: "00000000-0000-4000-8000-0000000000d1",
      protocolVersion: 1,
      ciphertext: "A".repeat(32),
      createdAt: "2026-12-22T08:00:00.000Z",
    };

    const response = await gateway.fetch(new Request("https://sallam-realtime/broadcast", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    }));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ delivered: 1 });
    expect(targetSend).toHaveBeenCalledOnce();
    expect(JSON.parse(targetSend.mock.calls[0]![0] as string)).toEqual(payload);
    expect(otherSend).not.toHaveBeenCalled();
  });

  it("rejects malformed encrypted envelope broadcasts", async () => {
    const gateway = new SallamUserGateway({ getWebSockets: () => [] } as unknown as DurableObjectState);
    const response = await gateway.fetch(new Request("https://sallam-realtime/broadcast", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ event: "e2ee_envelope", targetDeviceId: "not-a-device" }),
    }));
    expect(response.status).toBe(400);
  });
});


describe("SallamUserGateway database connection reuse", () => {
  it("reuses one database pool across successive WebSocket commands", async () => {
    const userId = "00000000-0000-4000-8000-0000000000a1";
    const sessionId = "00000000-0000-4000-8000-0000000000a2";
    const conversationId = "00000000-0000-4000-8000-0000000000a3";
    const send = vi.fn();
    const socket = {
      send,
      close: vi.fn(),
      deserializeAttachment: () => ({ userId, sessionId }),
    } as unknown as WebSocket;
    const storage = {
      get: vi.fn(async () => undefined),
      put: vi.fn(async () => undefined),
      delete: vi.fn(async () => undefined),
    };
    const state = {
      getWebSockets: () => [socket],
      storage,
    } as unknown as DurableObjectState;

    const query = vi.fn(async (sql: string) => {
      if (sql.includes('SELECT c."encryptionMode"')) return [{ encryptionMode: "PLAINTEXT" }];
      return [{
        sender: { id: userId, username: "alice", displayName: "Alice", sallamGoNumber: null, avatarKey: null },
        member: true,
        blocked: false,
        replyOk: true,
        existingId: null,
        existingConversationId: null,
        inserted: true,
        recipients: [],
        disappearAfterSeconds: null,
      }];
    });
    const close = vi.fn(async () => undefined);
    const openDatabase = vi.fn(async () => ({ query, close }));
    const gateway = new SallamUserGateway(state, {}, openDatabase);

    for (const suffix of ["0001", "0002"]) {
      await gateway.webSocketMessage(socket, JSON.stringify({
        type: "send_message",
        requestId: `request-${suffix}`,
        conversationId,
        clientMessageId: `client-message-${suffix}`,
        text: "Hello",
      }));
    }

    expect(openDatabase).toHaveBeenCalledOnce();
    expect(query).toHaveBeenCalledTimes(4);
    expect(close).not.toHaveBeenCalled();
    expect(send.mock.calls.map(([frame]) => JSON.parse(frame as string).type)).toEqual([
      "command_ack",
      "command_ack",
    ]);
  });
});


describe("SallamUserGateway E2EE fast path", () => {
  it("strips WebSocket protocol fields and waits for realtime envelope relay before ACK", async () => {
    const userId = "00000000-0000-4000-8000-0000000000a1";
    const sessionId = "00000000-0000-4000-8000-0000000000a2";
    const conversationId = "00000000-0000-4000-8000-0000000000c1";
    const recipientUserId = "00000000-0000-4000-8000-0000000000b1";
    const recipientDeviceId = "00000000-0000-4000-8000-0000000000b2";
    const send = vi.fn();
    const socket = {
      send,
      close: vi.fn(),
      deserializeAttachment: () => ({ userId, sessionId }),
    } as unknown as WebSocket;

    let releaseBroadcast!: () => void;
    const broadcastGate = new Promise<void>((resolve) => { releaseBroadcast = resolve; });
    const namespace = {
      idFromName: (id: string) => ({ toString: () => `gateway:${id}` }),
      get: () => ({
        fetch: async () => {
          await broadcastGate;
          return Response.json({ delivered: 1 });
        },
      }),
    };
    const storage = {
      get: vi.fn(async () => undefined),
      put: vi.fn(async () => undefined),
      delete: vi.fn(async () => undefined),
    };
    const state = {
      id: { toString: () => "gateway:sender" },
      getWebSockets: () => [socket],
      storage,
    } as unknown as DurableObjectState;

    let receivedPayload: unknown;
    let markPayloadReceived!: () => void;
    const payloadReceived = new Promise<void>((resolve) => { markPayloadReceived = resolve; });
    const envelope = {
      id: "00000000-0000-4000-8000-0000000000e1",
      messageId: "00000000-0000-4000-8000-0000000000e2",
      conversationId,
      senderUserId: userId,
      senderDeviceId: "00000000-0000-4000-8000-0000000000a3",
      senderProtocolDeviceId: 3,
      recipientUserId,
      recipientDeviceId,
      protocolVersion: 1,
      ciphertext: "A".repeat(32),
      createdAt: new Date("2026-12-24T07:00:00.000Z"),
    };
    const database = {
      sendE2EEEnvelopes: async (_userId: string, _sessionId: string, value: unknown, hooks: {
        deliver: (items: typeof envelope[]) => Promise<void>;
      }) => {
        receivedPayload = value;
        markPayloadReceived();
        await hooks.deliver([envelope]);
        return { messageId: envelope.messageId, accepted: 1, inserted: 1, envelopes: [envelope] };
      },
    };
    const gateway = new SallamUserGateway(state, { SALLAM_REALTIME: namespace as unknown as DurableObjectNamespace }, async () => database as never);

    const commandPromise = gateway.webSocketMessage(socket, JSON.stringify({
      type: "send_e2ee_envelopes",
      requestId: "request-12345678",
      conversationId,
      clientEnvelopeId: "client-envelope-12345678",
      protocolVersion: 1,
      envelopes: [{ recipientDeviceId, ciphertext: "A".repeat(32) }],
    }));

    await payloadReceived;
    expect(send).not.toHaveBeenCalled();
    expect(receivedPayload).toEqual({
      conversationId,
      clientEnvelopeId: "client-envelope-12345678",
      protocolVersion: 1,
      envelopes: [{ recipientDeviceId, ciphertext: "A".repeat(32) }],
    });

    releaseBroadcast();
    await commandPromise;
    expect(send).toHaveBeenCalledOnce();
    expect(JSON.parse(send.mock.calls[0]![0] as string)).toMatchObject({
      type: "command_ack",
      requestId: "request-12345678",
      result: { messageId: envelope.messageId, accepted: 1 },
    });
  });
});


describe("SallamUserGateway bot update dispatch", () => {
  it("dispatches a newly stored human message to bot runtime without blocking the chat ACK", async () => {
    const userId = "00000000-0000-4000-8000-0000000000a1";
    const sessionId = "00000000-0000-4000-8000-0000000000a2";
    const conversationId = "00000000-0000-4000-8000-0000000000a3";
    const send = vi.fn();
    const tasks: Promise<unknown>[] = [];
    const socket = {
      send,
      close: vi.fn(),
      deserializeAttachment: () => ({ userId, sessionId }),
    } as unknown as WebSocket;
    const storage = {
      get: vi.fn(async () => undefined),
      put: vi.fn(async () => undefined),
      delete: vi.fn(async () => undefined),
    };
    const state = {
      getWebSockets: () => [socket],
      storage,
      waitUntil: vi.fn((task: Promise<unknown>) => { tasks.push(task); }),
    } as unknown as DurableObjectState;
    const query = vi.fn(async (sql: string) => {
      if (sql.includes('SELECT c."encryptionMode"')) return [{ encryptionMode: "PLAINTEXT" }];
      return [{
        sender: { id: userId, username: "alice", displayName: "Alice", sallamGoNumber: null, avatarKey: null },
        member: true,
        blocked: false,
        replyOk: true,
        existingId: null,
        existingConversationId: null,
        inserted: true,
        recipients: [],
        disappearAfterSeconds: null,
      }];
    });
    const dispatchBotMessage = vi.fn().mockResolvedValue(undefined);
    const gateway = new SallamUserGateway(
      state,
      { BOT_RUNTIME_ENABLED: "true" },
      async () => ({ query, dispatchBotMessage }),
    );

    await gateway.webSocketMessage(socket, JSON.stringify({
      type: "send_message",
      requestId: "request-bot-0001",
      conversationId,
      clientMessageId: "client-bot-0001",
      text: "Hello bot",
    }));

    expect(send.mock.calls.map(([frame]) => JSON.parse(frame as string).type)).toContain("command_ack");
    expect(dispatchBotMessage).toHaveBeenCalledWith({
      senderId: userId,
      conversationId,
      messageId: expect.any(String),
      text: "Hello bot",
      createdAt: expect.any(String),
    });
    expect(state.waitUntil).toHaveBeenCalledOnce();
    await Promise.all(tasks);
  });

  it("does not dispatch bot updates when runtime is disabled", async () => {
    const userId = "00000000-0000-4000-8000-0000000000a1";
    const sessionId = "00000000-0000-4000-8000-0000000000a2";
    const conversationId = "00000000-0000-4000-8000-0000000000a3";
    const socket = {
      send: vi.fn(),
      close: vi.fn(),
      deserializeAttachment: () => ({ userId, sessionId }),
    } as unknown as WebSocket;
    const state = {
      getWebSockets: () => [socket],
      storage: { get: vi.fn(async () => undefined), put: vi.fn(async () => undefined), delete: vi.fn(async () => undefined) },
      waitUntil: vi.fn(),
    } as unknown as DurableObjectState;
    const query = vi.fn(async (sql: string) => sql.includes('SELECT c."encryptionMode"')
      ? [{ encryptionMode: "PLAINTEXT" }]
      : [{
          sender: { id: userId, username: "alice", displayName: "Alice", sallamGoNumber: null, avatarKey: null },
          member: true, blocked: false, replyOk: true, existingId: null,
          existingConversationId: null, inserted: true, recipients: [], disappearAfterSeconds: null,
        }]);
    const dispatchBotMessage = vi.fn().mockResolvedValue(undefined);
    const gateway = new SallamUserGateway(state, {}, async () => ({ query, dispatchBotMessage }));

    await gateway.webSocketMessage(socket, JSON.stringify({
      type: "send_message", requestId: "request-bot-0002", conversationId,
      clientMessageId: "client-bot-0002", text: "Hello",
    }));

    expect(dispatchBotMessage).not.toHaveBeenCalled();
    expect(state.waitUntil).not.toHaveBeenCalled();
  });
});
