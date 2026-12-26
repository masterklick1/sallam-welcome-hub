import { describe, expect, it, vi } from "vitest";
import { hashOpaqueToken } from "./auth-crypto";
import { BotRuntimeService } from "./bot-runtime-service";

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

describe("SALLAM bot runtime polling", () => {
  it("authenticates the exact bot token and returns only public bot metadata", async () => {
    bot.apiTokenHash = await hashOpaqueToken(token);
    const db = {
      bot: { findFirst: vi.fn().mockResolvedValue({ ...bot }) },
    } as never;
    const runtime = await BotRuntimeService.authenticate(db, `Bearer ${token}`);
    expect(runtime.getMe()).toMatchObject({
      id: bot.id, is_bot: true, username: bot.username, first_name: bot.displayName,
      can_join_groups: true, can_read_all_group_messages: true,
      supports_inline_queries: false,
    });
    expect(JSON.stringify(runtime.getMe())).not.toContain(token);
  });

  it("rejects missing, malformed, and incorrect tokens", async () => {
    const db = { bot: { findFirst: vi.fn().mockResolvedValue({ ...bot }) } } as never;
    await expect(BotRuntimeService.authenticate(db, null)).rejects.toThrow();
    await expect(BotRuntimeService.authenticate(db, "Bearer sgo_bot_short")).rejects.toThrow();
    bot.apiTokenHash = await hashOpaqueToken(token);
    await expect(BotRuntimeService.authenticate(db, "Bearer sgo_bot_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789abcdefghijX")).rejects.toThrow();
  });

  it("acknowledges older updates by offset and returns ordered updates", async () => {
    bot.apiTokenHash = await hashOpaqueToken(token);
    const deleteMany = vi.fn().mockResolvedValue({ count: 2 });
    const findMany = vi.fn().mockResolvedValue([
      { updateId: 8, type: "message", payload: { chat_id: "chat-1", text: "hello" }, createdAt: new Date("2026-01-01T00:00:00Z") },
    ]);
    const db = {
      bot: { findFirst: vi.fn().mockResolvedValue({ ...bot }) },
      botUpdate: { deleteMany, findMany },
    } as never;
    const runtime = await BotRuntimeService.authenticate(db, `Bearer ${token}`);
    const updates = await runtime.getUpdates("8", "10");
    expect(deleteMany).toHaveBeenCalledWith({ where: { botId: bot.id, updateId: { lt: 8 } } });
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { botId: bot.id, updateId: { gte: 8 } },
      orderBy: { updateId: "asc" }, take: 10,
    }));
    expect(updates).toMatchObject([{ update_id: 8, type: "message", chat_id: "chat-1", text: "hello" }]);
  });

  it("does not allow polling while a webhook is configured", async () => {
    bot.apiTokenHash = await hashOpaqueToken(token);
    bot.webhookUrl = "https://example.com/hook";
    const db = { bot: { findFirst: vi.fn().mockResolvedValue({ ...bot }) } } as never;
    const runtime = await BotRuntimeService.authenticate(db, `Bearer ${token}`);
    await expect(runtime.getUpdates(null, null)).rejects.toThrow("Disable the webhook");
    bot.webhookUrl = null;
  });

  it("validates offset and limit before querying", async () => {
    bot.apiTokenHash = await hashOpaqueToken(token);
    const db = { bot: { findFirst: vi.fn().mockResolvedValue({ ...bot }) } } as never;
    const runtime = await BotRuntimeService.authenticate(db, `Bearer ${token}`);
    await expect(runtime.getUpdates("-1", "100")).rejects.toThrow();
    await expect(runtime.getUpdates(null, "101")).rejects.toThrow();
  });
});
