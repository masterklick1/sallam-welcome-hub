import { describe, expect, it, vi } from "vitest";
import { SallamUserGateway } from "./sallam-user-gateway";

const userA = "00000000-0000-4000-8000-0000000000a1";
const userB = "00000000-0000-4000-8000-0000000000b1";
const sessionA = "00000000-0000-4000-8000-0000000000a2";
const deviceA = "00000000-0000-4000-8000-0000000000a3";
const deviceB = "00000000-0000-4000-8000-0000000000b3";
const conversationId = "00000000-0000-4000-8000-0000000000c1";
const callId = "00000000-0000-4000-8000-0000000000d1";

function memoryStorage(seed: Record<string, unknown> = {}) {
  const values = new Map<string, unknown>(Object.entries(seed));
  const storage: Record<string, any> = {
    get: vi.fn(async (key: string) => values.get(key)),
    put: vi.fn(async (key: string, value: unknown) => { values.set(key, value); }),
    delete: vi.fn(async (key: string) => values.delete(key)),
    list: vi.fn(async () => new Map()),
    setAlarm: vi.fn(async () => undefined),
    transaction: vi.fn(async (callback: (tx: any) => Promise<unknown>) => callback(storage)),
  };
  return { storage, values };
}

function makeSocket(userId = userA, sessionId = sessionA, deviceId = deviceA) {
  const send = vi.fn();
  const socket = {
    send,
    close: vi.fn(),
    deserializeAttachment: () => ({ userId, sessionId, deviceId }),
  } as unknown as WebSocket;
  return { socket, send };
}

describe("SALLAM call signaling Durable Object", () => {
  it("creates an outgoing call from the in-memory direct-chat access snapshot and schedules the 40-second alarm", async () => {
    const accessKey = `access:${sessionA}:${conversationId}`;
    const { storage } = memoryStorage({
      [accessKey]: { recipientIds: [userB], at: Date.now(), directConversationId: conversationId },
    });
    const { socket, send } = makeSocket();
    const peerFetch = vi.fn(async (_input: RequestInfo | URL) => Response.json({ accepted: true }));
    const namespace = {
      idFromName: (name: string) => ({ toString: () => name }),
      get: () => ({ fetch: peerFetch }),
    } as unknown as DurableObjectNamespace;
    const state = {
      id: { toString: () => userA },
      storage,
      getWebSockets: () => [socket],
    } as unknown as DurableObjectState;
    const gateway = new SallamUserGateway(state, { SALLAM_REALTIME: namespace });

    await gateway.webSocketMessage(socket, JSON.stringify({
      type: "call_start", requestId: "call-request-0001", conversationId, callId, mediaType: "video",
    }));

    expect(peerFetch).toHaveBeenCalledOnce();
    expect(String(peerFetch.mock.calls[0]![0])).toContain("/call-invite");
    expect(storage.setAlarm).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledOnce();
    expect(JSON.parse(send.mock.calls[0]![0] as string)).toMatchObject({
      type: "command_ack", result: { callId, status: "ringing" },
    });
  });

  it("does not allow group access snapshots to start a one-to-one call", async () => {
    const accessKey = `access:${sessionA}:${conversationId}`;
    const { storage } = memoryStorage({
      [accessKey]: { recipientIds: [userB], at: Date.now() },
    });
    const { socket, send } = makeSocket();
    const peerFetch = vi.fn(async (_input: RequestInfo | URL) => Response.json({ accepted: true }));
    const namespace = {
      idFromName: (name: string) => ({ toString: () => name }),
      get: () => ({ fetch: peerFetch }),
    } as unknown as DurableObjectNamespace;
    const state = { storage, getWebSockets: () => [socket] } as unknown as DurableObjectState;
    const gateway = new SallamUserGateway(state, { SALLAM_REALTIME: namespace });

    await gateway.webSocketMessage(socket, JSON.stringify({
      type: "call_start", requestId: "call-request-0002", conversationId,
      callId: "00000000-0000-4000-8000-0000000000d2", mediaType: "audio",
    }));

    expect(peerFetch).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledOnce();
    expect(JSON.parse(send.mock.calls[0]![0] as string)).toMatchObject({
      type: "command_error", error: { code: "ACCESS_NOT_READY" },
    });
  });

  it("rejects an incoming call when another active call already occupies the account", async () => {
    const { storage, values } = memoryStorage();
    values.set("call:active", callId);
    values.set("call:" + callId, {
      callId, conversationId, callerId: userA, calleeId: userB, callerDeviceId: deviceA,
      mediaType: "audio", status: "ringing", createdAt: Date.now(), expiresAt: Date.now() + 40_000,
    });
    const { socket, send } = makeSocket(userB, sessionA, deviceB);
    const state = { storage, getWebSockets: () => [socket] } as unknown as DurableObjectState;
    const gateway = new SallamUserGateway(state);
    const otherCallId = "00000000-0000-4000-8000-0000000000d2";

    const response = await gateway.fetch(new Request("https://sallam-realtime/call-invite", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        callId: otherCallId, conversationId, callerId: userA, calleeId: userB, callerDeviceId: deviceA,
        mediaType: "audio", createdAt: Date.now(), expiresAt: Date.now() + 40_000,
      }),
    }));

    expect(response.status).toBe(409);
    expect(send).not.toHaveBeenCalled();
  });

  it("allows only the first device to accept an incoming call", async () => {
    const secondDeviceId = "00000000-0000-4000-8000-0000000000b4";
    const call = {
      callId, conversationId, callerId: userA, calleeId: userB, callerDeviceId: deviceA,
      mediaType: "video", status: "ringing", createdAt: Date.now(), expiresAt: Date.now() + 40_000,
    };
    const { storage, values } = memoryStorage({ "call:active": callId, ["call:" + callId]: call });
    const first = makeSocket(userB, sessionA, deviceB);
    const second = makeSocket(userB, sessionA, secondDeviceId);
    const peerFetch = vi.fn(async (_input: RequestInfo | URL) => Response.json({ accepted: true }));
    const namespace = {
      idFromName: (name: string) => ({ toString: () => name }),
      get: () => ({ fetch: peerFetch }),
    } as unknown as DurableObjectNamespace;
    const state = { storage, getWebSockets: () => [first.socket, second.socket] } as unknown as DurableObjectState;
    const gateway = new SallamUserGateway(state, { SALLAM_REALTIME: namespace });

    await gateway.webSocketMessage(first.socket, JSON.stringify({
      type: "call_accept", requestId: "call-accept-first", conversationId, callId,
    }));
    await gateway.webSocketMessage(second.socket, JSON.stringify({
      type: "call_accept", requestId: "call-accept-second", conversationId, callId,
    }));

    expect((values.get("call:" + callId) as { calleeDeviceId?: string }).calleeDeviceId).toBe(deviceB);
    expect(peerFetch).toHaveBeenCalledOnce();
    expect(first.send).toHaveBeenCalledOnce();
    expect(second.send).toHaveBeenCalledTimes(2);
    expect(JSON.parse(second.send.mock.calls[0]![0] as string)).toMatchObject({
      event: "call_answered_elsewhere", callId,
    });
  });

  it("uses the Durable Object alarm to expire an unanswered call and notify the callee", async () => {
    const call = {
      callId, conversationId, callerId: userA, calleeId: userB, callerDeviceId: deviceA,
      mediaType: "audio", status: "ringing", createdAt: Date.now() - 50_000, expiresAt: Date.now() - 1,
    };
    const { storage, values } = memoryStorage({ "call:active": callId, ["call:" + callId]: call });
    const { socket, send } = makeSocket();
    const peerFetch = vi.fn(async (_input: RequestInfo | URL) => Response.json({ accepted: true }));
    const namespace = {
      idFromName: (name: string) => ({ toString: () => name }),
      get: () => ({ fetch: peerFetch }),
    } as unknown as DurableObjectNamespace;
    const state = { storage, getWebSockets: () => [socket] } as unknown as DurableObjectState;
    const gateway = new SallamUserGateway(state, { SALLAM_REALTIME: namespace });

    await gateway.alarm();

    expect(values.has("call:active")).toBe(false);
    expect(values.has("call:" + callId)).toBe(false);
    expect(peerFetch).toHaveBeenCalledOnce();
    expect(String(peerFetch.mock.calls[0]![0])).toContain("/call-action");
    expect(send).toHaveBeenCalledOnce();
    expect(JSON.parse(send.mock.calls[0]![0] as string)).toMatchObject({ event: "call_missed", callId });
  });
  it("does not let a delayed terminal event for an old call clear a newer active call", async () => {
    const newerCallId = "00000000-0000-4000-8000-0000000000d3";
    const oldCall = {
      callId, conversationId, callerId: userA, calleeId: userB, callerDeviceId: deviceA,
      mediaType: "audio", status: "ringing", createdAt: Date.now() - 5_000, expiresAt: Date.now() + 35_000,
    };
    const newerCall = {
      ...oldCall, callId: newerCallId, status: "ringing", createdAt: Date.now(), expiresAt: Date.now() + 40_000,
    };
    const { storage, values } = memoryStorage({
      "call:active": newerCallId,
      ["call:" + callId]: oldCall,
      ["call:" + newerCallId]: newerCall,
    });
    const gateway = new SallamUserGateway({ storage, getWebSockets: () => [] } as unknown as DurableObjectState);

    const response = await gateway.fetch(new Request("https://sallam-realtime/call-action", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ callId, action: "cancelled", actorId: userA }),
    }));

    expect(response.status).toBe(200);
    expect(values.get("call:active")).toBe(newerCallId);
    expect(values.has("call:" + newerCallId)).toBe(true);
    expect(values.has("call:" + callId)).toBe(false);
  });

  it("accepts a new incoming call after the previous call was cancelled", async () => {
    const { storage, values } = memoryStorage();
    const gateway = new SallamUserGateway({ storage, getWebSockets: () => [] } as unknown as DurableObjectState);
    const newCallId = "00000000-0000-4000-8000-0000000000d4";

    const first = await gateway.fetch(new Request("https://sallam-realtime/call-invite", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({
        callId, conversationId, callerId: userA, calleeId: userB, callerDeviceId: deviceA,
        mediaType: "audio", createdAt: Date.now(), expiresAt: Date.now() + 40_000,
      }),
    }));
    const cancelled = await gateway.fetch(new Request("https://sallam-realtime/call-action", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ callId, action: "cancelled", actorId: userA }),
    }));
    const second = await gateway.fetch(new Request("https://sallam-realtime/call-invite", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({
        callId: newCallId, conversationId, callerId: userA, calleeId: userB, callerDeviceId: deviceA,
        mediaType: "video", createdAt: Date.now(), expiresAt: Date.now() + 40_000,
      }),
    }));

    expect(first.status).toBe(200);
    expect(cancelled.status).toBe(200);
    expect(second.status).toBe(200);
    expect(values.get("call:active")).toBe(newCallId);
  });

  it("arms a 40-second fallback alarm on the callee gateway and releases its reservation if caller timeout delivery is lost", async () => {
    const expiresAt = Date.now() - 1;
    const call = {
      callId, conversationId, callerId: userA, calleeId: userB, callerDeviceId: deviceA,
      mediaType: "audio", status: "ringing", createdAt: Date.now() - 50_000, expiresAt,
    };
    const { storage, values } = memoryStorage({ "call:active": callId, ["call:" + callId]: call });
    const peerFetch = vi.fn(async (_input: RequestInfo | URL) => Response.json({ accepted: true }));
    const namespace = {
      idFromName: (name: string) => ({ toString: () => name }),
      get: () => ({ fetch: peerFetch }),
    } as unknown as DurableObjectNamespace;
    const state = {
      id: { toString: () => userB }, storage, getWebSockets: () => [],
    } as unknown as DurableObjectState;
    const gateway = new SallamUserGateway(state, { SALLAM_REALTIME: namespace });

    await gateway.alarm();

    expect(values.has("call:active")).toBe(false);
    expect(values.has("call:" + callId)).toBe(false);
    expect(peerFetch).toHaveBeenCalledOnce();
    expect(String(peerFetch.mock.calls[0]![0])).toContain("/call-action");
  });

  it("schedules the callee-side fallback alarm when an incoming invite is reserved", async () => {
    const { storage } = memoryStorage();
    const state = { id: { toString: () => userB }, storage, getWebSockets: () => [] } as unknown as DurableObjectState;
    const gateway = new SallamUserGateway(state);
    const response = await gateway.fetch(new Request("https://sallam-realtime/call-invite", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({
        callId, conversationId, callerId: userA, calleeId: userB, callerDeviceId: deviceA,
        mediaType: "audio", createdAt: Date.now(), expiresAt: Date.now() + 40_000,
      }),
    }));

    expect(response.status).toBe(200);
    expect(storage.setAlarm).toHaveBeenCalledWith(expect.any(Number));
  });

  it("clears an orphaned active reservation when a terminal event is replayed", async () => {
    const { storage, values } = memoryStorage({ "call:active": callId });
    const gateway = new SallamUserGateway({ storage, getWebSockets: () => [] } as unknown as DurableObjectState);
    const response = await gateway.fetch(new Request("https://sallam-realtime/call-action", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ callId, action: "ended", actorId: userA }),
    }));

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ accepted: true, status: "orphan_reservation_cleared" });
    expect(values.has("call:active")).toBe(false);
  });

  it("does not clear a newer call reservation when an old terminal event is replayed", async () => {
    const newerCallId = "00000000-0000-4000-8000-0000000000d2";
    const { storage, values } = memoryStorage({ "call:active": newerCallId });
    const gateway = new SallamUserGateway({ storage, getWebSockets: () => [] } as unknown as DurableObjectState);
    const response = await gateway.fetch(new Request("https://sallam-realtime/call-action", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ callId, action: "ended", actorId: userA }),
    }));

    expect(response.status).toBe(409);
    expect(values.get("call:active")).toBe(newerCallId);
  });

  it("clears an accepted zombie reservation when the account has no open sockets", async () => {
    const staleCall = {
      callId, conversationId, callerId: userA, calleeId: userB, callerDeviceId: deviceA,
      mediaType: "audio", status: "accepted", createdAt: Date.now() - 60_000, expiresAt: Date.now() + 40_000,
    };
    const { storage, values } = memoryStorage({ "call:active": callId, ["call:" + callId]: staleCall });
    const gateway = new SallamUserGateway({ storage, getWebSockets: () => [] } as unknown as DurableObjectState);
    const nextCallId = "00000000-0000-4000-8000-0000000000d5";
    const response = await gateway.fetch(new Request("https://sallam-realtime/call-invite", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({
        callId: nextCallId, conversationId, callerId: userA, calleeId: userB, callerDeviceId: deviceA,
        mediaType: "video", createdAt: Date.now(), expiresAt: Date.now() + 40_000,
      }),
    }));

    expect(response.status).toBe(200);
    expect(values.get("call:active")).toBe(nextCallId);
    expect(values.has("call:" + callId)).toBe(false);
  });

  it("clears a ringing reservation when an ended action arrives out of order", async () => {
    const ringing = {
      callId, conversationId, callerId: userA, calleeId: userB, callerDeviceId: deviceA,
      mediaType: "audio", status: "ringing", createdAt: Date.now(), expiresAt: Date.now() + 40_000,
    };
    const { storage, values } = memoryStorage({ "call:active": callId, ["call:" + callId]: ringing });
    const gateway = new SallamUserGateway({ storage, getWebSockets: () => [] } as unknown as DurableObjectState);
    const response = await gateway.fetch(new Request("https://sallam-realtime/call-action", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ callId, action: "ended", actorId: userB }),
    }));

    expect(response.status).toBe(200);
    expect(values.has("call:active")).toBe(false);
    expect(values.has("call:" + callId)).toBe(false);
  });

  it("clears the local accepted call and notifies the peer when the last socket closes", async () => {
    const accepted = {
      callId, conversationId, callerId: userA, calleeId: userB, callerDeviceId: deviceA,
      calleeDeviceId: deviceB, mediaType: "audio", status: "accepted", createdAt: Date.now(), expiresAt: Date.now() + 40_000,
    };
    const { storage, values } = memoryStorage({ "call:active": callId, ["call:" + callId]: accepted });
    const { socket } = makeSocket(userB, sessionA, deviceB);
    const peerFetch = vi.fn(async (_input: RequestInfo | URL) => Response.json({ accepted: true }));
    const namespace = {
      idFromName: (name: string) => ({ toString: () => name }),
      get: () => ({ fetch: peerFetch }),
    } as unknown as DurableObjectNamespace;
    const state = { id: { toString: () => userB }, storage, getWebSockets: () => [socket] } as unknown as DurableObjectState;
    const gateway = new SallamUserGateway(state, { SALLAM_REALTIME: namespace });

    await gateway.webSocketClose(socket, 1000, "closed", true);

    expect(values.has("call:active")).toBe(false);
    expect(values.has("call:" + callId)).toBe(false);
    expect(peerFetch).toHaveBeenCalledOnce();
    expect(String(peerFetch.mock.calls[0]![0])).toContain("/call-action");
  });

});
