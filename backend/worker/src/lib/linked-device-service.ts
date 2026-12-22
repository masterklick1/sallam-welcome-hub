import type { PrismaClient } from "../generated/prisma/client";
import { ApiError } from "./api-error";
import { generateOpaqueToken, hashOpaqueToken, signAccessToken } from "./auth-crypto";

const CHALLENGE_TTL_MS = 2 * 60 * 1000;
const ACCESS_TTL_SECONDS = 15 * 60;
const REFRESH_TTL_MS = 30 * 24 * 60 * 60 * 1000;

type DevicePlatform = "WEB" | "ANDROID" | "WINDOWS" | "IOS";
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export class LinkedDeviceService {
  constructor(
    private readonly db: PrismaClient,
    private readonly accessSecret: string,
    private readonly now: () => Date = () => new Date(),
  ) {
    if (accessSecret.length < 32) throw new ApiError(503, "SERVICE_NOT_CONFIGURED", "Device linking is not configured.");
  }

  async createChallenge(value: unknown) {
    const input = isRecord(value) ? value : {};
    const deviceName = typeof input.deviceName === "string" ? input.deviceName.trim().slice(0, 120) : "SALLAM GO Web";
    const challengeId = crypto.randomUUID();
    const secret = generateOpaqueToken();
    await this.db.deviceLinkChallenge.create({
      data: {
        id: challengeId,
        secretHash: await sha256(secret),
        expiresAt: new Date(this.now().getTime() + CHALLENGE_TTL_MS),
      },
    });
    return {
      challengeId,
      secret,
      expiresAt: new Date(this.now().getTime() + CHALLENGE_TTL_MS).toISOString(),
      deviceName,
      // QR payload contains only a short-lived, single-use pairing capability.
      qrPayload: JSON.stringify({ v: 1, type: "sallam-device-link", challengeId, secret, deviceName }),
    };
  }

  async approveChallenge(userId: string, value: unknown) {
    if (!isRecord(value) || typeof value.challengeId !== "string" || typeof value.secret !== "string") {
      throw new ApiError(422, "VALIDATION_FAILED", "Pairing code is invalid.");
    }
    const challengeId = value.challengeId;
    const secretHash = await sha256(value.secret);
    const now = this.now();
    const claimed = await this.db.deviceLinkChallenge.updateMany({
      where: { id: challengeId, secretHash, expiresAt: { gt: now }, approvedAt: null, consumedAt: null },
      data: { approvedByUserId: userId, approvedAt: now },
    });
    if (claimed.count !== 1) throw new ApiError(410, "PAIRING_EXPIRED", "This pairing code has expired or was already used.");
    return { approved: true };
  }

  async listDevices(userId: string, currentSessionId: string) {
    const devices = await this.db.device.findMany({
      where: { userId },
      orderBy: [{ lastActiveAt: "desc" }, { createdAt: "desc" }],
      select: {
        id: true,
        platform: true,
        name: true,
        lastActiveAt: true,
        createdAt: true,
        sessions: {
          where: { revokedAt: null, expiresAt: { gt: this.now() } },
          orderBy: { createdAt: "desc" },
          select: { id: true, createdAt: true, lastUsedAt: true },
        },
      },
    });
    return devices.map((device) => ({
      id: device.id,
      platform: device.platform,
      name: device.name || "SALLAM GO",
      lastActiveAt: device.lastActiveAt,
      createdAt: device.createdAt,
      sessions: device.sessions.map((session) => ({
        id: session.id,
        createdAt: session.createdAt,
        lastUsedAt: session.lastUsedAt,
        current: session.id === currentSessionId,
      })),
    }));
  }

  async revokeDevice(userId: string, currentSessionId: string, deviceId: string) {
    if (!/^[0-9a-f-]{36}$/i.test(deviceId)) {
      throw new ApiError(422, "VALIDATION_FAILED", "Device identifier is invalid.");
    }
    const now = this.now();
    const result = await this.db.$transaction(async (tx) => {
      const device = await tx.device.findFirst({
        where: { id: deviceId, userId },
        select: { id: true },
      });
      if (!device) return null;
      const sessions = await tx.session.updateMany({
        where: { deviceId, userId, revokedAt: null },
        data: { revokedAt: now },
      });
      await tx.device.update({
        where: { id: deviceId },
        data: { protocolDeviceId: null },
      });
      // A revoked device must not keep advertising keys or receiving queued ciphertext.
      await tx.deviceKeyBundle.deleteMany({ where: { deviceId } });
      await tx.deviceOneTimePreKey.deleteMany({ where: { deviceId } });
      await tx.e2EEEnvelope.deleteMany({
        where: { OR: [{ senderDeviceId: deviceId }, { recipientDeviceId: deviceId }] },
      });
      return { revokedSessions: sessions.count, currentSessionRevoked: await tx.session.count({
        where: { id: currentSessionId, deviceId, userId, revokedAt: now },
      }) > 0 };
    });
    if (!result) throw new ApiError(404, "NOT_FOUND", "Device was not found.");
    return { deviceId, revokedSessions: result.revokedSessions, currentSessionRevoked: result.currentSessionRevoked };
  }

  async claimApprovedDevice(value: unknown) {
    if (!isRecord(value) ||
        typeof value.challengeId !== "string" ||
        typeof value.secret !== "string" ||
        typeof value.installationId !== "string" ||
        value.installationId.trim().length < 8 ||
        value.installationId.trim().length > 128) {
      throw new ApiError(422, "VALIDATION_FAILED", "Device pairing details are invalid.");
    }
    const now = this.now();
    const secretHash = await sha256(value.secret);
    const deviceName = typeof value.deviceName === "string" ? value.deviceName.trim().slice(0, 120) : "SALLAM GO Web";
    const installationId = value.installationId.trim();

    const result = await this.db.$transaction(async (tx) => {
      const challenge = await tx.deviceLinkChallenge.findFirst({
        where: {
          id: value.challengeId as string,
          secretHash,
          expiresAt: { gt: now },
          approvedAt: { not: null },
          consumedAt: null,
          approvedByUserId: { not: null },
        },
        select: { id: true, approvedByUserId: true },
      });
      if (!challenge?.approvedByUserId) return null;

      const consumed = await tx.deviceLinkChallenge.updateMany({
        where: { id: challenge.id, secretHash, consumedAt: null, expiresAt: { gt: now } },
        data: { consumedAt: now },
      });
      if (consumed.count !== 1) return null;

      const device = await tx.device.upsert({
        where: { userId_installationId: { userId: challenge.approvedByUserId, installationId } },
        create: {
          userId: challenge.approvedByUserId,
          installationId,
          platform: "WEB" as DevicePlatform,
          name: deviceName,
          lastActiveAt: now,
        },
        update: { platform: "WEB", name: deviceName, lastActiveAt: now },
        select: { id: true, userId: true },
      });

      const refreshToken = generateOpaqueToken();
      const session = await tx.session.create({
        data: {
          userId: device.userId,
          deviceId: device.id,
          familyId: crypto.randomUUID(),
          refreshTokenHash: await hashOpaqueToken(refreshToken),
          expiresAt: new Date(now.getTime() + REFRESH_TTL_MS),
        },
        select: { id: true },
      });
      return { userId: device.userId, sessionId: session.id, refreshToken };
    });

    if (!result) return { status: "pending" as const };
    const issuedAt = Math.floor(now.getTime() / 1000);
    const accessToken = await signAccessToken(this.accessSecret, {
      sub: result.userId,
      sid: result.sessionId,
      iat: issuedAt,
      exp: issuedAt + ACCESS_TTL_SECONDS,
      iss: "sallam-api",
      aud: "sallam-clients",
    });
    return {
      status: "approved" as const,
      userId: result.userId,
      accessToken,
      refreshToken: result.refreshToken,
      tokenType: "Bearer" as const,
      expiresIn: ACCESS_TTL_SECONDS,
    };
  }
}
