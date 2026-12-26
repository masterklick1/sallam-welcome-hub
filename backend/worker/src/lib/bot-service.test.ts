import { describe, expect, it, vi } from "vitest";
import { BotService } from "./bot-service";

describe("BotService runtime identity provisioning", () => {
  it("creates a non-login bot principal and Bot record atomically", async () => {
    const runtimeUserId = "7e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f4";
    const now = new Date("2026-12-26T00:00:00.000Z");
    const userCreate = vi.fn().mockResolvedValue({ id: runtimeUserId });
    const botCreate = vi.fn().mockImplementation(async ({ data }) => ({
      id: "9e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f4",
      ...data,
      isActive: true,
      webhookUrl: null,
      webhookLastStatus: null,
      webhookLastError: null,
      webhookLastDeliveryAt: null,
      createdAt: now,
      updatedAt: now,
    }));
    const transaction = vi.fn(async (callback: (tx: unknown) => Promise<unknown>) => callback({
      $queryRaw: vi.fn().mockResolvedValue([{ value: "123456789" }]),
      user: { create: userCreate },
      bot: { create: botCreate },
    }));
    const db = {
      bot: { findUnique: vi.fn().mockResolvedValue(null) },
      $transaction: transaction,
    } as never;
    const service = new BotService(db, "human-owner-id");

    const result = await service.create({
      username: "helper_bot",
      display_name: "Helper",
      about: "SALLAM helper",
    });

    expect(transaction).toHaveBeenCalledOnce();
    expect(userCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        username: expect.stringMatching(/^bot_[a-f0-9]{27}$/),
        displayName: "Helper",
        sallamGoNumber: "+999123456789",
        isBot: true,
        isActive: true,
        passwordHash: expect.stringMatching(/^bot-principal\$/),
      }),
      select: { id: true },
    });
    expect(botCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        ownerUserId: "human-owner-id",
        runtimeUserId,
        username: "helper_bot",
        displayName: "Helper",
      }),
    });
    expect(result.bot.username).toBe("helper_bot");
    expect(result.api_token).toMatch(/^sgo_bot_/);
    expect(JSON.stringify(result.bot)).not.toContain(result.api_token);
  });

  it("aborts without creating either record if the SALLAM-Go sequence is unavailable", async () => {
    const userCreate = vi.fn();
    const botCreate = vi.fn();
    const transaction = vi.fn(async (callback: (tx: unknown) => Promise<unknown>) => callback({
      $queryRaw: vi.fn().mockResolvedValue([]),
      user: { create: userCreate },
      bot: { create: botCreate },
    }));
    const db = {
      bot: { findUnique: vi.fn().mockResolvedValue(null) },
      $transaction: transaction,
    } as never;
    const service = new BotService(db, "human-owner-id");

    await expect(service.create({
      username: "helper_bot",
      display_name: "Helper",
    })).rejects.toThrow("SALLAM-Go number sequence is unavailable.");
    expect(userCreate).not.toHaveBeenCalled();
    expect(botCreate).not.toHaveBeenCalled();
  });
});
