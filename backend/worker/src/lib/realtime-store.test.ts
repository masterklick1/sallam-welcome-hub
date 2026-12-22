import { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SallamUserGateway, type GatewayDatabase } from "./sallam-user-gateway";

// Mirrors the Prisma schema for the tables the realtime statements touch.
const SCHEMA = `
CREATE TYPE "ConversationType" AS ENUM ('DIRECT', 'GROUP');
CREATE TYPE "MessageKind" AS ENUM ('TEXT', 'IMAGE', 'VIDEO', 'AUDIO', 'VOICE', 'FILE', 'SYSTEM');
CREATE TYPE "ReceiptStatus" AS ENUM ('SENT', 'DELIVERED', 'READ');
CREATE TABLE "User" (id uuid PRIMARY KEY, username varchar(32) NOT NULL, "displayName" varchar(80) NOT NULL,
  "sallamGoNumber" varchar(16) NOT NULL, "avatarKey" text, "isActive" boolean NOT NULL DEFAULT true);
CREATE TABLE "Session" (id uuid PRIMARY KEY, "userId" uuid NOT NULL, "expiresAt" timestamp(3) NOT NULL, "revokedAt" timestamp(3));
CREATE TABLE "UserBlock" (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), "actorId" uuid NOT NULL, "targetUserId" uuid NOT NULL);
CREATE TABLE "Conversation" (id uuid PRIMARY KEY, type "ConversationType" NOT NULL,
  "updatedAt" timestamp(3) NOT NULL DEFAULT now(), "lastMessageAt" timestamp(3), "disappearAfterSeconds" integer);
CREATE TABLE "ConversationMember" (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), "conversationId" uuid NOT NULL,
  "userId" uuid NOT NULL, "leftAt" timestamp(3), "lastReadAt" timestamp(3));
CREATE TABLE "Message" (id uuid PRIMARY KEY, "conversationId" uuid NOT NULL REFERENCES "Conversation"(id),
  "senderId" uuid NOT NULL, "clientMessageId" varchar(128) NOT NULL, "replyToId" uuid,
  kind "MessageKind" NOT NULL DEFAULT 'TEXT', text text, "originalText" text, "translatedFrom" varchar(8), "translatedTo" varchar(8), ciphertext bytea, "encryptionVersion" integer, "deletedAt" timestamp(3), "expiresAt" timestamp(3),
  "createdAt" timestamp(3) NOT NULL DEFAULT now(), "updatedAt" timestamp(3) NOT NULL,
  UNIQUE ("senderId", "clientMessageId"));
CREATE TABLE "MessageReceipt" (id uuid PRIMARY KEY, "messageId" uuid NOT NULL REFERENCES "Message"(id),
  "userId" uuid NOT NULL, status "ReceiptStatus" NOT NULL DEFAULT 'SENT', "deliveredAt" timestamp(3),
  "readAt" timestamp(3), "updatedAt" timestamp(3) NOT NULL, UNIQUE ("messageId", "userId"));
`;

const id = (suffix: string) => `00000000-0000-4000-8000-0000000000${suffix}`;
const ALICE = id("a1"), BOB = id("b1"), CAROL = id("c1");
const ALICE_SESSION = id("a2"), BOB_SESSION = id("b2"), CAROL_SESSION = id("c2");
const CHAT = id("d1");

type Frame = Record<string, any>;
type Client = { socket: WebSocket; frames: Frame[]; closed: boolean };

// Starting the embedded database is slow, so one instance serves every test.
let sharedDatabase: Promise<PGlite> | null = null;
async function setup() {
  sharedDatabase ??= (async () => { const created = new PGlite(); await created.exec(SCHEMA); return created; })();
  const pg = await sharedDatabase;
  await pg.exec(`TRUNCATE "MessageReceipt", "Message", "ConversationMember", "Conversation", "UserBlock", "Session", "User" CASCADE`);
  for (const [userId, name, sessionId] of [[ALICE, "alice", ALICE_SESSION], [BOB, "bob", BOB_SESSION], [CAROL, "carol", CAROL_SESSION]]) {
    await pg.query(`INSERT INTO "User" (id, username, "displayName", "sallamGoNumber") VALUES ($1, $2, $2, $3)`, [userId, name, "7" + name]);
    await pg.query(`INSERT INTO "Session" (id, "userId", "expiresAt") VALUES ($1, $2, now() + interval '1 day')`, [sessionId, userId]);
  }
  await pg.query(`INSERT INTO "Conversation" (id, type) VALUES ($1, 'DIRECT')`, [CHAT]);
  for (const userId of [ALICE, BOB]) await pg.query(`INSERT INTO "ConversationMember" ("conversationId", "userId") VALUES ($1, $2)`, [CHAT, userId]);

  // Every event (frame or database call) in the order it happened.
  const order: string[] = [];
  const openDatabase = async (): Promise<GatewayDatabase> => ({
    query: async (sql, params) => {
      order.push("database");
      return (await pg.query(sql, params as unknown[])).rows as Array<Record<string, unknown>>;
    },
    close: async () => undefined,
    loadMessage: async (_userId, _sessionId, messageId) => {
      const { rows } = await pg.query(`SELECT id::text, "conversationId"::text, "senderId"::text, text FROM "Message" WHERE id = $1`, [messageId]);
      return (rows[0] as Record<string, unknown>) ?? null;
    },
  });

  const gateways = new Map<string, SallamUserGateway>();
  const clients = new Map<string, Client[]>();
  const namespace = {
    idFromName: (name: string) => ({ toString: () => name }),
    get: (target: { toString(): string }) => ({
      fetch: (url: string, init: RequestInit) => gateways.get(target.toString())!.fetch(new Request(url, init)),
    }),
  } as unknown as DurableObjectNamespace;

  const connect = (userId: string, sessionId: string, label: string): Client => {
    if (!gateways.has(userId)) {
      const stored = new Map<string, unknown>();
      const state = {
        id: { toString: () => userId },
        storage: {
          get: async (key: string) => stored.get(key),
          put: async (key: string, value: unknown) => { stored.set(key, value); },
          delete: async (key: string) => stored.delete(key),
          list: async ({ prefix }: { prefix: string }) => new Map([...stored].filter(([key]) => key.startsWith(prefix))),
        },
        getWebSockets: () => (clients.get(userId) ?? []).filter((client) => !client.closed).map((client) => client.socket),
      } as unknown as DurableObjectState;
      gateways.set(userId, new SallamUserGateway(state, { SALLAM_REALTIME: namespace }, openDatabase));
    }
    const client: Client = { frames: [], closed: false, socket: null as unknown as WebSocket };
    client.socket = {
      send: (raw: string) => { order.push(`${label}:${JSON.parse(raw).event ?? JSON.parse(raw).type}`); client.frames.push(JSON.parse(raw)); },
      close: () => { client.closed = true; },
      deserializeAttachment: () => ({ userId, sessionId }),
    } as unknown as WebSocket;
    clients.set(userId, [...(clients.get(userId) ?? []), client]);
    return client;
  };

  let counter = 0;
  const command = (userId: string, client: Client, body: Record<string, unknown>) =>
    gateways.get(userId)!.webSocketMessage(client.socket, JSON.stringify({ requestId: `request-${String(++counter).padStart(8, "0")}`, ...body }));
  const send = (userId: string, client: Client, text: string, clientMessageId = `client-${String(++counter).padStart(8, "0")}`, conversationId = CHAT) =>
    command(userId, client, { type: "send_message", conversationId, clientMessageId, text });
  const rows = async (sql: string, params: unknown[] = []) => (await pg.query(sql, params)).rows as Frame[];

  const close = (userId: string, client: Client) => gateways.get(userId)!.webSocketClose(client.socket, 1000, "", true);

  const post = (userId: string, path: string, body: unknown) => gateways.get(userId)!.fetch(new Request("https://sallam-realtime" + path, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  }));

  return { pg, order, connect, command, send, rows, close, post };
}

describe("realtime messaging", () => {
  let ctx: Awaited<ReturnType<typeof setup>>;
  let alice: Client, bob: Client;
  beforeEach(async () => {
    vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    ctx = await setup();
    alice = ctx.connect(ALICE, ALICE_SESSION, "alice");
    bob = ctx.connect(BOB, BOB_SESSION, "bob");
  });

  it("stores a message with one database call and marks it delivered to an online recipient", async () => {
    await ctx.send(ALICE, alice, "Салам");

    expect(bob.frames).toHaveLength(1);
    expect(bob.frames[0]).toMatchObject({ event: "message_created", message: { text: "Салам", senderId: ALICE, sender: { username: "alice" } } });
    const ack = alice.frames.find((frame) => frame.type === "command_ack")!;
    expect(ack.result.receipts).toEqual([expect.objectContaining({ userId: BOB, status: "DELIVERED" })]);

    const messages = await ctx.rows(`SELECT id::text, text FROM "Message"`);
    expect(messages).toEqual([{ id: ack.result.id, text: "Салам" }]);
    expect(await ctx.rows(`SELECT "userId"::text, status::text FROM "MessageReceipt"`)).toEqual([{ userId: BOB, status: "DELIVERED" }]);
    expect((await ctx.rows(`SELECT "lastMessageAt" FROM "Conversation"`))[0]!.lastMessageAt).not.toBeNull();
  });

  it("relays later messages to the recipient before touching the database", async () => {
    await ctx.send(ALICE, alice, "first");
    ctx.order.length = 0;
    await ctx.send(ALICE, alice, "second");

    expect(ctx.order).toEqual(["bob:message_created", "alice:command_ack", "database"]);
    expect(await ctx.rows(`SELECT text FROM "Message" ORDER BY "createdAt"`)).toEqual([{ text: "first" }, { text: "second" }]);
    expect(await ctx.rows(`SELECT DISTINCT status::text FROM "MessageReceipt"`)).toEqual([{ status: "DELIVERED" }]);
  });

  it("leaves the receipt as sent when the recipient is offline", async () => {
    bob.closed = true;
    await ctx.send(ALICE, alice, "offline");
    const ack = alice.frames.find((frame) => frame.type === "command_ack")!;
    expect(ack.result.receipts).toEqual([expect.objectContaining({ userId: BOB, status: "SENT" })]);
    expect(await ctx.rows(`SELECT status::text FROM "MessageReceipt"`)).toEqual([{ status: "SENT" }]);
  });

  it("rejects a sender who is not a member of the conversation", async () => {
    const carol = ctx.connect(CAROL, CAROL_SESSION, "carol");
    await ctx.send(CAROL, carol, "intruder");
    expect(carol.frames).toEqual([expect.objectContaining({ type: "command_error", error: expect.objectContaining({ code: "NOT_FOUND" }) })]);
    expect(bob.frames).toHaveLength(0);
    expect(await ctx.rows(`SELECT 1 FROM "Message"`)).toHaveLength(0);
  });

  it("rejects a revoked session and closes its socket", async () => {
    await ctx.pg.query(`UPDATE "Session" SET "revokedAt" = now() WHERE id = $1`, [ALICE_SESSION]);
    await ctx.send(ALICE, alice, "revoked");
    expect(alice.frames[0]).toMatchObject({ type: "command_error", error: { code: "UNAUTHORIZED" } });
    expect(alice.closed).toBe(true);
    expect(await ctx.rows(`SELECT 1 FROM "Message"`)).toHaveLength(0);
  });

  it("retracts an already relayed message when the database refuses it", async () => {
    await ctx.send(ALICE, alice, "allowed");
    await ctx.pg.query(`INSERT INTO "UserBlock" ("actorId", "targetUserId") VALUES ($1, $2)`, [BOB, ALICE]);
    bob.frames.length = 0;
    await ctx.send(ALICE, alice, "blocked");

    expect(bob.frames.map((frame) => frame.event)).toEqual(["message_created", "message_failed"]);
    expect(bob.frames[1]!.messageId).toBe(bob.frames[0]!.message.id);
    expect(alice.frames.at(-1)).toMatchObject({ event: "message_failed", messageId: bob.frames[0]!.message.id });
    expect(await ctx.rows(`SELECT text FROM "Message"`)).toEqual([{ text: "allowed" }]);

    // The snapshot is dropped, so the next attempt is refused before any relay.
    bob.frames.length = 0;
    await ctx.send(ALICE, alice, "blocked again");
    expect(bob.frames).toHaveLength(0);
    expect(alice.frames.at(-1)).toMatchObject({ type: "command_error" });
  });

  it("persists encrypted direct messages as ciphertext without plaintext", async () => {
    const raw = new Uint8Array(32).fill(7);
    const payload = btoa(String.fromCharCode(...raw)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
    await ctx.command(ALICE, alice, { type: "send_message", conversationId: CHAT, clientMessageId: "encrypted-msg-001", text: "", ciphertext: payload, encryptionVersion: 1 });
    const stored = await ctx.rows(`SELECT text, encode(ciphertext, 'base64') AS ciphertext, "encryptionVersion" FROM "Message"`);
    expect(stored).toEqual([{ text: null, ciphertext: btoa(String.fromCharCode(...raw)), encryptionVersion: 1 }]);
    expect(bob.frames[0]).toMatchObject({ event: "message_created", message: { text: null, encryptionVersion: 1, ciphertext: payload } });
  });

  it("stores a retried message only once", async () => {
    await ctx.send(ALICE, alice, "once", "client-retry-0001");
    await ctx.send(ALICE, alice, "once", "client-retry-0001");
    expect(await ctx.rows(`SELECT text FROM "Message"`)).toEqual([{ text: "once" }]);
    expect(await ctx.rows(`SELECT 1 FROM "MessageReceipt"`)).toHaveLength(1);
  });

  it("marks received messages read and tells the sender before the database write", async () => {
    await ctx.send(ALICE, alice, "one");
    await ctx.send(ALICE, alice, "two");
    await ctx.send(BOB, bob, "reply");
    alice.frames.length = 0;
    ctx.order.length = 0;

    await ctx.command(BOB, bob, { type: "mark_read", conversationId: CHAT });

    expect(ctx.order[0]).toBe("alice:conversation_read");
    expect(ctx.order.indexOf("alice:conversation_read")).toBeLessThan(ctx.order.indexOf("database"));
    const snapshot = alice.frames.find((frame) => frame.event === "receipts_updated")!;
    expect(snapshot.receiptUpdates).toHaveLength(2);
    expect(snapshot.receiptUpdates[0].receipts).toEqual([expect.objectContaining({ userId: BOB, status: "READ" })]);
    expect(await ctx.rows(`SELECT status::text FROM "MessageReceipt" WHERE "userId" = $1`, [BOB])).toEqual([{ status: "READ" }, { status: "READ" }]);
    // Bob's own message to Alice is untouched by Bob reading the chat.
    expect(await ctx.rows(`SELECT status::text FROM "MessageReceipt" WHERE "userId" = $1`, [ALICE])).toEqual([{ status: "DELIVERED" }]);
    expect((await ctx.rows(`SELECT "lastReadAt" FROM "ConversationMember" WHERE "userId" = $1`, [BOB]))[0]!.lastReadAt).not.toBeNull();
  });

  it("refuses to mark a conversation read for a non-member", async () => {
    await ctx.send(ALICE, alice, "one");
    const carol = ctx.connect(CAROL, CAROL_SESSION, "carol");
    await ctx.command(CAROL, carol, { type: "mark_read", conversationId: CHAT });
    expect(carol.frames[0]).toMatchObject({ type: "command_error", error: { code: "NOT_FOUND" } });
    expect(await ctx.rows(`SELECT status::text FROM "MessageReceipt"`)).toEqual([{ status: "DELIVERED" }]);
  });

  it("relays typing to the other person without touching the database", async () => {
    await ctx.send(ALICE, alice, "hello");
    bob.frames.length = 0;
    ctx.order.length = 0;

    await ctx.command(ALICE, alice, { type: "typing", conversationId: CHAT, typing: true });

    expect(bob.frames).toEqual([{ event: "typing", conversationId: CHAT, userId: ALICE, typing: true }]);
    expect(ctx.order).not.toContain("database");
  });

  it("refuses typing in a conversation this session was never confirmed in", async () => {
    const carol = ctx.connect(CAROL, CAROL_SESSION, "carol");
    await ctx.command(CAROL, carol, { type: "typing", conversationId: CHAT, typing: true });

    expect(carol.frames[0]).toMatchObject({ type: "command_error", error: { code: "ACCESS_NOT_READY" } });
    expect(alice.frames).toHaveLength(0);
    expect(bob.frames).toHaveLength(0);
  });

  it("reports the other person online and tells the watcher when they leave", async () => {
    await ctx.send(ALICE, alice, "hello");
    alice.frames.length = 0;
    ctx.order.length = 0;

    await ctx.command(ALICE, alice, { type: "watch_presence", conversationId: CHAT });
    expect(alice.frames[0]).toMatchObject({ type: "command_ack", result: { userId: BOB, online: true, lastSeenAt: null } });

    bob.closed = true;
    await ctx.close(BOB, bob);
    const notice = alice.frames.find((frame) => frame.event === "presence")!;
    expect(notice).toMatchObject({ userId: BOB, online: false });
    expect(typeof notice.lastSeenAt).toBe("string");
    expect(ctx.order).not.toContain("database");
  });

  const gatewayPost = (userId: string, path: string, body: unknown) => ctx.post(userId, path, body);

  it("gives a new message the chat's lifetime and keeps it out once the timer is off", async () => {
    await ctx.pg.query(`UPDATE "Conversation" SET "disappearAfterSeconds" = 86400 WHERE id = $1`, [CHAT]);
    await ctx.send(ALICE, alice, "секрет");
    // The second message is relayed before it is stored and must carry the same lifetime.
    await ctx.send(ALICE, alice, "секрет 2");

    const stored = await ctx.rows(`SELECT text, extract(epoch FROM ("expiresAt" - "createdAt"))::int AS life FROM "Message" ORDER BY "createdAt"`);
    expect(stored).toEqual([{ text: "секрет", life: 86400 }, { text: "секрет 2", life: 86400 }]);
    for (const frame of bob.frames) {
      const life = new Date(frame.message.expiresAt).getTime() - new Date(frame.message.createdAt).getTime();
      expect(life).toBe(86_400_000);
    }

    // Turning the timer off reaches the confirmed chat snapshot at once.
    await ctx.pg.query(`UPDATE "Conversation" SET "disappearAfterSeconds" = NULL WHERE id = $1`, [CHAT]);
    await gatewayPost(ALICE, "/broadcast", { event: "conversation_updated", conversationId: CHAT, disappearAfterSeconds: null });
    bob.frames.length = 0;
    await ctx.send(ALICE, alice, "обычное");
    expect(bob.frames).toHaveLength(1);
    expect(bob.frames[0]!.message.expiresAt).toBeNull();
    expect(await ctx.rows(`SELECT "expiresAt" FROM "Message" WHERE text = 'обычное'`)).toEqual([{ expiresAt: null }]);
  });

  it("hides online state from everyone when the person chose nobody", async () => {
    await ctx.send(ALICE, alice, "hello");
    await gatewayPost(BOB, "/privacy", { userId: BOB, showOnlineTo: "NOBODY", contactIds: [], blockedIds: [] });
    alice.frames.length = 0;

    await ctx.command(ALICE, alice, { type: "watch_presence", conversationId: CHAT });
    expect(alice.frames[0]).toMatchObject({ type: "command_ack", result: { userId: BOB, online: false, lastSeenAt: null, hidden: true } });

    // Bob going offline is not reported to Alice either.
    bob.closed = true;
    await ctx.close(BOB, bob);
    expect(alice.frames.filter((frame) => frame.event === "presence")).toHaveLength(0);
  });

  it("shows online state only to contacts when the person chose contacts", async () => {
    await ctx.send(ALICE, alice, "hello");
    await gatewayPost(BOB, "/privacy", { userId: BOB, showOnlineTo: "CONTACTS", contactIds: [], blockedIds: [] });
    alice.frames.length = 0;
    await ctx.command(ALICE, alice, { type: "watch_presence", conversationId: CHAT });
    expect(alice.frames[0]!.result).toMatchObject({ hidden: true, online: false });

    await gatewayPost(BOB, "/privacy", { userId: BOB, showOnlineTo: "CONTACTS", contactIds: [ALICE], blockedIds: [] });
    alice.frames.length = 0;
    await ctx.command(ALICE, alice, { type: "watch_presence", conversationId: CHAT });
    expect(alice.frames[0]!.result).toEqual({ userId: BOB, online: true, lastSeenAt: null });
  });

  it("stops showing online state to a watcher the moment they are blocked", async () => {
    await ctx.send(ALICE, alice, "hello");
    await ctx.command(ALICE, alice, { type: "watch_presence", conversationId: CHAT });
    alice.frames.length = 0;

    await gatewayPost(BOB, "/privacy", { userId: BOB, showOnlineTo: "EVERYONE", contactIds: [], blockedIds: [ALICE] });
    expect(alice.frames).toEqual([{ event: "presence", userId: BOB, online: false, lastSeenAt: null, hidden: true }]);
  });

  it("hides other people's online state from someone who hides their own", async () => {
    await ctx.send(ALICE, alice, "hello");
    await gatewayPost(ALICE, "/privacy", { userId: ALICE, showOnlineTo: "NOBODY", contactIds: [], blockedIds: [] });
    alice.frames.length = 0;
    await ctx.command(ALICE, alice, { type: "watch_presence", conversationId: CHAT });
    expect(alice.frames[0]!.result).toMatchObject({ userId: BOB, hidden: true, online: false });
  });

  it("closes the connections of ended sessions and keeps the current one", async () => {
    const otherDevice = ctx.connect(ALICE, id("a9"), "alice-phone");
    const response = await gatewayPost(ALICE, "/drop-sockets", { keepSessionId: ALICE_SESSION });
    expect(await response.json()).toEqual({ closed: 1 });
    expect(otherDevice.closed).toBe(true);
    expect(alice.closed).toBe(false);
  });
});
