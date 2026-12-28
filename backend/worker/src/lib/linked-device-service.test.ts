import { describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "../generated/prisma/client";
import { LinkedDeviceService } from "./linked-device-service";

const USER = "00000000-0000-4000-8000-0000000000a1";
const DEVICE = "00000000-0000-4000-8000-0000000000a2";
const SESSION = "00000000-0000-4000-8000-0000000000a3";
const CHALLENGE = "00000000-0000-4000-8000-0000000000a4";
const NOW = new Date("2026-12-22T12:00:00.000Z");
const SECRET = "x".repeat(32);

function makeService(db: Record<string, unknown>) {
  return new LinkedDeviceService(db as unknown as PrismaClient, SECRET, () => NOW);
}

describe("LinkedDeviceService device pairing", () => {
  it("creates a short-lived QR challenge and stores only its secret hash", async () => {
    const create = vi.fn().mockResolvedValue({});
    const service = makeService({ deviceLinkChallenge: { create } });

    const result = await service.createChallenge({ deviceName: "  My laptop  " });
    const payload = JSON.parse(result.qrPayload);

    expect(result.deviceName).toBe("My laptop");
    expect(result.expiresAt).toBe(new Date(NOW.getTime() + 120_000).toISOString());
    expect(payload).toMatchObject({
      v: 1,
      type: "sallam-device-link",
      challengeId: result.challengeId,
      secret: result.secret,
      deviceName: "My laptop",
    });
    expect(create).toHaveBeenCalledOnce();
    expect(create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        id: result.challengeId,
        expiresAt: new Date(NOW.getTime() + 120_000),
        secretHash: expect.any(String),
      }),
    }));
    const storedData = create.mock.calls[0]?.[0]?.data;
    expect(storedData?.secretHash).not.toBe(result.secret);
    expect(storedData?.secretHash).toHaveLength(64);
  });

  it("approves a valid, unused challenge for the authenticated account", async () => {
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const service = makeService({ deviceLinkChallenge: { updateMany } });

    await expect(service.approveChallenge(USER, {
      challengeId: CHALLENGE,
      secret: "pairing-secret",
    })).resolves.toEqual({ approved: true });

    expect(updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        id: CHALLENGE,
        expiresAt: { gt: NOW },
        approvedAt: null,
        consumedAt: null,
      }),
      data: { approvedByUserId: USER, approvedAt: NOW },
    }));
  });

  it("rejects expired or already-used challenges during approval", async () => {
    const updateMany = vi.fn().mockResolvedValue({ count: 0 });
    const service = makeService({ deviceLinkChallenge: { updateMany } });

    await expect(service.approveChallenge(USER, {
      challengeId: CHALLENGE,
      secret: "pairing-secret",
    })).rejects.toMatchObject({ code: "PAIRING_EXPIRED" });
  });

  it("completes the full QR approval flow and prevents a second claim", async () => {
    const challenges = new Map<string, {
      secretHash: string;
      expiresAt: Date;
      approvedByUserId: string | null;
      approvedAt: Date | null;
      consumedAt: Date | null;
    }>();
    const sessions = vi.fn().mockResolvedValue({ id: SESSION });
    const devices = vi.fn().mockResolvedValue({ id: DEVICE, userId: USER });

    const matches = (record: typeof challenges extends Map<string, infer V> ? V : never, where: Record<string, unknown>) => {
      if (where.secretHash !== record.secretHash) return false;
      const expiry = where.expiresAt as { gt?: Date } | undefined;
      if (expiry?.gt && record.expiresAt <= expiry.gt) return false;
      if (where.approvedAt === null && record.approvedAt !== null) return false;
      if (where.approvedAt && typeof where.approvedAt === "object" && record.approvedAt === null) return false;
      if (where.consumedAt === null && record.consumedAt !== null) return false;
      return true;
    };

    const updateChallenge = vi.fn(async ({ where, data }: {
      where: Record<string, unknown>;
      data: Record<string, unknown>;
    }) => {
      const record = challenges.get(String(where.id));
      if (!record || !matches(record, where)) return { count: 0 };
      Object.assign(record, data);
      return { count: 1 };
    });

    const challengeModel = {
      create: vi.fn(async ({ data }: { data: { id: string; secretHash: string; expiresAt: Date } }) => {
        challenges.set(data.id, {
          secretHash: data.secretHash,
          expiresAt: data.expiresAt,
          approvedByUserId: null,
          approvedAt: null,
          consumedAt: null,
        });
        return {};
      }),
      updateMany: updateChallenge,
      findFirst: vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
        const record = challenges.get(String(where.id));
        if (!record || !matches(record, where)) return null;
        return { id: String(where.id), approvedByUserId: record.approvedByUserId };
      }),
    };

    const db = {
      deviceLinkChallenge: challengeModel,
      $transaction: vi.fn(async (callback: (tx: unknown) => Promise<unknown>) => callback({
        deviceLinkChallenge: challengeModel,
        device: { upsert: devices },
        session: { create: sessions },
      })),
    };
    const service = makeService(db);

    const challenge = await service.createChallenge({ deviceName: "Second browser" });
    const payload = JSON.parse(challenge.qrPayload) as { challengeId: string; secret: string };
    expect(challenges.get(challenge.challengeId)?.secretHash).not.toBe(payload.secret);

    await expect(service.approveChallenge(USER, payload)).resolves.toEqual({ approved: true });
    const claimed = await service.claimApprovedDevice({
      ...payload,
      installationId: "second-browser-installation",
      deviceName: "Second browser",
    });

    expect(claimed).toMatchObject({ status: "approved", userId: USER, tokenType: "Bearer" });
    expect(devices).toHaveBeenCalledOnce();
    expect(sessions).toHaveBeenCalledOnce();

    await expect(service.claimApprovedDevice({
      ...payload,
      installationId: "second-browser-installation",
      deviceName: "Second browser",
    })).resolves.toEqual({ status: "pending" });
    expect(devices).toHaveBeenCalledOnce();
    expect(sessions).toHaveBeenCalledOnce();
  });

  it("does not create a device or session before the challenge is approved", async () => {
    const findFirst = vi.fn().mockResolvedValue(null);
    const upsert = vi.fn();
    const sessionCreate = vi.fn();
    const service = makeService({
      $transaction: vi.fn(async (callback: (tx: unknown) => Promise<unknown>) => callback({
        deviceLinkChallenge: { findFirst },
        device: { upsert },
        session: { create: sessionCreate },
      })),
    });

    await expect(service.claimApprovedDevice({
      challengeId: CHALLENGE,
      secret: "pairing-secret",
      installationId: "installation-123",
    })).resolves.toEqual({ status: "pending" });

    expect(upsert).not.toHaveBeenCalled();
    expect(sessionCreate).not.toHaveBeenCalled();
  });

  it("consumes an approved challenge once and issues a separate web session", async () => {
    const challengeFind = vi.fn().mockResolvedValue({ id: CHALLENGE, approvedByUserId: USER });
    const challengeConsume = vi.fn().mockResolvedValue({ count: 1 });
    const deviceUpsert = vi.fn().mockResolvedValue({ id: DEVICE, userId: USER });
    const sessionCreate = vi.fn().mockResolvedValue({ id: SESSION });
    const transaction = vi.fn(async (callback: (tx: unknown) => Promise<unknown>) => callback({
      deviceLinkChallenge: { findFirst: challengeFind, updateMany: challengeConsume },
      device: { upsert: deviceUpsert },
      session: { create: sessionCreate },
    }));
    const service = makeService({ $transaction: transaction });

    const result = await service.claimApprovedDevice({
      challengeId: CHALLENGE,
      secret: "pairing-secret",
      installationId: "installation-123",
      deviceName: "Browser",
    });

    expect(result).toMatchObject({
      status: "approved",
      userId: USER,
      tokenType: "Bearer",
      expiresIn: 900,
    });
    if (result.status !== "approved") throw new Error("Expected an approved pairing result");
    expect(result.accessToken).toBeTruthy();
    expect(result.refreshToken).toBeTruthy();
    expect(challengeConsume).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: CHALLENGE, consumedAt: null, expiresAt: { gt: NOW } }),
      data: { consumedAt: NOW },
    }));
    expect(deviceUpsert).toHaveBeenCalledOnce();
    expect(sessionCreate).toHaveBeenCalledOnce();
  });

  it("does not issue a second session when another claim consumes the challenge first", async () => {
    const sessionCreate = vi.fn();
    const service = makeService({
      $transaction: vi.fn(async (callback: (tx: unknown) => Promise<unknown>) => callback({
        deviceLinkChallenge: {
          findFirst: vi.fn().mockResolvedValue({ id: CHALLENGE, approvedByUserId: USER }),
          updateMany: vi.fn().mockResolvedValue({ count: 0 }),
        },
        device: { upsert: vi.fn() },
        session: { create: sessionCreate },
      })),
    });

    await expect(service.claimApprovedDevice({
      challengeId: CHALLENGE,
      secret: "pairing-secret",
      installationId: "installation-123",
    })).resolves.toEqual({ status: "pending" });
    expect(sessionCreate).not.toHaveBeenCalled();
  });
});

describe("LinkedDeviceService E2EE device slots", () => {
  it("releases the protocol slot and removes stale key material when a device is revoked", async () => {
    const deviceUpdate = vi.fn().mockResolvedValue({});
    const sessionUpdateMany = vi.fn().mockResolvedValue({ count: 2 });
    const sessionCount = vi.fn().mockResolvedValue(0);
    const deleteBundles = vi.fn().mockResolvedValue({ count: 1 });
    const deletePrekeys = vi.fn().mockResolvedValue({ count: 3 });
    const deleteEnvelopes = vi.fn().mockResolvedValue({ count: 2 });
    const service = makeService({
      $transaction: vi.fn(async (callback: (tx: unknown) => Promise<unknown>) => callback({
        device: { findFirst: vi.fn().mockResolvedValue({ id: DEVICE }), update: deviceUpdate },
        session: { updateMany: sessionUpdateMany, count: sessionCount },
        deviceKeyBundle: { deleteMany: deleteBundles },
        deviceOneTimePreKey: { deleteMany: deletePrekeys },
        e2EEEnvelope: { deleteMany: deleteEnvelopes },
      })),
    });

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
