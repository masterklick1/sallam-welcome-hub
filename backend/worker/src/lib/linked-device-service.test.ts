import { describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "../generated/prisma/client";
import { LinkedDeviceService } from "./linked-device-service";

const USER = "00000000-0000-4000-8000-0000000000a1";
const DEVICE = "00000000-0000-4000-8000-0000000000a2";
const SESSION = "00000000-0000-4000-8000-0000000000a3";
const NOW = new Date("2026-12-22T12:00:00.000Z");

describe("LinkedDeviceService E2EE device slots", () => {
  it("releases the protocol slot and removes stale key material when a device is revoked", async () => {
    const deviceUpdate = vi.fn().mockResolvedValue({});
    const sessionUpdateMany = vi.fn().mockResolvedValue({ count: 2 });
    const sessionCount = vi.fn().mockResolvedValue(0);
    const deleteBundles = vi.fn().mockResolvedValue({ count: 1 });
    const deletePrekeys = vi.fn().mockResolvedValue({ count: 3 });
    const deleteEnvelopes = vi.fn().mockResolvedValue({ count: 2 });
    const service = new LinkedDeviceService({
      $transaction: vi.fn(async (callback: (tx: unknown) => Promise<unknown>) => callback({
        device: { findFirst: vi.fn().mockResolvedValue({ id: DEVICE }), update: deviceUpdate },
        session: { updateMany: sessionUpdateMany, count: sessionCount },
        deviceKeyBundle: { deleteMany: deleteBundles },
        deviceOneTimePreKey: { deleteMany: deletePrekeys },
        e2EEEnvelope: { deleteMany: deleteEnvelopes },
      })),
    } as unknown as PrismaClient, "x".repeat(32), () => NOW);

    await expect(service.revokeDevice(USER, SESSION, DEVICE)).resolves.toEqual({
      deviceId: DEVICE,
      revokedSessions: 2,
      currentSessionRevoked: false,
    });
    expect(deviceUpdate).toHaveBeenCalledWith({
      where: { id: DEVICE },
      data: { protocolDeviceId: null },
    });
    expect(deleteBundles).toHaveBeenCalledWith({ where: { deviceId: DEVICE } });
    expect(deletePrekeys).toHaveBeenCalledWith({ where: { deviceId: DEVICE } });
    expect(deleteEnvelopes).toHaveBeenCalledWith({
      where: { OR: [{ senderDeviceId: DEVICE }, { recipientDeviceId: DEVICE }] },
    });
  });
});
