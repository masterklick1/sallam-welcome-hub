import { describe, expect, it, vi } from "vitest";
import { BOT_UPDATE_RETENTION_MS, purgeExpiredBotReceipts } from "./bot-receipt-purge";

describe("purgeExpiredBotReceipts", () => {
  it("deletes only receipts expired before the supplied time", async () => {
    const now = new Date("2026-12-30T12:00:00.000Z");
    const botUpdate = { deleteMany: vi.fn().mockResolvedValue({ count: 4 }) };
    const botCallbackQuery = { deleteMany: vi.fn().mockResolvedValue({ count: 2 }) };
    const botInlineQuery = { deleteMany: vi.fn().mockResolvedValue({ count: 3 }) };
    await expect(purgeExpiredBotReceipts({ botUpdate, botCallbackQuery, botInlineQuery }, now))
      .resolves.toEqual({ botUpdates: 4, callbackQueries: 2, inlineQueries: 3 });
    expect(botUpdate.deleteMany).toHaveBeenCalledWith({ where: { createdAt: { lt: new Date(now.getTime() - BOT_UPDATE_RETENTION_MS) }, OR: [{ deliveryLeaseExpiresAt: null }, { deliveryLeaseExpiresAt: { lte: now } }] } });
    expect(botCallbackQuery.deleteMany).toHaveBeenCalledWith({ where: { expiresAt: { lt: now } } });
    expect(botInlineQuery.deleteMany).toHaveBeenCalledWith({ where: { expiresAt: { lt: now } } });
  });

  it("continues cleaning the other table when one delete fails", async () => {
    const botUpdate = { deleteMany: vi.fn().mockRejectedValue(new Error("db unavailable")) };
    const botCallbackQuery = { deleteMany: vi.fn().mockResolvedValue({ count: 2 }) };
    const botInlineQuery = { deleteMany: vi.fn().mockResolvedValue({ count: 1 }) };
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      await expect(purgeExpiredBotReceipts({ botUpdate, botCallbackQuery, botInlineQuery }, new Date()))
        .resolves.toEqual({ botUpdates: 0, callbackQueries: 2, inlineQueries: 1 });
      expect(botCallbackQuery.deleteMany).toHaveBeenCalledOnce();
      expect(botInlineQuery.deleteMany).toHaveBeenCalledOnce();
      expect(error).toHaveBeenCalled();
    } finally { error.mockRestore(); }
  });
});
