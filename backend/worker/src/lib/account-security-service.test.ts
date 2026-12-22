import { describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "../generated/prisma/client";
import { AccountSecurityService } from "./account-security-service";

const USER = "00000000-0000-4000-8000-0000000000a1";
const CURRENT_DEVICE = "00000000-0000-4000-8000-0000000000a2";
const OTHER_DEVICE = "00000000-0000-4000-8000-0000000000a3";
const SESSION = "00000000-0000-4000-8000-0000000000a4";
const NOW = new Date("2026-12-22T12:00:00.000Z");

describe("AccountSecurityService E2EE device slots", () => {
  it("revokes other sessions, releases their slots, and promotes the current device to primary", async () => {
    const lock = vi.fn().mockResolvedValue([]);
    const sessionFindFirst = vi.fn().mockResolvedValue({ deviceId: CURRENT_DEVICE });
    const sessionUpdateMany = vi.fn().mockResolvedValue({ count: 3 });
    const deviceFindMany = vi.fn().mockResolvedValue([{ id: OTHER_DEVICE }]);
    const deviceFindFirst = vi.fn().mockResolvedValue({ protocolDeviceId: 2 });
    const deviceUpdateMany = vi.fn().mockResolvedValue({ count: 1 });
    const deleteBundles = vi.fn().mockResolvedValue({ count: 1 });
    const deletePrekeys = vi.fn().mockResolvedValue({ count: 4 });
    const service = new AccountSecurityService({
      $transaction: vi.fn(async (callback: (tx: unknown) => Promise<unknown>) => callback({
        $queryRawUnsafe: lock,
        session: { findFirst: sessionFindFirst, updateMany: sessionUpdateMany },
        device: { findMany: deviceFindMany, findFirst: deviceFindFirst, updateMany: deviceUpdateMany },
        deviceKeyBundle: { deleteMany: deleteBundles },
        deviceOneTimePreKey: { deleteMany: deletePrekeys },
      })),
    } as unknown as PrismaClient, USER, SESSION, () => NOW);

    await expect(service.revokeOtherSessions()).resolves.toEqual({ revokedSessions: 3 });
    expect(lock).toHaveBeenCalledOnce();
    expect(sessionFindFirst).toHaveBeenCalledWith({
      where: { id: SESSION, userId: USER, revokedAt: null, expiresAt: { gt: NOW } },
      select: { deviceId: true },
    });
    expect(deviceUpdateMany).toHaveBeenNthCalledWith(1, {
      where: { userId: USER, id: { in: [OTHER_DEVICE] } },
      data: { protocolDeviceId: null },
    });
    expect(deviceUpdateMany).toHaveBeenNthCalledWith(2, {
      where: { id: CURRENT_DEVICE, userId: USER },
      data: { protocolDeviceId: 1 },
    });
    expect(deleteBundles).toHaveBeenNthCalledWith(1, { where: { deviceId: { in: [OTHER_DEVICE] } } });
    expect(deleteBundles).toHaveBeenNthCalledWith(2, { where: { deviceId: CURRENT_DEVICE } });
    expect(deletePrekeys).toHaveBeenNthCalledWith(1, { where: { deviceId: { in: [OTHER_DEVICE] } } });
    expect(deletePrekeys).toHaveBeenNthCalledWith(2, { where: { deviceId: CURRENT_DEVICE } });
  });

  it("does not rewrite the current primary slot when it is already 1", async () => {
    const deviceUpdateMany = vi.fn().mockResolvedValue({ count: 1 });
    const service = new AccountSecurityService({
      $transaction: vi.fn(async (callback: (tx: unknown) => Promise<unknown>) => callback({
        $queryRawUnsafe: vi.fn().mockResolvedValue([]),
        session: {
          findFirst: vi.fn().mockResolvedValue({ deviceId: CURRENT_DEVICE }),
          updateMany: vi.fn().mockResolvedValue({ count: 0 }),
        },
        device: {
          findMany: vi.fn().mockResolvedValue([]),
          findFirst: vi.fn().mockResolvedValue({ protocolDeviceId: 1 }),
          updateMany: deviceUpdateMany,
        },
        deviceKeyBundle: { deleteMany: vi.fn() },
        deviceOneTimePreKey: { deleteMany: vi.fn() },
      })),
    } as unknown as PrismaClient, USER, SESSION, () => NOW);

    await expect(service.revokeOtherSessions()).resolves.toEqual({ revokedSessions: 0 });
    expect(deviceUpdateMany).not.toHaveBeenCalled();
  });
});
