import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  createDatabase: vi.fn(),
  sendMessage: vi.fn(),
}));

vi.mock("./database", () => ({
  classifyDatabaseEndpoint: vi.fn(),
  createDatabase: mocks.createDatabase,
  createReusableDatabase: mocks.createDatabase,
}));

vi.mock("./chat-service", () => ({
  ChatService: class {
    sendMessage(...args: unknown[]) {
      return mocks.sendMessage(...args);
    }
  },
}));

import worker, { type Env } from "../index";
import { hashOpaqueToken } from "./auth-crypto";
import { BotService } from "./bot-service";

const token = "sgo_bot_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789abcdefghijk";
const botId = "7e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f4";
const runtimeUserId = "7e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f5";
const ownerId = "7e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f6";
const conversationId = "7e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f7";

async function makeState() {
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
    webhookUrl: null,
    webhookSecretHash: null,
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

  const transactionContext = {
    bot: { update: updateCounter },
    botUpdate: { create: createUpdateRow },
  };
  const db = {
    bot: {
      findFirst: vi.fn().mockResolvedValue(bot),
      findMany: vi.fn().mockResolvedValue([bot]),
    },
    botUpdate: { create: createUpdateRow, deleteMany, findMany },
    user: {
      findFirst: vi.fn().mockResolvedValue({
        id: runtimeUserId,
        username: "helper_bot",
        displayName: "Helper",
        sallamGoNumber: "+999123456789",
        avatarKey: null,
      }),
    },
    $transaction: vi.fn(async (callback: (tx: typeof transactionContext) => Promise<unknown>) => callback(transactionContext)),
    $disconnect: vi.fn().mockResolvedValue(undefined),
  };

  return { db, bot, queue, createUpdateRow, deleteMany, findMany };
}

function makeEnv(db: unknown): Env {
  const limiter = { limit: vi.fn().mockResolvedValue({ success: true }) };
  mocks.createDatabase.mockReturnValue(db);
  return {
    APP_ENV: "test",
    ALLOWED_ORIGINS: "http://localhost:5173",
    DATABASE_URL: "postgresql://test.invalid/sallam",
    BOT_RUNTIME_ENABLED: "true",
    BOT_API_RATE_LIMITER: limiter,
    BOT_API_POLL_RATE_LIMITER: limiter,
    BOT_API_WRITE_RATE_LIMITER: limiter,
    BOT_API_MEDIA_RATE_LIMITER: limiter,
  };
}

describe("Bot API end-to-end flow", () => {
  beforeEach(() => {
    vi.clearAllMocks();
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

    vi.useFakeTimers();
    try {
      const pendingResponse = worker.fetch(new Request(
        "https://api.example.test/api/v1/bot-api/getUpdates?limit=10&timeout=2",
        { headers: { authorization: `Bearer ${token}` } },
      ), env);
      for (let index = 0; index < 10; index += 1) await Promise.resolve();
      expect(state.findMany).toHaveBeenCalledOnce();

      await vi.advanceTimersByTimeAsync(250);
      await botService.createUpdate(botId, {
        chat_id: conversationId,
        text: "Arrived while polling",
        message_id: "incoming-long-poll",
        from_user_id: "human-user-3",
      }, "message");
      await vi.advanceTimersByTimeAsync(500);

      const response = await pendingResponse;
      const body = await response.json() as {
        success: boolean;
        data: Array<{ update_id: number; text: string }>;
      };
      expect(response.status).toBe(200);
      expect(body.success).toBe(true);
      expect(body.data).toMatchObject([{ update_id: 1, text: "Arrived while polling" }]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps webhook and polling mutually exclusive over the HTTP route", async () => {
    const state = await makeState();
    state.bot.webhookUrl = "https://bot.example.test/webhook";
    const env = makeEnv(state.db);

    const response = await worker.fetch(new Request(
      "https://api.example.test/api/v1/bot-api/getUpdates?timeout=25",
      { headers: { authorization: `Bearer ${token}` } },
    ), env);

    expect(response.status).toBe(409);
    expect(state.findMany).not.toHaveBeenCalled();
  });

});
