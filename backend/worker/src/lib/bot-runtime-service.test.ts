import { describe, expect, it, vi } from "vitest";
import { Prisma } from "../generated/prisma/client";
import { hashOpaqueToken } from "./auth-crypto";
import { BotRuntimeService, enqueueBotChatMemberUpdate, isolateBotUpdateFailure, normalizeBotAllowedUpdates, requireBotClientMessageId } from "./bot-runtime-service";

const token = "sgo_bot_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789abcdefghijk";
const bot = {
  id: "7e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f4",
  runtimeUserId: "7e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f5",
  username: "helper_bot",
  displayName: "Helper",
  about: "Test bot",
  isActive: true,
  apiTokenHash: null as string | null,
  apiTokenPrefix: token.slice(0, 16),
  apiTokenRevokedAt: null,
  webhookUrl: null as string | null,
  webhookLastStatus: null as number | null,
  webhookLastError: null as string | null,
  webhookLastDeliveryAt: null as Date | null,
  nextUpdateId: 1,
};

describe("SALLAM bot membership updates", () => {
  it("queues a privacy-safe my_chat_member update with a monotonic ID", async () => {
    const createdAt = new Date("2026-12-30T10:00:00.000Z");
    const create = vi.fn().mockImplementation(async ({ data }: {
      data: { botId: string; updateId: number; type: string; payload: Record<string, unknown> };
    }) => ({ ...data, createdAt }));
    const transaction = {
      bot: { update: vi.fn().mockResolvedValue({ nextUpdateId: 2 }) },
      botUpdate: { create },
    };
    const db = {
      bot: {
        findFirst: vi.fn().mockResolvedValue({
          id: bot.id, runtimeUserId: bot.runtimeUserId, username: bot.username,
          displayName: bot.displayName, webhookUrl: null, webhookSecretHash: null,
        }),
      },
      conversation: {
        findFirst: vi.fn().mockResolvedValue({ id: "7e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f6", title: "Support" }),
      },
      user: {
        findFirst: vi.fn()
          .mockResolvedValueOnce({
            id: bot.runtimeUserId, username: bot.username, displayName: bot.displayName, isBot: true,
          })
          .mockResolvedValueOnce({
            id: "7e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f7", username: "owner", displayName: "Owner", isBot: false,
          }),
      },
      $transaction: vi.fn(async (callback: (tx: typeof transaction) => Promise<unknown>) => callback(transaction)),
    } as never;

    const result = await enqueueBotChatMemberUpdate(db, {
      botId: bot.id,
      conversationId: "7e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f6",
      actorUserId: "7e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f7",
      oldStatus: "left",
      newStatus: "member",
    });

    expect(result).toEqual({ update_id: 1, webhook: false });
    expect(create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        botId: bot.id,
        updateId: 1,
        type: "my_chat_member",
        payload: expect.objectContaining({
          update_id: 1,
          type: "my_chat_member",
          my_chat_member: expect.objectContaining({
            chat: { id: "7e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f6", type: "group", title: "Support" },
            from: { id: "7e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f7", is_bot: false, username: "owner", first_name: "Owner" },
            old_chat_member: { user: { id: bot.runtimeUserId, is_bot: true, username: bot.username, first_name: bot.displayName }, status: "left" },
            new_chat_member: { user: { id: bot.runtimeUserId, is_bot: true, username: bot.username, first_name: bot.displayName }, status: "member" },
          }),
        }),
      }),
    });
    expect(JSON.stringify(create.mock.calls[0]?.[0])).not.toContain("email");
  });
});

describe("SALLAM bot runtime polling", () => {
  it("authenticates the exact bot token and returns only public bot metadata", async () => {
    bot.apiTokenHash = await hashOpaqueToken(token);
    const db = {
      bot: { findMany: vi.fn().mockResolvedValue([{ ...bot }]) },
    } as never;
    const runtime = await BotRuntimeService.authenticate(db, `Bearer ${token}`);
    expect(runtime.getMe()).toMatchObject({
      id: bot.id, is_bot: true, username: bot.username, first_name: bot.displayName,
      can_join_groups: true, can_read_all_group_messages: true,
      supports_inline_queries: true,
    });
    expect(JSON.stringify(runtime.getMe())).not.toContain(token);
  });

  it("authenticates the correct token when lookup prefixes collide", async () => {
    const wrongToken = token.slice(0, 16) + "Z" + token.slice(17);
    const candidates = [
      { ...bot, apiTokenHash: await hashOpaqueToken(wrongToken) },
      { ...bot, apiTokenHash: await hashOpaqueToken(token) },
    ];
    const findMany = vi.fn().mockResolvedValue(candidates);
    const db = { bot: { findMany } } as never;
    const runtime = await BotRuntimeService.authenticate(db, `Bearer ${token}`);
    expect(runtime.getMe()).toMatchObject({ id: bot.id, username: bot.username });
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { apiTokenPrefix: token.slice(0, 16), isActive: true, apiTokenRevokedAt: null, apiTokenHash: { not: null }, owner: { is: { isActive: true, isBot: false } } },
    }));
  });

  it("rejects bot tokens when the owning human account is inactive", async () => {
    const findMany = vi.fn().mockResolvedValue([]);
    const db = { bot: { findMany } } as never;
    await expect(BotRuntimeService.authenticate(db, `Bearer ${token}`)).rejects.toMatchObject({ status: 401 });
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        owner: { is: { isActive: true, isBot: false } },
      }),
    }));
  });

  it("rejects missing, malformed, and incorrect tokens", async () => {
    const db = { bot: { findMany: vi.fn().mockResolvedValue([{ ...bot }]) } } as never;
    await expect(BotRuntimeService.authenticate(db, null)).rejects.toThrow();
    await expect(BotRuntimeService.authenticate(db, "Bearer sgo_bot_short")).rejects.toThrow();
    bot.apiTokenHash = await hashOpaqueToken(token);
    await expect(BotRuntimeService.authenticate(db, "Bearer sgo_bot_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789abcdefghijX")).rejects.toThrow();
  });

  it("acknowledges older updates by offset and returns ordered updates", async () => {
    bot.apiTokenHash = await hashOpaqueToken(token);
    const deleteMany = vi.fn().mockResolvedValue({ count: 2 });
    const findMany = vi.fn().mockResolvedValue([
      {
        updateId: 8,
        type: "message",
        payload: { chat_id: "chat-1", text: "hello", created_at: "2026-01-01T00:00:00.000Z" },
        createdAt: new Date("2026-01-01T00:00:05.000Z"),
      },
    ]);
    const db = {
      bot: { findMany: vi.fn().mockResolvedValue([{ ...bot }]) },
      botUpdate: { deleteMany, findMany },
    } as never;
    const runtime = await BotRuntimeService.authenticate(db, `Bearer ${token}`);
    const updates = await runtime.getUpdates("8", "10");
    expect(deleteMany).toHaveBeenCalledWith({ where: { botId: bot.id, updateId: { lt: 8 } } });
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { botId: bot.id, updateId: { gte: 8 } },
      orderBy: { updateId: "asc" }, take: 10,
    }));
    expect(updates).toMatchObject([{
      update_id: 8,
      type: "message",
      chat_id: "chat-1",
      text: "hello",
      created_at: "2026-01-01T00:00:00.000Z",
    }]);
  });

  it("does not allow polling while a webhook is configured", async () => {
    bot.apiTokenHash = await hashOpaqueToken(token);
    bot.webhookUrl = "https://example.com/hook";
    const db = { bot: { findMany: vi.fn().mockResolvedValue([{ ...bot }]) } } as never;
    const runtime = await BotRuntimeService.authenticate(db, `Bearer ${token}`);
    await expect(runtime.getUpdates(null, null)).rejects.toThrow("Disable the webhook");
    bot.webhookUrl = null;
  });

  it("accepts the five supported update types and rejects unsupported types", async () => {
    bot.apiTokenHash = await hashOpaqueToken(token);
    const findMany = vi.fn().mockResolvedValue([]);
    const db = {
      bot: { findMany: vi.fn().mockResolvedValue([{ ...bot }]) },
      botUpdate: { findMany, deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
    } as never;
    const runtime = await BotRuntimeService.authenticate(db, `Bearer ${token}`);

    const supported = ["message", "edited_message", "callback_query", "inline_query", "my_chat_member"];
    await runtime.getUpdates(null, "100", JSON.stringify(supported));
    expect(findMany).toHaveBeenLastCalledWith(expect.objectContaining({
      where: { botId: bot.id, type: { in: supported } },
    }));

    await expect(runtime.getUpdates(null, "100", JSON.stringify(["channel_post"])))
      .rejects.toMatchObject({ status: 422 });
    await expect(runtime.getUpdates(null, "100", JSON.stringify(["message", 7])))
      .rejects.toMatchObject({ status: 422 });
    expect(findMany).toHaveBeenCalledOnce();
  });

  it("treats an empty allowed_updates array as all supported update types", async () => {
    bot.apiTokenHash = await hashOpaqueToken(token);
    const findMany = vi.fn().mockResolvedValue([]);
    const db = {
      bot: { findMany: vi.fn().mockResolvedValue([{ ...bot }]) },
      botUpdate: { findMany, deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
    } as never;
    const runtime = await BotRuntimeService.authenticate(db, `Bearer ${token}`);
    await runtime.getUpdates(null, "100", "[]");
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { botId: bot.id },
    }));
  });

  it("validates offset and limit before querying", async () => {
    bot.apiTokenHash = await hashOpaqueToken(token);
    const db = { bot: { findMany: vi.fn().mockResolvedValue([{ ...bot }]) } } as never;
    const runtime = await BotRuntimeService.authenticate(db, `Bearer ${token}`);
    await expect(runtime.getUpdates("-1", "100")).rejects.toThrow();
    await expect(runtime.getUpdates(null, "101")).rejects.toThrow();
  });

  it("returns immediately when an update arrives during long polling", async () => {
    bot.apiTokenHash = await hashOpaqueToken(token);
    const update = {
      updateId: 9,
      type: "message",
      payload: { chat_id: "chat-1", text: "arrived" },
      createdAt: new Date("2026-01-01T00:00:05.000Z"),
    };
    const deleteMany = vi.fn().mockResolvedValue({ count: 1 });
    const findMany = vi.fn().mockResolvedValueOnce([]).mockResolvedValueOnce([update]);
    const db = {
      bot: { findMany: vi.fn().mockResolvedValue([{ ...bot }]) },
      botUpdate: { findMany, deleteMany },
    } as never;
    const runtime = await BotRuntimeService.authenticate(db, `Bearer ${token}`);

    vi.useFakeTimers();
    try {
      const pending = runtime.getUpdates("9", "10", null, "5");
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(250);
      const updates = await pending;
      expect(deleteMany).toHaveBeenCalledOnce();
      expect(findMany).toHaveBeenCalledTimes(2);
      expect(updates).toMatchObject([{ update_id: 9, type: "message", chat_id: "chat-1", text: "arrived" }]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("returns an empty array when the long-poll timeout expires", async () => {
    bot.apiTokenHash = await hashOpaqueToken(token);
    const findMany = vi.fn().mockResolvedValue([]);
    const db = {
      bot: { findMany: vi.fn().mockResolvedValue([{ ...bot }]) },
      botUpdate: { findMany, deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
    } as never;
    const runtime = await BotRuntimeService.authenticate(db, `Bearer ${token}`);

    vi.useFakeTimers();
    try {
      const pending = runtime.getUpdates(null, "10", null, "2");
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(2000);
      await expect(pending).resolves.toEqual([]);
      expect(findMany.mock.calls.length).toBeGreaterThan(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops waiting when the client aborts the long-poll request", async () => {
    bot.apiTokenHash = await hashOpaqueToken(token);
    const findMany = vi.fn().mockResolvedValue([]);
    const db = {
      bot: { findMany: vi.fn().mockResolvedValue([{ ...bot }]) },
      botUpdate: { findMany, deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
    } as never;
    const runtime = await BotRuntimeService.authenticate(db, `Bearer ${token}`);
    const controller = new AbortController();

    vi.useFakeTimers();
    try {
      const pending = runtime.getUpdates(null, "10", null, "10", controller.signal);
      await Promise.resolve();
      controller.abort();
      await expect(pending).resolves.toEqual([]);
      expect(findMany).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it("rejects long-poll timeouts outside the supported range", async () => {
    bot.apiTokenHash = await hashOpaqueToken(token);
    const findMany = vi.fn();
    const db = {
      bot: { findMany: vi.fn().mockResolvedValue([{ ...bot }]) },
      botUpdate: { findMany, deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
    } as never;
    const runtime = await BotRuntimeService.authenticate(db, `Bearer ${token}`);
    await expect(runtime.getUpdates(null, "10", null, "26")).rejects.toMatchObject({ status: 422 });
    expect(findMany).not.toHaveBeenCalled();
  });


});


describe("SALLAM bot runtime getChat", () => {
  it("returns only metadata for a chat where the bot is an active member", async () => {
    bot.apiTokenHash = await hashOpaqueToken(token);
    const findFirst = vi.fn().mockResolvedValue({
      id: "7e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f6",
      type: "GROUP",
      title: "Announcements",
      description: "Updates",
      createdAt: new Date("2026-01-01T00:00:00Z"),
      _count: { members: 12 },
    });
    const db = {
      bot: { findMany: vi.fn().mockResolvedValue([{ ...bot }]) },
      conversation: { findFirst },
    } as never;
    const runtime = await BotRuntimeService.authenticate(db, `Bearer ${token}`);
    const chat = await runtime.getChat("7e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f6");
    expect(findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        id: "7e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f6",
        members: { some: { userId: bot.runtimeUserId, leftAt: null } },
      },
    }));
    expect(chat).toMatchObject({
      type: "group", title: "Announcements", description: "Updates", member_count: 12,
    });
  });

  it("does not reveal chats the bot has not joined", async () => {
    bot.apiTokenHash = await hashOpaqueToken(token);
    const db = {
      bot: { findMany: vi.fn().mockResolvedValue([{ ...bot }]) },
      conversation: { findFirst: vi.fn().mockResolvedValue(null) },
    } as never;
    const runtime = await BotRuntimeService.authenticate(db, `Bearer ${token}`);
    await expect(runtime.getChat("7e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f6"))
      .rejects.toMatchObject({ status: 404 });
  });

  it("rejects malformed chat IDs without querying the database", async () => {
    bot.apiTokenHash = await hashOpaqueToken(token);
    const findFirst = vi.fn();
    const db = {
      bot: { findMany: vi.fn().mockResolvedValue([{ ...bot }]) },
      conversation: { findFirst },
    } as never;
    const runtime = await BotRuntimeService.authenticate(db, `Bearer ${token}`);
    await expect(runtime.getChat("not-a-uuid")).rejects.toMatchObject({ status: 422 });
    expect(findFirst).not.toHaveBeenCalled();
  });
});


describe("SALLAM bot runtime getChatMember", () => {
  it("returns only a member's public profile and role inside the bot's chat", async () => {
    bot.apiTokenHash = await hashOpaqueToken(token);
    const findFirst = vi.fn().mockResolvedValue({
      conversation: { members: [{
        role: "ADMIN",
        joinedAt: new Date("2026-02-01T00:00:00Z"),
        leftAt: null,
        user: { id: "7e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f7", username: "moderator", displayName: "Moderator", isBot: false, isActive: true },
      }] },
    });
    const db = {
      bot: { findMany: vi.fn().mockResolvedValue([{ ...bot }]) },
      conversationMember: { findFirst },
    } as never;
    const runtime = await BotRuntimeService.authenticate(db, `Bearer ${token}`);
    const result = await runtime.getChatMember(
      "7e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f6",
      "7e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f7",
    );
    expect(findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        conversationId: "7e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f6",
        userId: bot.runtimeUserId,
        leftAt: null,
      }),
    }));
    expect(result).toMatchObject({
      status: "administrator",
      user: { username: "moderator", first_name: "Moderator", is_bot: false },
    });
    expect(JSON.stringify(result)).not.toContain("email");
  });

  it("does not reveal membership in chats the bot has not joined", async () => {
    bot.apiTokenHash = await hashOpaqueToken(token);
    const findFirst = vi.fn().mockResolvedValue(null);
    const db = {
      bot: { findMany: vi.fn().mockResolvedValue([{ ...bot }]) },
      conversationMember: { findFirst },
    } as never;
    const runtime = await BotRuntimeService.authenticate(db, `Bearer ${token}`);
    await expect(runtime.getChatMember(
      "7e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f6",
      "7e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f7",
    )).rejects.toMatchObject({ status: 404 });
  });

  it("rejects malformed chat or user IDs before database access", async () => {
    bot.apiTokenHash = await hashOpaqueToken(token);
    const findFirst = vi.fn();
    const db = {
      bot: { findMany: vi.fn().mockResolvedValue([{ ...bot }]) },
      conversationMember: { findFirst },
    } as never;
    const runtime = await BotRuntimeService.authenticate(db, `Bearer ${token}`);
    await expect(runtime.getChatMember("bad", "also-bad")).rejects.toMatchObject({ status: 422 });
    expect(findFirst).not.toHaveBeenCalled();
  });
});


describe("SALLAM bot runtime getChatAdministrators", () => {
  it("returns active owners and administrators only for chats joined by the bot", async () => {
    bot.apiTokenHash = await hashOpaqueToken(token);
    const findFirst = vi.fn().mockResolvedValue({
      conversation: { members: [
        { role: "OWNER", user: { id: "owner-id", username: "owner", displayName: "Owner", isBot: false, isActive: true } },
        { role: "ADMIN", user: { id: "admin-id", username: "admin", displayName: "Admin", isBot: true, isActive: true } },
      ] },
    });
    const db = {
      bot: { findMany: vi.fn().mockResolvedValue([{ ...bot }]) },
      conversationMember: { findFirst },
    } as never;
    const runtime = await BotRuntimeService.authenticate(db, `Bearer ${token}`);
    const result = await runtime.getChatAdministrators("7e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f6");
    expect(findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        conversationId: "7e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f6",
        userId: bot.runtimeUserId,
        leftAt: null,
      },
    }));
    expect(result).toEqual([
      { status: "creator", user: { id: "owner-id", is_bot: false, username: "owner", first_name: "Owner" } },
      { status: "administrator", user: { id: "admin-id", is_bot: true, username: "admin", first_name: "Admin" } },
    ]);
  });

  it("does not disclose administrators for chats the bot has not joined", async () => {
    bot.apiTokenHash = await hashOpaqueToken(token);
    const findFirst = vi.fn().mockResolvedValue(null);
    const db = {
      bot: { findMany: vi.fn().mockResolvedValue([{ ...bot }]) },
      conversationMember: { findFirst },
    } as never;
    const runtime = await BotRuntimeService.authenticate(db, `Bearer ${token}`);
    await expect(runtime.getChatAdministrators("7e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f6"))
      .rejects.toMatchObject({ status: 404 });
  });

  it("rejects malformed chat IDs before querying membership", async () => {
    bot.apiTokenHash = await hashOpaqueToken(token);
    const findFirst = vi.fn();
    const db = {
      bot: { findMany: vi.fn().mockResolvedValue([{ ...bot }]) },
      conversationMember: { findFirst },
    } as never;
    const runtime = await BotRuntimeService.authenticate(db, `Bearer ${token}`);
    await expect(runtime.getChatAdministrators("bad")).rejects.toMatchObject({ status: 422 });
    expect(findFirst).not.toHaveBeenCalled();
  });
});


describe("SALLAM bot runtime getChatMemberCount", () => {
  const chatId = "7e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f6";

  it("returns the active member count for a chat the bot has joined", async () => {
    bot.apiTokenHash = await hashOpaqueToken(token);
    const count = vi.fn().mockResolvedValue(18);
    const db = {
      bot: { findMany: vi.fn().mockResolvedValue([{ ...bot }]) },
      conversationMember: { count, findFirst: vi.fn() },
    } as never;
    const runtime = await BotRuntimeService.authenticate(db, `Bearer ${token}`);
    await expect(runtime.getChatMemberCount(chatId)).resolves.toBe(18);
    expect(count).toHaveBeenCalledWith({
      where: {
        conversationId: chatId,
        leftAt: null,
        user: { isActive: true },
        conversation: { members: { some: { userId: bot.runtimeUserId, leftAt: null } } },
      },
    });
  });

  it("returns zero for an empty chat where the bot remains a member", async () => {
    bot.apiTokenHash = await hashOpaqueToken(token);
    const db = {
      bot: { findMany: vi.fn().mockResolvedValue([{ ...bot }]) },
      conversationMember: {
        count: vi.fn().mockResolvedValue(0),
        findFirst: vi.fn().mockResolvedValue({ id: "membership-id" }),
      },
    } as never;
    const runtime = await BotRuntimeService.authenticate(db, `Bearer ${token}`);
    await expect(runtime.getChatMemberCount(chatId)).resolves.toBe(0);
  });

  it("does not reveal counts for chats the bot has not joined", async () => {
    bot.apiTokenHash = await hashOpaqueToken(token);
    const db = {
      bot: { findMany: vi.fn().mockResolvedValue([{ ...bot }]) },
      conversationMember: {
        count: vi.fn().mockResolvedValue(0),
        findFirst: vi.fn().mockResolvedValue(null),
      },
    } as never;
    const runtime = await BotRuntimeService.authenticate(db, `Bearer ${token}`);
    await expect(runtime.getChatMemberCount(chatId)).rejects.toMatchObject({ status: 404 });
  });

  it("rejects malformed chat IDs before querying the database", async () => {
    bot.apiTokenHash = await hashOpaqueToken(token);
    const count = vi.fn();
    const db = {
      bot: { findMany: vi.fn().mockResolvedValue([{ ...bot }]) },
      conversationMember: { count, findFirst: vi.fn() },
    } as never;
    const runtime = await BotRuntimeService.authenticate(db, `Bearer ${token}`);
    await expect(runtime.getChatMemberCount("invalid")).rejects.toMatchObject({ status: 422 });
    expect(count).not.toHaveBeenCalled();
  });
});


describe("SALLAM bot runtime chat management permissions", () => {
  const chatId = "7e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f6";

  it("allows an owner or administrator to manage pinned messages", async () => {
    for (const role of ["OWNER", "ADMIN"]) {
      bot.apiTokenHash = await hashOpaqueToken(token);
      const db = {
        bot: { findMany: vi.fn().mockResolvedValue([{ ...bot }]) },
        conversationMember: { findFirst: vi.fn().mockResolvedValue({ role }) },
      } as never;
      const runtime = await BotRuntimeService.authenticate(db, `Bearer ${token}`);
      await expect(runtime.assertCanManageChat(chatId)).resolves.toBeUndefined();
    }
  });

  it("denies a regular member from managing pinned messages", async () => {
    bot.apiTokenHash = await hashOpaqueToken(token);
    const db = {
      bot: { findMany: vi.fn().mockResolvedValue([{ ...bot }]) },
      conversationMember: { findFirst: vi.fn().mockResolvedValue({ role: "MEMBER" }) },
    } as never;
    const runtime = await BotRuntimeService.authenticate(db, `Bearer ${token}`);
    await expect(runtime.assertCanManageChat(chatId)).rejects.toMatchObject({ status: 403 });
  });

  it("does not disclose a chat where the bot is not an active member", async () => {
    bot.apiTokenHash = await hashOpaqueToken(token);
    const db = {
      bot: { findMany: vi.fn().mockResolvedValue([{ ...bot }]) },
      conversationMember: { findFirst: vi.fn().mockResolvedValue(null) },
    } as never;
    const runtime = await BotRuntimeService.authenticate(db, `Bearer ${token}`);
    await expect(runtime.assertCanManageChat(chatId)).rejects.toMatchObject({ status: 404 });
  });
});


describe("SALLAM bot runtime update filters", () => {
  it("filters polling updates by allowed update types", async () => {
    bot.apiTokenHash = await hashOpaqueToken(token);
    const findMany = vi.fn().mockResolvedValue([
      { updateId: 12, type: "message", payload: { chat_id: "chat-1", text: "hello" }, createdAt: new Date("2026-01-01T00:00:00Z") },
    ]);
    const db = {
      bot: { findMany: vi.fn().mockResolvedValue([{ ...bot, webhookUrl: null, webhookAllowedUpdates: null }]) },
      botUpdate: { findMany },
    } as never;
    const runtime = await BotRuntimeService.authenticate(db, `Bearer ${token}`);
    await runtime.getUpdates(null, "10", JSON.stringify(["message"]));
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { botId: bot.id, type: { in: ["message"] } },
      orderBy: { updateId: "asc" },
      take: 10,
    }));
  });

  it("rejects malformed allowed update filters", async () => {
    bot.apiTokenHash = await hashOpaqueToken(token);
    const findMany = vi.fn();
    const db = {
      bot: { findMany: vi.fn().mockResolvedValue([{ ...bot, webhookUrl: null }]) },
      botUpdate: { findMany },
    } as never;
    const runtime = await BotRuntimeService.authenticate(db, `Bearer ${token}`);
    await expect(runtime.getUpdates(null, null, "not-json")).rejects.toMatchObject({ status: 422 });
    await expect(runtime.getUpdates(null, null, JSON.stringify(["message", 42]))).rejects.toMatchObject({ status: 422 });
    expect(findMany).not.toHaveBeenCalled();
  });
});


describe("SALLAM bot command menu", () => {
  it("stores and returns validated command definitions", async () => {
    bot.apiTokenHash = await hashOpaqueToken(token);
    const update = vi.fn().mockResolvedValue({});
    const db = {
      bot: { findMany: vi.fn().mockResolvedValue([{ ...bot, commands: [] }]), update },
    } as never;
    const runtime = await BotRuntimeService.authenticate(db, `Bearer ${token}`);
    const commands = [
      { command: "start", description: "Start the bot" },
      { command: "help", description: "Show help" },
    ];
    await expect(runtime.setMyCommands(commands)).resolves.toBe(true);
    expect(update).toHaveBeenCalledWith({ where: { id: bot.id }, data: { commands } });
    expect(runtime.getMyCommands()).toEqual(commands);
  });

  it("rejects duplicate, malformed, and oversized command definitions", async () => {
    bot.apiTokenHash = await hashOpaqueToken(token);
    const update = vi.fn();
    const db = {
      bot: { findMany: vi.fn().mockResolvedValue([{ ...bot, commands: [] }]), update },
    } as never;
    const runtime = await BotRuntimeService.authenticate(db, `Bearer ${token}`);
    await expect(runtime.setMyCommands([
      { command: "help", description: "Help" },
      { command: "help", description: "Duplicate" },
    ])).rejects.toMatchObject({ status: 422 });
    await expect(runtime.setMyCommands([{ command: "Invalid Name", description: "Bad command" }]))
      .rejects.toMatchObject({ status: 422 });
    await expect(runtime.setMyCommands(Array.from({ length: 101 }, (_, index) => ({
      command: `cmd${index}`, description: "Command",
    })))).rejects.toMatchObject({ status: 422 });
    expect(update).not.toHaveBeenCalled();
  });

  it("clears all registered commands", async () => {
    bot.apiTokenHash = await hashOpaqueToken(token);
    const update = vi.fn().mockResolvedValue({});
    const db = {
      bot: { findMany: vi.fn().mockResolvedValue([{ ...bot, commands: [] }]), update },
    } as never;
    const runtime = await BotRuntimeService.authenticate(db, `Bearer ${token}`);
    await expect(runtime.deleteMyCommands()).resolves.toBe(true);
    expect(update).toHaveBeenCalledWith({ where: { id: bot.id }, data: { commands: [] } });
    expect(runtime.getMyCommands()).toEqual([]);
  });
});


describe("SALLAM bot webhook configuration", () => {
  const secret = "0123456789abcdef0123456789abcdef";

  function makeDatabase() {
    const update = vi.fn().mockResolvedValue({});
    const deleteMany = vi.fn().mockResolvedValue({ count: 3 });
    const tx = { bot: { update }, botUpdate: { deleteMany } };
    const transaction = vi.fn(async (callback: (tx: unknown) => Promise<unknown>) => callback(tx));
    const db = {
      bot: { findMany: vi.fn().mockResolvedValue([{ ...bot, webhookUrl: null }]) },
      $transaction: transaction,
    } as never;
    return { db, update, deleteMany, transaction };
  }

  it("stores only the secret hash and atomically drops pending updates when requested", async () => {
    bot.apiTokenHash = await hashOpaqueToken(token);
    const state = makeDatabase();
    const runtime = await BotRuntimeService.authenticate(state.db, `Bearer ${token}`);
    await expect(runtime.setWebhook({
      url: "https://hooks.example.test/sallam",
      secret_token: secret,
      drop_pending_updates: true,
    })).resolves.toBe(true);
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret));
    const expectedHash = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
    expect(state.transaction).toHaveBeenCalledOnce();
    expect(state.update).toHaveBeenCalledWith({
      where: { id: bot.id },
      data: expect.objectContaining({
        webhookUrl: "https://hooks.example.test/sallam",
        webhookAllowedUpdates: Prisma.DbNull,
        webhookSecretHash: expectedHash,
        webhookLastError: null,
        webhookLastStatus: null,
        webhookLastDeliveryAt: null,
      }),
    });
    expect(state.deleteMany).toHaveBeenCalledWith({ where: { botId: bot.id } });
    expect(JSON.stringify(state.update.mock.calls)).not.toContain(secret);
  });

  it("atomically disables webhook and optionally drops pending updates", async () => {
    bot.apiTokenHash = await hashOpaqueToken(token);
    const state = makeDatabase();
    const runtime = await BotRuntimeService.authenticate(state.db, `Bearer ${token}`);
    await expect(runtime.deleteWebhook(true)).resolves.toBe(true);
    expect(state.transaction).toHaveBeenCalledOnce();
    expect(state.update).toHaveBeenCalledWith({
      where: { id: bot.id },
      data: {
        webhookUrl: null,
        webhookSecretHash: null,
        webhookAllowedUpdates: Prisma.DbNull,
        webhookLastStatus: null,
        webhookLastError: null,
        webhookLastDeliveryAt: null,
      },
    });
    expect(state.deleteMany).toHaveBeenCalledWith({ where: { botId: bot.id } });
  });

  it("persists supported allowed_updates", async () => {
    bot.apiTokenHash = await hashOpaqueToken(token);
    const state = makeDatabase();
    const runtime = await BotRuntimeService.authenticate(state.db, `Bearer ${token}`);
    await expect(runtime.setWebhook({ url: "https://hooks.example.test/sallam", secret_token: secret, allowed_updates: ["message", "callback_query", "message"] })).resolves.toBe(true);
    expect(state.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ webhookAllowedUpdates: ["message", "callback_query"] }) }));
  });

  it("rejects unsupported allowed_updates before writing", async () => {
    bot.apiTokenHash = await hashOpaqueToken(token);
    const state = makeDatabase();
    const runtime = await BotRuntimeService.authenticate(state.db, `Bearer ${token}`);
    await expect(runtime.setWebhook({ url: "https://hooks.example.test/sallam", secret_token: secret, allowed_updates: ["unknown"] })).rejects.toMatchObject({ status: 422 });
    expect(state.transaction).not.toHaveBeenCalled();
  });

  it("treats an empty allowed_updates array as no filter", async () => {
    bot.apiTokenHash = await hashOpaqueToken(token);
    const state = makeDatabase();
    const runtime = await BotRuntimeService.authenticate(state.db, `Bearer ${token}`);
    await runtime.setWebhook({ url: "https://hooks.example.test/sallam", secret_token: secret, allowed_updates: [] });
    expect(state.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ webhookAllowedUpdates: Prisma.DbNull }) }));
  });

  it("rejects insecure endpoints and weak webhook secrets before any database write", async () => {
    bot.apiTokenHash = await hashOpaqueToken(token);
    const state = makeDatabase();
    const runtime = await BotRuntimeService.authenticate(state.db, `Bearer ${token}`);
    await expect(runtime.setWebhook({ url: "http://hooks.example.test/sallam", secret_token: secret })).rejects.toMatchObject({ status: 422 });
    await expect(runtime.setWebhook({ url: "https://hooks.example.test/sallam", secret_token: "short" })).rejects.toMatchObject({ status: 422 });
    await expect(runtime.setWebhook({
      url: "https://hooks.example.test/" + "a".repeat(2048),
      secret_token: secret,
    })).rejects.toMatchObject({ status: 422 });
    expect(state.transaction).not.toHaveBeenCalled();
  });
});


describe("Bot API sendMessage idempotency key validation", () => {
  it("accepts a stable client request ID", () => {
    expect(requireBotClientMessageId("bot-request-123")).toBe("bot-request-123");
    expect(requireBotClientMessageId("  bot.request:123  ")).toBe("bot.request:123");
  });

  it("rejects a missing client request ID instead of generating a new one", () => {
    expect(() => requireBotClientMessageId(undefined)).toThrow(
      expect.objectContaining({ status: 422, code: "VALIDATION_FAILED" }),
    );
  });

  it.each(["", "short", "contains spaces", "bad/id", "x".repeat(129)])(
    "rejects an invalid client request ID: %s",
    (value) => {
      expect(() => requireBotClientMessageId(value)).toThrow(
        expect.objectContaining({ status: 422, code: "VALIDATION_FAILED" }),
      );
    },
  );
});


describe("bot update failure isolation", () => {
  it("does not propagate a bot update failure into the already-saved user message request", async () => {
    const error = new Error("bot update storage unavailable");
    const task = vi.fn().mockRejectedValue(error);
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await expect(isolateBotUpdateFailure(task, {
      conversationId: "conversation-id", messageId: "message-id",
    })).resolves.toBeUndefined();
    expect(task).toHaveBeenCalledOnce();
    expect(log).toHaveBeenCalledWith("[SALLAM_BOT] incoming update creation failed", {
      conversationId: "conversation-id", messageId: "message-id", error: error.message,
    });
    log.mockRestore();
  });
});


describe("SALLAM Bot API callback query answers", () => {
  const callbackQueryId = "8e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f4";

  it("answers only a live callback query owned by the authenticated bot", async () => {
    bot.apiTokenHash = await hashOpaqueToken(token);
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const findFirst = vi.fn().mockResolvedValue({
      requesterUserId: "requester-user-id", messageId: "message-id", answerText: "Saved", showAlert: true,
    });
    const db = {
      bot: { findMany: vi.fn().mockResolvedValue([{ ...bot }]) },
      botCallbackQuery: { updateMany, findFirst },
    } as never;
    const runtime = await BotRuntimeService.authenticate(db, `Bearer ${token}`);

    await expect(runtime.answerCallbackQuery(callbackQueryId, {
      callback_query_id: callbackQueryId, text: "Saved", show_alert: true,
    })).resolves.toEqual({
      ok: true, notify: true, requesterUserId: "requester-user-id",
      messageId: "message-id", text: "Saved", showAlert: true,
    });
    expect(findFirst).toHaveBeenCalledWith({
      where: { botId: bot.id, callbackQueryId },
      select: { requesterUserId: true, messageId: true, answerText: true, showAlert: true },
    });
    expect(updateMany).toHaveBeenCalledWith({
      where: { botId: bot.id, callbackQueryId, expiresAt: { gt: expect.any(Date) }, answeredAt: null },
      data: { answeredAt: expect.any(Date), answerText: "Saved", showAlert: true },
    });
  });

  it("rejects unknown or expired callback query IDs", async () => {
    bot.apiTokenHash = await hashOpaqueToken(token);
    const updateMany = vi.fn().mockResolvedValue({ count: 0 });
    const findFirst = vi.fn().mockResolvedValue(null);
    const db = {
      bot: { findMany: vi.fn().mockResolvedValue([{ ...bot }]) },
      botCallbackQuery: { updateMany, findFirst },
    } as never;
    const runtime = await BotRuntimeService.authenticate(db, `Bearer ${token}`);
    await expect(runtime.answerCallbackQuery(callbackQueryId, { callback_query_id: callbackQueryId }))
      .rejects.toMatchObject({ status: 404 });
  });

  it("rejects oversized callback answer text and invalid alert flags", async () => {
    bot.apiTokenHash = await hashOpaqueToken(token);
    const db = {
      bot: { findMany: vi.fn().mockResolvedValue([{ ...bot }]) },
      botCallbackQuery: { updateMany: vi.fn() },
    } as never;
    const runtime = await BotRuntimeService.authenticate(db, `Bearer ${token}`);
    await expect(runtime.answerCallbackQuery(callbackQueryId, {
      callback_query_id: callbackQueryId, text: "x".repeat(201),
    })).rejects.toMatchObject({ status: 422 });
    await expect(runtime.answerCallbackQuery(callbackQueryId, {
      callback_query_id: callbackQueryId, show_alert: "yes",
    })).rejects.toMatchObject({ status: 422 });
  });
});

describe("SALLAM Bot API inline keyboard editing", () => {
  const messageId = "123e4567-e89b-12d3-a456-426614174000";
  const conversationId = "223e4567-e89b-12d3-a456-426614174000";

  it("updates the keyboard only on a plaintext message authored by this bot", async () => {
    bot.apiTokenHash = await hashOpaqueToken(token);
    const message = {
      id: messageId, conversationId, senderId: bot.runtimeUserId, kind: "TEXT", text: "Choose",
      editedAt: null, deletedAt: null, createdAt: new Date(), updatedAt: new Date(),
    };
    const findFirst = vi.fn().mockResolvedValue(message);
    const upsert = vi.fn().mockResolvedValue({});
    const db = {
      bot: { findMany: vi.fn().mockResolvedValue([{ ...bot }]) },
      message: { findFirst },
      botMessageMarkup: { upsert, deleteMany: vi.fn() },
    } as never;
    const runtime = await BotRuntimeService.authenticate(db, `Bearer ${token}`);
    const markup = { inline_keyboard: [[{ text: "Continue", callback_data: "continue" }]] };

    await expect(runtime.editMessageReplyMarkup(messageId, markup)).resolves.toMatchObject({
      id: messageId, conversationId, reply_markup: markup,
    });
    expect(findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        id: messageId, senderId: bot.runtimeUserId, encryptionVersion: null, kind: "TEXT",
        conversation: { encryptionMode: "PLAINTEXT", members: { some: { userId: bot.runtimeUserId, leftAt: null } } },
      }),
    }));
    expect(upsert).toHaveBeenCalledWith({
      where: { messageId },
      create: { messageId, conversationId, botId: bot.id, replyMarkup: markup },
      update: { replyMarkup: markup },
    });
  });

  it("removes a keyboard when reply_markup is null", async () => {
    bot.apiTokenHash = await hashOpaqueToken(token);
    const deleteMany = vi.fn().mockResolvedValue({ count: 1 });
    const db = {
      bot: { findMany: vi.fn().mockResolvedValue([{ ...bot }]) },
      message: { findFirst: vi.fn().mockResolvedValue({
        id: messageId, conversationId, senderId: bot.runtimeUserId, kind: "TEXT", text: "Choose",
        editedAt: null, deletedAt: null, createdAt: new Date(), updatedAt: new Date(),
      }) },
      botMessageMarkup: { upsert: vi.fn(), deleteMany },
    } as never;
    const runtime = await BotRuntimeService.authenticate(db, `Bearer ${token}`);
    await expect(runtime.editMessageReplyMarkup(messageId, null)).resolves.toMatchObject({ reply_markup: null });
    expect(deleteMany).toHaveBeenCalledWith({ where: { messageId, botId: bot.id } });
  });

  it("does not edit another sender's message", async () => {
    bot.apiTokenHash = await hashOpaqueToken(token);
    const db = {
      bot: { findMany: vi.fn().mockResolvedValue([{ ...bot }]) },
      message: { findFirst: vi.fn().mockResolvedValue(null) },
      botMessageMarkup: { upsert: vi.fn(), deleteMany: vi.fn() },
    } as never;
    const runtime = await BotRuntimeService.authenticate(db, `Bearer ${token}`);
    await expect(runtime.editMessageReplyMarkup(messageId, null)).rejects.toMatchObject({ status: 404 });
  });
});


describe("SALLAM bot runtime file retrieval", () => {
  const fileId = "7e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f8";

  it("returns file metadata only for a live attachment in a plaintext chat joined by the bot", async () => {
    bot.apiTokenHash = await hashOpaqueToken(token);
    const findFirst = vi.fn().mockResolvedValue({
      id: fileId,
      fileName: "report.pdf",
      mimeType: "application/pdf",
      sizeBytes: 1234n,
    });
    const db = {
      bot: { findMany: vi.fn().mockResolvedValue([{ ...bot }]) },
      attachment: { findFirst },
    } as never;
    const runtime = await BotRuntimeService.authenticate(db, `Bearer ${token}`);
    await expect(runtime.getFile(fileId)).resolves.toEqual({
      file_id: fileId,
      file_unique_id: fileId,
      file_name: "report.pdf",
      mime_type: "application/pdf",
      file_size: 1234,
      file_path: `/api/v1/bot-api/downloadFile?file_id=${fileId}`,
    });
    expect(findFirst).toHaveBeenCalledWith({
      where: {
        id: fileId,
        message: {
          deletedAt: null,
          conversation: {
            encryptionMode: "PLAINTEXT",
            members: { some: { userId: bot.runtimeUserId, leftAt: null } },
          },
        },
      },
      select: { id: true, fileName: true, mimeType: true, sizeBytes: true },
    });
  });

  it("does not disclose files from chats the bot has not joined or E2EE chats", async () => {
    bot.apiTokenHash = await hashOpaqueToken(token);
    const findFirst = vi.fn().mockResolvedValue(null);
    const db = {
      bot: { findMany: vi.fn().mockResolvedValue([{ ...bot }]) },
      attachment: { findFirst },
    } as never;
    const runtime = await BotRuntimeService.authenticate(db, `Bearer ${token}`);
    await expect(runtime.getFile(fileId)).rejects.toMatchObject({ status: 404 });
    expect(findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        message: expect.objectContaining({
          conversation: expect.objectContaining({
            encryptionMode: "PLAINTEXT",
            members: { some: { userId: bot.runtimeUserId, leftAt: null } },
          }),
        }),
      }),
    }));
  });

  it("rejects malformed file IDs without querying attachments", async () => {
    bot.apiTokenHash = await hashOpaqueToken(token);
    const findFirst = vi.fn();
    const db = {
      bot: { findMany: vi.fn().mockResolvedValue([{ ...bot }]) },
      attachment: { findFirst },
    } as never;
    const runtime = await BotRuntimeService.authenticate(db, `Bearer ${token}`);
    await expect(runtime.getFile("not-a-uuid")).rejects.toMatchObject({ status: 422 });
    expect(findFirst).not.toHaveBeenCalled();
  });
});

describe("SALLAM Bot API answerInlineQuery", () => {
  const queryId = "8e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f4";
  const results = [{ type: "article", id: "one", title: "Result", input_message_content: { message_text: "Selected result" } }];
  it("answers a live inline query once and returns its requester and results", async () => {
    bot.apiTokenHash = await hashOpaqueToken(token);
    const findFirst = vi.fn().mockResolvedValue({ requesterUserId: "requester-1", answeredAt: null });
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const db = { bot: { findMany: vi.fn().mockResolvedValue([{ ...bot }]) }, botInlineQuery: { findFirst, updateMany } } as never;
    const runtime = await BotRuntimeService.authenticate(db, `Bearer ${token}`);
    const answer = await runtime.answerInlineQuery(queryId, { inline_query_id: queryId, results, cache_time: 15 });
    expect(updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { botId: bot.id, queryId, expiresAt: { gt: expect.any(Date) }, answeredAt: null }, data: expect.objectContaining({ results, cacheTime: 15, isPersonal: false }) }));
    expect(answer).toMatchObject({ ok: true, notify: true, requesterUserId: "requester-1", inlineQueryId: queryId, results, cacheTime: 15 });
  });
  it("does not notify twice when already answered", async () => {
    bot.apiTokenHash = await hashOpaqueToken(token);
    const db = { bot: { findMany: vi.fn().mockResolvedValue([{ ...bot }]) }, botInlineQuery: { findFirst: vi.fn().mockResolvedValue({ requesterUserId: "requester-1", answeredAt: new Date() }), updateMany: vi.fn() } } as never;
    const runtime = await BotRuntimeService.authenticate(db, `Bearer ${token}`);
    await expect(runtime.answerInlineQuery(queryId, { inline_query_id: queryId, results })).resolves.toMatchObject({ ok: true, notify: false });
  });
  it("rejects malformed IDs and unknown or expired queries", async () => {
    bot.apiTokenHash = await hashOpaqueToken(token);
    const db = { bot: { findMany: vi.fn().mockResolvedValue([{ ...bot }]) }, botInlineQuery: { findFirst: vi.fn().mockResolvedValue(null), updateMany: vi.fn() } } as never;
    const runtime = await BotRuntimeService.authenticate(db, `Bearer ${token}`);
    await expect(runtime.answerInlineQuery("bad-id", { results })).rejects.toMatchObject({ status: 422 });
    await expect(runtime.answerInlineQuery(queryId, { results })).rejects.toMatchObject({ status: 404 });
  });
});


describe("SALLAM bot runtime message transfer lookup", () => {
  it("requires active bot membership in both plaintext chats and returns content without source author", async () => {
    bot.apiTokenHash = await hashOpaqueToken(token);
    const fromChatId = "7e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f6";
    const chatId = "7e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f7";
    const findMany = vi.fn().mockResolvedValue([
      { id: fromChatId, encryptionMode: "PLAINTEXT" },
      { id: chatId, encryptionMode: "PLAINTEXT" },
    ]);
    const findFirst = vi.fn().mockResolvedValue({
      id: "7e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f8",
      text: "hello",
      kind: "TEXT",
      attachments: [],
    });
    const db = {
      bot: { findMany: vi.fn().mockResolvedValue([{ ...bot }]) },
      conversation: { findMany },
      message: { findFirst },
    } as never;
    const runtime = await BotRuntimeService.authenticate(db, `Bearer ${token}`);
    const message = await runtime.getMessageForTransfer(fromChatId, chatId, "7e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f8");
    expect(findMany).toHaveBeenCalledWith({
      where: {
        id: { in: [fromChatId, chatId] },
        members: { some: { userId: bot.runtimeUserId, leftAt: null } },
      },
      select: { id: true, encryptionMode: true },
    });
    expect(message).toEqual({ id: "7e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f8", text: "hello", kind: "TEXT", attachments: [] });
    expect(JSON.stringify(message)).not.toContain("sender");
  });

  it("rejects either encrypted chat before loading message content", async () => {
    bot.apiTokenHash = await hashOpaqueToken(token);
    const findFirst = vi.fn();
    const db = {
      bot: { findMany: vi.fn().mockResolvedValue([{ ...bot }]) },
      conversation: { findMany: vi.fn().mockResolvedValue([
        { id: "7e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f6", encryptionMode: "PLAINTEXT" },
        { id: "7e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f7", encryptionMode: "E2EE" },
      ]) },
      message: { findFirst },
    } as never;
    const runtime = await BotRuntimeService.authenticate(db, `Bearer ${token}`);
    await expect(runtime.getMessageForTransfer(
      "7e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f6",
      "7e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f7",
      "7e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f8",
    )).rejects.toMatchObject({ status: 400 });
    expect(findFirst).not.toHaveBeenCalled();
  });

  it("rejects when the bot is not an active member of either chat", async () => {
    bot.apiTokenHash = await hashOpaqueToken(token);
    const db = {
      bot: { findMany: vi.fn().mockResolvedValue([{ ...bot }]) },
      conversation: { findMany: vi.fn().mockResolvedValue([
        { id: "7e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f6", encryptionMode: "PLAINTEXT" },
      ]) },
      message: { findFirst: vi.fn() },
    } as never;
    const runtime = await BotRuntimeService.authenticate(db, `Bearer ${token}`);
    await expect(runtime.getMessageForTransfer(
      "7e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f6",
      "7e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f7",
      "7e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f8",
    )).rejects.toMatchObject({ status: 404 });
  });
});


describe("SALLAM bot runtime system message transfer guard", () => {

  it("does not return system messages for forwarding or copying", async () => {
    bot.apiTokenHash = await hashOpaqueToken(token);
    const fromChatId = "7e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f6";
    const chatId = "7e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f7";
    const messageId = "7e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f8";
    const findFirst = vi.fn().mockResolvedValue(null);
    const db = {
      bot: { findMany: vi.fn().mockResolvedValue([{ ...bot }]) },
      conversation: { findMany: vi.fn().mockResolvedValue([
        { id: fromChatId, encryptionMode: "PLAINTEXT" },
        { id: chatId, encryptionMode: "PLAINTEXT" },
      ]) },
      message: { findFirst },
    } as never;
    const runtime = await BotRuntimeService.authenticate(db, `Bearer ${token}`);
    await expect(runtime.getMessageForTransfer(fromChatId, chatId, messageId))
      .rejects.toMatchObject({ status: 404 });
    expect(findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: messageId, conversationId: fromChatId, deletedAt: null, kind: { not: "SYSTEM" } },
    }));
  });

});


describe("SALLAM Bot API group membership methods", () => {
  it("leaves an active group membership without deleting history", async () => {
    bot.apiTokenHash = await hashOpaqueToken(token);
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const db = {
      bot: { findMany: vi.fn().mockResolvedValue([{ ...bot }]) },
      conversationMember: {
        findFirst: vi.fn().mockResolvedValue({ id: "member-row", role: "ADMIN", conversation: { type: "GROUP" } }),
        updateMany,
      },
    } as never;
    const runtime = await BotRuntimeService.authenticate(db, `Bearer ${token}`);
    await expect(runtime.leaveChat("7e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f6")).resolves.toEqual({ role: "ADMIN" });
    expect(updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: "member-row", leftAt: null },
      data: { leftAt: expect.any(Date) },
    }));
  });

  it("rejects leaving a private chat", async () => {
    bot.apiTokenHash = await hashOpaqueToken(token);
    const updateMany = vi.fn();
    const db = {
      bot: { findMany: vi.fn().mockResolvedValue([{ ...bot }]) },
      conversationMember: {
        findFirst: vi.fn().mockResolvedValue({ id: "member-row", conversation: { type: "DIRECT" } }),
        updateMany,
      },
    } as never;
    const runtime = await BotRuntimeService.authenticate(db, `Bearer ${token}`);
    await expect(runtime.leaveChat("7e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f6")).rejects.toMatchObject({ status: 400 });
    expect(updateMany).not.toHaveBeenCalled();
  });

  it("exports only an existing invite link for a group administrator", async () => {
    bot.apiTokenHash = await hashOpaqueToken(token);
    const db = {
      bot: { findMany: vi.fn().mockResolvedValue([{ ...bot }]) },
      conversationMember: { findFirst: vi.fn().mockResolvedValue({ role: "ADMIN" }) },
      conversation: { findFirst: vi.fn().mockResolvedValue({ inviteCode: "ABCDEFGHIJKLMNOPQRST" }) },
    } as never;
    const runtime = await BotRuntimeService.authenticate(db, `Bearer ${token}`);
    await expect(runtime.exportChatInviteLink("7e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f6"))
      .resolves.toBe("https://sallam-go.lovable.app/invite/ABCDEFGHIJKLMNOPQRST");
  });
});


describe("SALLAM Bot API allowed_updates", () => {
  it("accepts the supported update types and removes duplicates", () => {
    expect(normalizeBotAllowedUpdates([
      "message", "edited_message", "callback_query", "inline_query", "my_chat_member", "message",
    ])).toEqual(["message", "edited_message", "callback_query", "inline_query", "my_chat_member"]);
  });

  it("rejects unsupported update types", () => {
    expect(() => normalizeBotAllowedUpdates(["channel_post"])).toThrowError();
  });
});
