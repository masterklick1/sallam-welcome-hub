import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  createDatabase: vi.fn(),
  createReusableDatabase: vi.fn(),
  sendMessage: vi.fn(),
  authenticate: vi.fn(),
  editMessage: vi.fn(),
  deleteMessage: vi.fn(),
  loadFullMessage: vi.fn(),
  createBotMessageEditDispatcher: vi.fn(),
}));

vi.mock("./database", () => ({
  classifyDatabaseEndpoint: vi.fn(),
  createDatabase: mocks.createDatabase,
  createReusableDatabase: mocks.createReusableDatabase,
}));

vi.mock("./chat-service", () => ({
  ChatService: class {
    sendMessage(...args: unknown[]) {
      return mocks.sendMessage(...args);
    }
    loadFullMessage(...args: unknown[]) {
      return mocks.loadFullMessage(...args);
    }
  },
}));

vi.mock("./auth-service", () => ({
  AuthService: class {
    authenticate(...args: unknown[]) {
      return mocks.authenticate(...args);
    }
  },
}));

vi.mock("./message-mutation-service", () => ({
  MessageMutationService: class {
    editMessage(...args: unknown[]) {
      return mocks.editMessage(...args);
    }
    deleteMessage(...args: unknown[]) {
      return mocks.deleteMessage(...args);
    }
  },
}));

vi.mock("./bot-message-edit-dispatch", () => ({
  createBotMessageEditDispatcher: (...args: unknown[]) => mocks.createBotMessageEditDispatcher(...args),
}));

import worker, { type Env } from "../index";
import { hashOpaqueToken } from "./auth-crypto";
import { BotService } from "./bot-service";

const token = "sgo_bot_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789abcdefghijk";
const botId = "7e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f4";
const runtimeUserId = "7e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f5";
const ownerId = "7e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f6";
const conversationId = "7e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f7";
const pollId = "7e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f8";

async function makeState(webhookUrl: string | null = null) {
  const now = new Date("2026-12-28T08:00:00.000Z");
  const bot = {
    id: botId,
    ownerUserId: ownerId,
    runtimeUserId,
    username: "helper_bot",
    displayName: "Helper",
    about: "Test bot",
    commands: [],
    isActive: true,
    apiTokenHash: await hashOpaqueToken(token),
    apiTokenPrefix: token.slice(0, 16),
    apiTokenRevokedAt: null,
    webhookUrl,
    webhookSecretHash: webhookUrl ? "test-webhook-secret-hash" : null,
    webhookLastStatus: null,
    webhookLastError: null,
    webhookLastDeliveryAt: null,
    nextUpdateId: 1,
    createdAt: now,
    updatedAt: now,
  };
  const queue: Array<{
    botId: string;
    updateId: number;
    type: string;
    payload: Record<string, unknown>;
    createdAt: Date;
  }> = [];

  const createUpdateRow = vi.fn(async ({ data }: { data: { botId: string; updateId: number; type: string; payload: Record<string, unknown> } }) => {
    const row = { ...data, createdAt: now };
    queue.push(row);
    return row;
  });
  const updateCounter = vi.fn(async () => {
    bot.nextUpdateId += 1;
    return { nextUpdateId: bot.nextUpdateId };
  });
  const deleteMany = vi.fn(async ({ where }: { where: { botId: string; updateId?: { lt?: number } } }) => {
    const before = queue.length;
    const lowerThan = where.updateId?.lt;
    for (let index = queue.length - 1; index >= 0; index -= 1) {
      if (queue[index]!.botId === where.botId && lowerThan !== undefined && queue[index]!.updateId < lowerThan) {
        queue.splice(index, 1);
      }
    }
    return { count: before - queue.length };
  });
  const findMany = vi.fn(async ({ where, take }: {
    where: { botId: string; updateId?: { gte?: number }; type?: { in?: string[] } };
    take: number;
  }) => queue
    .filter((row) => row.botId === where.botId)
    .filter((row) => where.updateId?.gte === undefined || row.updateId >= where.updateId.gte)
    .filter((row) => !where.type?.in || where.type.in.includes(row.type))
    .sort((left, right) => left.updateId - right.updateId)
    .slice(0, take)
    .map((row) => ({ updateId: row.updateId, type: row.type, payload: row.payload, createdAt: row.createdAt })));

  const pollRecord = {
    id: pollId, botId, conversationId, messageId: "7e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f9",
    question: "Which colour?", options: [{ text: "Blue" }, { text: "Green" }],
    isAnonymous: true, allowsMultipleAnswers: false, isClosed: false,
    createdAt: now, closedAt: null,
    votes: [] as Array<{ optionIds: number[] }>,
  };
  const transactionContext = {
    bot: { update: updateCounter },
    botUpdate: { create: createUpdateRow },
  };
  const db = {
    bot: {
      findFirst: vi.fn().mockResolvedValue(bot),
      findMany: vi.fn().mockResolvedValue([bot]),
    },
    botUpdate: {
      create: createUpdateRow,
      deleteMany,
      findMany,
      count: vi.fn(async ({ where }: { where: { botId: string } }) =>
        queue.filter((row) => row.botId === where.botId).length),
    },
    user: {
      findFirst: vi.fn().mockResolvedValue({
        id: runtimeUserId,
        username: "helper_bot",
        displayName: "Helper",
        sallamGoNumber: "+999123456789",
        avatarKey: null,
        isBot: true,
      }),
    },
    conversation: {
      findFirst: vi.fn().mockResolvedValue({ id: conversationId, title: "Support", inviteCode: "invite-code-1234567890123456" }),
      findMany: vi.fn().mockResolvedValue([]),
    },
    conversationMember: {
      findFirst: vi.fn().mockResolvedValue({ id: "membership-id", role: "ADMIN", conversation: { type: "GROUP" } }),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      findMany: vi.fn().mockResolvedValue([]),
    },
    message: {
      findFirst: vi.fn().mockResolvedValue({
        id: "source-message", text: "Source text", kind: "TEXT", attachments: [],
      }),
    },
    botMessageMarkup: { upsert: vi.fn().mockResolvedValue({}) },
    botPoll: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        Object.assign(pollRecord, data);
        return { id: pollId };
      }),
      findUnique: vi.fn(async () => pollRecord),
      findFirst: vi.fn(async () => pollRecord.isClosed ? null : ({
        id: pollId, botId, conversationId, options: pollRecord.options,
        allowsMultipleAnswers: pollRecord.allowsMultipleAnswers, isAnonymous: pollRecord.isAnonymous,
      })),
      updateMany: vi.fn(async ({ data }: { data: { isClosed: boolean; closedAt: Date } }) => {
        if (pollRecord.isClosed) return { count: 0 };
        pollRecord.isClosed = data.isClosed;
        (pollRecord as { closedAt: Date | null }).closedAt = data.closedAt;
        return { count: 1 };
      }),
    },
    botPollVote: {
      upsert: vi.fn(async ({ create }: { create: { optionIds: number[] } }) => {
        pollRecord.votes = [{ optionIds: create.optionIds }];
        return {};
      }),
    },
    $transaction: vi.fn(async (callback: (tx: typeof transactionContext) => Promise<unknown>) => callback(transactionContext)),
    $disconnect: vi.fn().mockResolvedValue(undefined),
  };

  return { db, bot, queue, createUpdateRow, deleteMany, findMany };
}

function makeEnv(db: unknown): Env {
  const makeLimiter = () => ({ limit: vi.fn().mockResolvedValue({ success: true }) });
  const rateLimiter = makeLimiter();
  const pollRateLimiter = makeLimiter();
  const writeRateLimiter = makeLimiter();
  const mediaRateLimiter = makeLimiter();
  mocks.createDatabase.mockReturnValue(db);
  mocks.createReusableDatabase.mockReturnValue(db);
  return {
    APP_ENV: "test",
    ALLOWED_ORIGINS: "http://localhost:5173",
    DATABASE_URL: "postgresql://test.invalid/sallam",
    BOT_RUNTIME_ENABLED: "true",
    SALLAM_ACCESS_TOKEN_SECRET: "test-access-token-secret-at-least-32-characters",
    BOT_API_RATE_LIMITER: rateLimiter,
    BOT_API_POLL_RATE_LIMITER: pollRateLimiter,
    BOT_API_WRITE_RATE_LIMITER: writeRateLimiter,
    BOT_API_MEDIA_RATE_LIMITER: mediaRateLimiter,
  };
}

describe("Bot API end-to-end flow", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("reuses the isolate Prisma client for getMe, getWebhookInfo and getUpdates without disconnecting", async () => {
    const state = await makeState();
    const env = makeEnv(state.db);

    const getMe = await worker.fetch(new Request(
      "https://api.example.test/api/v1/bot-api/getMe",
      { headers: { authorization: `Bearer ${token}` } },
    ), env);
    const getWebhookInfo = await worker.fetch(new Request(
      "https://api.example.test/api/v1/bot-api/getWebhookInfo",
      { headers: { authorization: `Bearer ${token}` } },
    ), env);
    const getUpdates = await worker.fetch(new Request(
      "https://api.example.test/api/v1/bot-api/getUpdates?limit=1&timeout=0",
      { headers: { authorization: `Bearer ${token}` } },
    ), env);

    expect(getMe.status).toBe(200);
    expect(getWebhookInfo.status).toBe(200);
    expect(getUpdates.status).toBe(200);
    expect(mocks.createReusableDatabase).toHaveBeenCalledTimes(3);
    expect(mocks.createDatabase).not.toHaveBeenCalled();
    expect(state.db.$disconnect).not.toHaveBeenCalled();
    expect(env.BOT_API_RATE_LIMITER!.limit).toHaveBeenCalledTimes(3);
    expect(env.BOT_API_POLL_RATE_LIMITER!.limit).toHaveBeenCalledOnce();
  });

  it("sends a bot message over HTTP, creates incoming updates, polls them, and acknowledges only older offsets", async () => {
    const state = await makeState();
    const env = makeEnv(state.db);
    mocks.sendMessage.mockResolvedValue({
      id: "message-from-bot",
      conversationId,
      senderId: runtimeUserId,
      text: "Hello from the bot",
      duplicate: false,
      createdAt: "2026-12-28T08:00:01.000Z",
    });

    const sendResponse = await worker.fetch(new Request(
      "https://api.example.test/api/v1/bot-api/sendMessage",
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          chat_id: conversationId,
          text: "Hello from the bot",
          client_message_id: "bot-message-0001",
        }),
      },
    ), env);
    const sent = await sendResponse.json() as { success: boolean; data: { id: string } };

    expect(sendResponse.status).toBe(201);
    expect(sent.success).toBe(true);
    expect(sent.data.id).toBe("message-from-bot");
    expect(mocks.sendMessage).toHaveBeenCalledWith(
      {
        conversationId,
        clientMessageId: "bot-message-0001",
        text: "Hello from the bot",
        kind: "TEXT",
      },
      { sender: expect.objectContaining({ id: runtimeUserId }) },
    );

    const botService = new BotService(state.db as never, ownerId);
    const first = await botService.createUpdate(botId, {
      chat_id: conversationId,
      text: "First incoming message",
      message_id: "incoming-1",
      from_user_id: "human-user-1",
    }, "message");
    const second = await botService.createUpdate(botId, {
      chat_id: conversationId,
      text: "Second incoming message",
      message_id: "incoming-2",
      from_user_id: "human-user-2",
    }, "message");

    expect(first.update_id).toBe(1);
    expect(second.update_id).toBe(2);
    expect(state.createUpdateRow).toHaveBeenCalledTimes(2);

    const pollResponse = await worker.fetch(new Request(
      "https://api.example.test/api/v1/bot-api/getUpdates?offset=1&limit=10",
      { headers: { authorization: `Bearer ${token}` } },
    ), env);
    const polled = await pollResponse.json() as {
      success: boolean;
      data: Array<{ update_id: number; type: string; text: string }>;
    };

    expect(pollResponse.status).toBe(200);
    expect(polled.success).toBe(true);
    expect(polled.data.map((update) => update.update_id)).toEqual([1, 2]);
    expect(polled.data.map((update) => update.text)).toEqual([
      "First incoming message",
      "Second incoming message",
    ]);

    const acknowledgeResponse = await worker.fetch(new Request(
      "https://api.example.test/api/v1/bot-api/getUpdates?offset=2&limit=10",
      { headers: { authorization: `Bearer ${token}` } },
    ), env);
    const acknowledged = await acknowledgeResponse.json() as {
      success: boolean;
      data: Array<{ update_id: number }>;
    };

    expect(acknowledgeResponse.status).toBe(200);
    expect(acknowledged.data.map((update) => update.update_id)).toEqual([2]);
    expect(state.queue.map((update) => update.updateId)).toEqual([2]);
    expect(state.deleteMany).toHaveBeenCalledWith({
      where: { botId, updateId: { lt: 2 } },
    });
  });

  it("wakes an HTTP long poll when a new update is enqueued", async () => {
    const state = await makeState();
    const env = makeEnv(state.db);
    const botService = new BotService(state.db as never, ownerId);
    const pendingResponse = worker.fetch(new Request(
      "https://api.example.test/api/v1/bot-api/getUpdates?limit=10&timeout=2",
      { headers: { authorization: `Bearer ${token}` } },
    ), env);

    const firstQueryDeadline = Date.now() + 1000;
    while (state.findMany.mock.calls.length === 0 && Date.now() < firstQueryDeadline) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    expect(state.findMany).toHaveBeenCalledOnce();

    await botService.createUpdate(botId, {
      chat_id: conversationId,
      text: "Arrived while polling",
      message_id: "incoming-long-poll",
      from_user_id: "human-user-3",
    }, "message");

    const response = await pendingResponse;
    const body = await response.json() as {
      success: boolean;
      data: Array<{ update_id: number; text: string }>;
    };
    expect(response.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.data).toMatchObject([{ update_id: 1, text: "Arrived while polling" }]);
  });

  it("queues my_chat_member when the bot leaves a group through HTTP", async () => {
    const state = await makeState();
    const env = makeEnv(state.db);

    const leaveResponse = await worker.fetch(new Request(
      "https://api.example.test/api/v1/bot-api/leaveChat",
      {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ chat_id: conversationId }),
      },
    ), env);
    expect(leaveResponse.status).toBe(200);
    expect(state.queue).toHaveLength(1);
    expect(state.queue[0]).toMatchObject({
      type: "my_chat_member",
      payload: {
        type: "my_chat_member",
        my_chat_member: {
          old_chat_member: { status: "administrator" },
          new_chat_member: { status: "left" },
        },
      },
    });

    const pollResponse = await worker.fetch(new Request(
      "https://api.example.test/api/v1/bot-api/getUpdates?allowed_updates=%5B%22my_chat_member%22%5D",
      { headers: { authorization: `Bearer ${token}` } },
    ), env);
    const polled = await pollResponse.json() as { data: Array<{ type: string }> };
    expect(pollResponse.status).toBe(200);
    expect(polled.data).toMatchObject([{ type: "my_chat_member" }]);
  });

  it("immediately dispatches queued my_chat_member updates to webhook bots", async () => {
    const state = await makeState("https://bot.example.test/webhook");
    const env = makeEnv(state.db);
    const pending: Promise<unknown>[] = [];
    const ctx = { waitUntil: (promise: Promise<unknown>) => { pending.push(promise); } } as ExecutionContext;
    const delivery = vi.spyOn(BotService.prototype, "deliverWebhook").mockResolvedValue({ ok: true } as never);

    const response = await worker.fetch(new Request(
      "https://api.example.test/api/v1/bot-api/leaveChat",
      {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ chat_id: conversationId }),
      },
    ), env, ctx);

    expect(response.status).toBe(200);
    expect(state.queue).toHaveLength(1);
    expect(pending.length).toBeGreaterThan(0);
    await Promise.all(pending);
    expect(delivery).toHaveBeenCalledWith(botId);
    delivery.mockRestore();
  });

  it("sends a reply keyboard through the HTTP sendMessage flow", async () => {
    const state = await makeState();
    const env = makeEnv(state.db);
    mocks.sendMessage.mockResolvedValue({
      id: "message-with-keyboard", conversationId, senderId: runtimeUserId,
      text: "Choose an option", duplicate: false, createdAt: "2026-12-30T08:00:01.000Z",
    });
    const markup = { keyboard: [["Start", "Help"]], resize_keyboard: true, one_time_keyboard: true };

    const response = await worker.fetch(new Request(
      "https://api.example.test/api/v1/bot-api/sendMessage",
      {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({
          chat_id: conversationId, text: "Choose an option",
          client_message_id: "bot-keyboard-0001", reply_markup: markup,
        }),
      },
    ), env);
    const body = await response.json() as { data: { reply_markup: unknown } };
    expect(response.status).toBe(201);
    expect(body.data.reply_markup).toEqual(markup);
    expect(state.db.botMessageMarkup.upsert)
      .toHaveBeenCalledWith(expect.objectContaining({
        create: expect.objectContaining({ botId, conversationId, replyMarkup: markup }),
      }));
  });

  it("exports the existing group invite link through HTTP without rotating it", async () => {
    const state = await makeState();
    const env = makeEnv(state.db);
    const response = await worker.fetch(new Request(
      "https://api.example.test/api/v1/bot-api/exportChatInviteLink",
      {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ chat_id: conversationId }),
      },
    ), env);
    const body = await response.json() as { data: { invite_link: string } };
    expect(response.status).toBe(200);
    expect(body.data.invite_link).toBe("https://sallam-go.lovable.app/invite/invite-code-1234567890123456");
    expect(state.db.conversation.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: conversationId, type: "GROUP" },
    }));
  });

  it("forwards and copies a plaintext message through HTTP with distinct forwarded metadata", async () => {
    const state = await makeState();
    const env = makeEnv(state.db);
    const sourceChatId = "7e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f8";
    state.db.conversation.findMany.mockResolvedValue([
      { id: sourceChatId, encryptionMode: "PLAINTEXT" },
      { id: conversationId, encryptionMode: "PLAINTEXT" },
    ]);
    mocks.sendMessage.mockResolvedValue({
      id: "transferred-message", conversationId, senderId: runtimeUserId,
      text: "Source text", duplicate: false, createdAt: "2026-12-30T08:00:01.000Z",
    });

    for (const [method, forwarded] of [["forwardMessage", true], ["copyMessage", false]] as const) {
      const response = await worker.fetch(new Request(
        `https://api.example.test/api/v1/bot-api/${method}`,
        {
          method: "POST",
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: JSON.stringify({
            from_chat_id: ` ${sourceChatId} `, chat_id: ` ${conversationId} `, message_id: "7e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f9",
            client_message_id: `bot-transfer-${method}`,
          }),
        },
      ), env);
      expect(response.status).toBe(201);
      expect(mocks.sendMessage).toHaveBeenLastCalledWith(expect.objectContaining({
        conversationId, text: "Source text", isForwarded: forwarded,
      }), expect.objectContaining({ sender: expect.objectContaining({ id: runtimeUserId }) }), undefined);
    }
  });

  it("keeps webhook and polling mutually exclusive over the HTTP route", async () => {
    const state = await makeState("https://bot.example.test/webhook");
    const env = makeEnv(state.db);

    const response = await worker.fetch(new Request(
      "https://api.example.test/api/v1/bot-api/getUpdates?timeout=25",
      { headers: { authorization: `Bearer ${token}` } },
    ), env);

    expect(response.status).toBe(409);
    expect(state.findMany).not.toHaveBeenCalled();
  });


  it("dispatches edited_message only after a successful human HTTP PATCH", async () => {
    const state = await makeState();
    const env = makeEnv(state.db);
    const messageId = "7e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f8";
    const humanId = "7e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f9";
    const createdAt = new Date("2026-12-29T08:00:00.000Z");
    const editedAt = new Date("2026-12-29T08:10:00.000Z");
    mocks.authenticate.mockResolvedValue({ userId: humanId, sessionId: "session-1", deviceId: "device-1" });
    mocks.editMessage.mockResolvedValue({
      id: messageId, conversationId, senderId: humanId, kind: "TEXT",
      text: "Edited through HTTP", createdAt, editedAt,
    });
    mocks.loadFullMessage.mockResolvedValue({ id: messageId, conversationId, senderId: humanId, receipts: [] });
    const dispatch = vi.fn().mockResolvedValue(undefined);
    mocks.createBotMessageEditDispatcher.mockReturnValue(dispatch);
    const pending: Promise<unknown>[] = [];
    const ctx = { waitUntil: (promise: Promise<unknown>) => { pending.push(promise); } } as ExecutionContext;

    const response = await worker.fetch(new Request(
      `https://api.example.test/api/v1/messages/${messageId}`,
      {
        method: "PATCH",
        headers: { authorization: "Bearer test-access-token", "content-type": "application/json" },
        body: JSON.stringify({ text: "Edited through HTTP" }),
      },
    ), env, ctx);

    expect(response.status).toBe(200);
    expect(mocks.editMessage).toHaveBeenCalledWith(messageId, { text: "Edited through HTTP" });
    expect(mocks.createBotMessageEditDispatcher).toHaveBeenCalledWith(state.db, true);
    await Promise.all(pending);
    expect(dispatch).toHaveBeenCalledWith({
      senderId: humanId, conversationId, messageId, text: "Edited through HTTP",
      createdAt: createdAt.toISOString(), editedAt: editedAt.toISOString(),
    });
  });

  it("does not dispatch edited_message when an HTTP edit fails or a message is deleted", async () => {
    const state = await makeState();
    const env = makeEnv(state.db);
    const messageId = "7e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f8";
    mocks.authenticate.mockResolvedValue({ userId: "human-user", sessionId: "session-1", deviceId: "device-1" });
    const dispatch = vi.fn().mockResolvedValue(undefined);
    mocks.createBotMessageEditDispatcher.mockReturnValue(dispatch);
    const pending: Promise<unknown>[] = [];
    const ctx = { waitUntil: (promise: Promise<unknown>) => { pending.push(promise); } } as ExecutionContext;

    mocks.editMessage.mockRejectedValueOnce(new Error("edit rejected"));
    const failedEdit = await worker.fetch(new Request(
      `https://api.example.test/api/v1/messages/${messageId}`,
      {
        method: "PATCH",
        headers: { authorization: "Bearer test-access-token", "content-type": "application/json" },
        body: JSON.stringify({ text: "Not saved" }),
      },
    ), env, ctx);
    expect(failedEdit.status).toBe(500);

    mocks.deleteMessage.mockResolvedValueOnce({
      id: messageId, conversationId, senderId: "human-user", deletedAt: new Date().toISOString(),
    });
    mocks.loadFullMessage.mockResolvedValueOnce({ id: messageId, conversationId, senderId: "human-user", receipts: [] });
    const deleted = await worker.fetch(new Request(
      `https://api.example.test/api/v1/messages/${messageId}`,
      { method: "DELETE", headers: { authorization: "Bearer test-access-token" } },
    ), env, ctx);
    expect(deleted.status).toBe(200);
    await Promise.all(pending);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("persists one edited_message update through the real dispatcher after HTTP PATCH", async () => {
    const state = await makeState();
    const env = makeEnv(state.db);
    const messageId = "7e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f8";
    const humanId = "7e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f9";
    const createdAt = new Date("2026-12-29T08:00:00.000Z");
    const editedAt = new Date("2026-12-29T08:10:00.000Z");
    mocks.authenticate.mockResolvedValue({ userId: humanId, sessionId: "session-1", deviceId: "device-1" });
    mocks.editMessage.mockResolvedValue({
      id: messageId, conversationId, senderId: humanId, kind: "TEXT",
      text: "Persisted edited text", createdAt, editedAt,
    });
    mocks.loadFullMessage.mockResolvedValue({ id: messageId, conversationId, senderId: humanId, receipts: [] });
    state.db.user.findFirst.mockResolvedValue({ id: humanId, username: "human", displayName: "Human", sallamGoNumber: "+999000000001", avatarKey: null, isBot: false });
    state.db.conversation.findFirst.mockResolvedValue({
      id: conversationId,
      members: [{ userId: humanId }, { userId: runtimeUserId }],
    });
    const actual = await vi.importActual<typeof import("./bot-message-edit-dispatch")>("./bot-message-edit-dispatch");
    mocks.createBotMessageEditDispatcher.mockImplementationOnce(actual.createBotMessageEditDispatcher as never);
    const pending: Promise<unknown>[] = [];
    const ctx = { waitUntil: (promise: Promise<unknown>) => { pending.push(promise); } } as ExecutionContext;

    const response = await worker.fetch(new Request(
      `https://api.example.test/api/v1/messages/${messageId}`,
      {
        method: "PATCH",
        headers: { authorization: "Bearer test-access-token", "content-type": "application/json" },
        body: JSON.stringify({ text: "Persisted edited text" }),
      },
    ), env, ctx);

    expect(response.status).toBe(200);
    await Promise.all(pending);
    expect(state.queue).toHaveLength(1);
    expect(state.queue[0]).toMatchObject({
      botId,
      updateId: 1,
      type: "edited_message",
      payload: {
        update_id: 1,
        type: "edited_message",
        chat_id: conversationId,
        message_id: messageId,
        from_user_id: humanId,
        text: "Persisted edited text",
        created_at: createdAt.toISOString(),
        edited_at: editedAt.toISOString(),
      },
    });
    expect(state.createUpdateRow).toHaveBeenCalledOnce();
  });

  it("does not persist edited_message for an encrypted HTTP edit", async () => {
    const state = await makeState();
    const env = makeEnv(state.db);
    const messageId = "7e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f8";
    const humanId = "7e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f9";
    mocks.authenticate.mockResolvedValue({ userId: humanId, sessionId: "session-1", deviceId: "device-1" });
    mocks.editMessage.mockResolvedValue({
      id: messageId, conversationId, senderId: humanId, kind: "TEXT",
      text: "Encrypted edit must stay private", createdAt: new Date("2026-12-29T08:00:00.000Z"),
      editedAt: new Date("2026-12-29T08:10:00.000Z"),
    });
    mocks.loadFullMessage.mockResolvedValue({ id: messageId, conversationId, senderId: humanId, receipts: [] });
    state.db.user.findFirst.mockResolvedValue({ id: humanId, username: "human", displayName: "Human", sallamGoNumber: "+999000000001", avatarKey: null, isBot: false });
    state.db.conversation.findFirst.mockResolvedValue(null);
    const actual = await vi.importActual<typeof import("./bot-message-edit-dispatch")>("./bot-message-edit-dispatch");
    mocks.createBotMessageEditDispatcher.mockImplementationOnce(actual.createBotMessageEditDispatcher as never);
    const pending: Promise<unknown>[] = [];
    const ctx = { waitUntil: (promise: Promise<unknown>) => { pending.push(promise); } } as ExecutionContext;

    const response = await worker.fetch(new Request(
      `https://api.example.test/api/v1/messages/${messageId}`,
      {
        method: "PATCH",
        headers: { authorization: "Bearer test-access-token", "content-type": "application/json" },
        body: JSON.stringify({ text: "Encrypted edit must stay private" }),
      },
    ), env, ctx);

    expect(response.status).toBe(200);
    await Promise.all(pending);
    expect(state.db.conversation.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ encryptionMode: "PLAINTEXT" }),
    }));
    expect(state.db.bot.findMany).not.toHaveBeenCalled();
    expect(state.queue).toHaveLength(0);
    expect(state.createUpdateRow).not.toHaveBeenCalled();
  });

  it("does not schedule edited_message for an HTTP edit without text", async () => {
    const state = await makeState();
    const env = makeEnv(state.db);
    const messageId = "7e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f8";
    mocks.authenticate.mockResolvedValue({ userId: "human-user", sessionId: "session-1", deviceId: "device-1" });
    mocks.editMessage.mockResolvedValue({
      id: messageId, conversationId, senderId: "human-user", kind: "IMAGE",
      text: null, createdAt: new Date("2026-12-29T08:00:00.000Z"),
      editedAt: new Date("2026-12-29T08:10:00.000Z"),
    });
    mocks.loadFullMessage.mockResolvedValue({ id: messageId, conversationId, senderId: "human-user", receipts: [] });
    const pending: Promise<unknown>[] = [];
    const ctx = { waitUntil: (promise: Promise<unknown>) => { pending.push(promise); } } as ExecutionContext;

    const response = await worker.fetch(new Request(
      `https://api.example.test/api/v1/messages/${messageId}`,
      {
        method: "PATCH",
        headers: { authorization: "Bearer test-access-token", "content-type": "application/json" },
        body: JSON.stringify({ text: "Ignored for non-text message" }),
      },
    ), env, ctx);

    expect(response.status).toBe(200);
    await Promise.all(pending);
    expect(mocks.createBotMessageEditDispatcher).not.toHaveBeenCalled();
    expect(state.queue).toHaveLength(0);
  });

  it("returns both edited_message and my_chat_member when both are allowed", async () => {
    const state = await makeState();
    const env = makeEnv(state.db);
    const botService = new BotService(state.db as never, ownerId);
    await botService.createUpdate(botId, {
      chat_id: conversationId, text: "Edited update", message_id: "edited-message-1",
      from_user_id: "human-user-1", edited_at: "2026-12-30T08:00:00.000Z",
    }, "edited_message");

    const leaveResponse = await worker.fetch(new Request(
      "https://api.example.test/api/v1/bot-api/leaveChat",
      {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ chat_id: conversationId }),
      },
    ), env);
    expect(leaveResponse.status).toBe(200);

    const pollResponse = await worker.fetch(new Request(
      "https://api.example.test/api/v1/bot-api/getUpdates?allowed_updates=%5B%22edited_message%22%2C%22my_chat_member%22%5D",
      { headers: { authorization: `Bearer ${token}` } },
    ), env);
    const polled = await pollResponse.json() as { data: Array<{ type: string }> };
    expect(pollResponse.status).toBe(200);
    expect(polled.data.map((update) => update.type)).toEqual(["edited_message", "my_chat_member"]);
  });

  it("runs sendPoll, authenticated vote, getUpdates and stopPoll over HTTP", async () => {
    const state = await makeState();
    const env = makeEnv(state.db);
    const pending: Promise<unknown>[] = [];
    const ctx = { waitUntil: (promise: Promise<unknown>) => { pending.push(promise); } } as ExecutionContext;
    mocks.sendMessage.mockResolvedValue({
      id: "7e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f9",
      conversationId, senderId: runtimeUserId, text: "Which colour?\n\n1. Blue\n2. Green",
      duplicate: false, createdAt: "2026-12-28T08:00:01.000Z",
    });

    const sent = await worker.fetch(new Request(
      "https://api.example.test/api/v1/bot-api/sendPoll",
      { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ chat_id: conversationId, question: "Which colour?", options: ["Blue", "Green"] }) },
    ), env, ctx);
    const sentBody = await sent.json() as { data: { id: string; poll: { id: string; options: Array<{ text: string; voter_count: number }> } } };
    expect(sent.status).toBe(201);
    expect(sentBody.data.poll.id).toBe(pollId);
    expect(sentBody.data.poll.options).toEqual([{ text: "Blue", voter_count: 0 }, { text: "Green", voter_count: 0 }]);

    const humanId = "7e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2fa";
    mocks.authenticate.mockResolvedValue({ userId: humanId, sessionId: "session-1", deviceId: "device-1" });
    state.db.conversationMember.findMany.mockResolvedValue([{ userId: humanId }, { userId: runtimeUserId }]);
    const vote = await worker.fetch(new Request(
      `https://api.example.test/api/v1/polls/${pollId}/vote`,
      { method: "POST", headers: { authorization: "Bearer test-access-token", "content-type": "application/json" },
        body: JSON.stringify({ option_ids: [1] }) },
    ), env, ctx);
    expect(vote.status).toBe(200);
    expect(state.db.botPollVote.upsert).toHaveBeenCalledOnce();
    expect(state.queue.map((update) => update.type)).toEqual(["poll", "poll_answer"]);
    expect(state.queue[1]!.payload).not.toHaveProperty("user_id");

    const updates = await worker.fetch(new Request(
      "https://api.example.test/api/v1/bot-api/getUpdates?allowed_updates=%5B%22poll%22%2C%22poll_answer%22%5D",
      { headers: { authorization: `Bearer ${token}` } },
    ), env);
    const updatesBody = await updates.json() as { data: Array<{ type: string }> };
    expect(updates.status).toBe(200);
    expect(updatesBody.data.map((update) => update.type)).toEqual(["poll", "poll_answer"]);

    const stopped = await worker.fetch(new Request(
      "https://api.example.test/api/v1/bot-api/stopPoll",
      { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ message_id: "7e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f9" }) },
    ), env, ctx);
    const stoppedBody = await stopped.json() as { data: { is_closed: boolean } };
    expect(stopped.status).toBe(200);
    expect(stoppedBody.data.is_closed).toBe(true);
    await Promise.all(pending);
  });

});
