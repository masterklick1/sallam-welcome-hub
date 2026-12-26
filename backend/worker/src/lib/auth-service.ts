import type { PrismaClient } from "../generated/prisma/client";
import { ApiError } from "./api-error";
import {
  generateOpaqueToken,
  hashOpaqueToken,
  signAccessToken,
  verifyAccessToken,
  verifyPassword,
} from "./auth-crypto";
import { normalizeSallamGoLoginNumber, validateDeviceInput } from "./validation";

const ACCESS_TTL_SECONDS = 15 * 60;
const REFRESH_TTL_MS = 30 * 24 * 60 * 60 * 1000;

type LoginInput = {
  identifier: string;
  password: string;
  device: unknown;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseLoginInput(value: unknown): LoginInput {
  if (!isRecord(value)) throw new ApiError(422, "VALIDATION_FAILED", "Login details are invalid.");
  const identifier = typeof value.identifier === "string" ? value.identifier.trim() : "";
  const password = typeof value.password === "string" ? value.password : "";
  if (identifier.length < 3 || identifier.length > 254 || password.length < 1 || password.length > 128) {
    throw new ApiError(422, "VALIDATION_FAILED", "Login details are invalid.");
  }
  const device = validateDeviceInput(value.device);
  if (!device.success) {
    throw new ApiError(422, "VALIDATION_FAILED", "Device details are invalid.", { details: { issues: device.issues } });
  }
  return { identifier, password, device: device.value };
}

function normalizeIdentifier(identifier: string): string {
  return identifier.trim().toLowerCase();
}

export class AuthService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly accessSecret: string,
    private readonly now: () => Date = () => new Date(),
  ) {
    if (accessSecret.length < 32) throw new ApiError(503, "SERVICE_NOT_CONFIGURED", "Authentication is not configured.");
  }

  private async issueAccessToken(userId: string, sessionId: string): Promise<string> {
    const issuedAt = Math.floor(this.now().getTime() / 1000);
    return signAccessToken(this.accessSecret, {
      sub: userId,
      sid: sessionId,
      iat: issuedAt,
      exp: issuedAt + ACCESS_TTL_SECONDS,
      iss: "sallam-api",
      aud: "sallam-clients",
    });
  }

  private async createSession(userId: string, deviceId: string, familyId: string) {
    const refreshToken = generateOpaqueToken();
    const session = await this.prisma.session.create({
      data: {
        userId,
        deviceId,
        familyId,
        refreshTokenHash: await hashOpaqueToken(refreshToken),
        expiresAt: new Date(this.now().getTime() + REFRESH_TTL_MS),
      },
      select: { id: true },
    });
    return {
      accessToken: await this.issueAccessToken(userId, session.id),
      refreshToken,
      tokenType: "Bearer" as const,
      expiresIn: ACCESS_TTL_SECONDS,
    };
  }

  async login(value: unknown) {
    const input = parseLoginInput(value);
    const identifier = normalizeIdentifier(input.identifier);
    const sallamGoNumber = normalizeSallamGoLoginNumber(input.identifier);
    const user = await this.prisma.user.findFirst({
      where: {
        isBot: false,
        OR: [
          { username: identifier },
          { email: identifier },
          { phone: input.identifier.trim(), phoneVerifiedAt: { not: null } },
          ...(sallamGoNumber ? [{ sallamGoNumber }] : []),
        ],
      },
      select: {
        id: true,
        email: true,
        passwordHash: true,
        isActive: true,
        emailVerifiedAt: true,
        phoneVerifiedAt: true,
      },
    });

    if (!user || !user.isActive || !user.emailVerifiedAt ||
        !(await verifyPassword(input.password, user.passwordHash))) {
      throw new ApiError(401, "INVALID_CREDENTIALS", "Username, email, verified phone, SALLAM-GO number or password is incorrect.");
    }

    const deviceInput = input.device as {
      platform: "WEB" | "ANDROID" | "WINDOWS";
      installationId: string;
      name?: string;
      appVersion?: string;
    };
    // A sign-in from an installation this account has never used, while it already
    // has other devices, is reported to the owner by email.
    const [knownDevice, otherDevices] = await Promise.all([
      this.prisma.device.findUnique({
        where: { userId_installationId: { userId: user.id, installationId: deviceInput.installationId } },
        select: { id: true },
      }),
      this.prisma.device.count({ where: { userId: user.id } }),
    ]);
    const device = await this.prisma.device.upsert({
      where: { userId_installationId: { userId: user.id, installationId: deviceInput.installationId } },
      create: {
        userId: user.id,
        installationId: deviceInput.installationId,
        platform: deviceInput.platform,
        ...(deviceInput.name ? { name: deviceInput.name } : {}),
        ...(deviceInput.appVersion ? { appVersion: deviceInput.appVersion } : {}),
        lastActiveAt: this.now(),
      },
      update: {
        platform: deviceInput.platform,
        ...(deviceInput.name ? { name: deviceInput.name } : {}),
        ...(deviceInput.appVersion ? { appVersion: deviceInput.appVersion } : {}),
        lastActiveAt: this.now(),
      },
      select: { id: true },
    });

    const familyId = crypto.randomUUID();
    const tokens = await this.createSession(user.id, device.id, familyId);
    return {
      userId: user.id, ...tokens,
      newDevice: !knownDevice && otherDevices > 0 && user.email
        ? { email: user.email, deviceName: deviceInput.name ?? "" }
        : null,
    };
  }

  async refresh(value: unknown) {
    if (!isRecord(value) || typeof value.refreshToken !== "string" ||
        value.refreshToken.length < 32 || value.refreshToken.length > 256) {
      throw new ApiError(422, "VALIDATION_FAILED", "Refresh token is invalid.");
    }
    const oldHash = await hashOpaqueToken(value.refreshToken);
    const now = this.now();

    const rotated = await this.prisma.$transaction(async (tx) => {
      const old = await tx.session.findUnique({
        where: { refreshTokenHash: oldHash },
        select: {
          id: true, userId: true, deviceId: true, familyId: true,
          expiresAt: true, revokedAt: true,
        },
      });
      if (!old) return null;

      // A rotated refresh token can be submitted concurrently by another app tab.
      // Reject the stale token, but never revoke the successor session family:
      // doing so would sign out every active tab/device after a harmless race.
      if (old.revokedAt) return null;
      if (old.expiresAt <= now) return null;

      const claimed = await tx.session.updateMany({
        where: { id: old.id, refreshTokenHash: oldHash, revokedAt: null, expiresAt: { gt: now } },
        data: { revokedAt: now, rotatedAt: now, lastUsedAt: now },
      });
      if (claimed.count !== 1) return null;

      const refreshToken = generateOpaqueToken();
      const session = await tx.session.create({
        data: {
          userId: old.userId,
          deviceId: old.deviceId,
          familyId: old.familyId,
          refreshTokenHash: await hashOpaqueToken(refreshToken),
          expiresAt: new Date(now.getTime() + REFRESH_TTL_MS),
        },
        select: { id: true },
      });
      return { userId: old.userId, sessionId: session.id, refreshToken };
    }, {
      // Refresh requests can arrive in bursts from multiple app tabs/devices.
      // Give Prisma's transaction queue time to acquire a connection instead
      // of failing the refresh immediately under brief database contention.
      maxWait: 10_000,
      timeout: 15_000,
    });

    if (!rotated) throw new ApiError(401, "INVALID_REFRESH_TOKEN", "Refresh token is invalid or expired.");
    return {
      userId: rotated.userId,
      accessToken: await this.issueAccessToken(rotated.userId, rotated.sessionId),
      refreshToken: rotated.refreshToken,
      tokenType: "Bearer" as const,
      expiresIn: ACCESS_TTL_SECONDS,
    };
  }

  async authenticateToken(authorization: string | null) {
    if (!authorization?.startsWith("Bearer ")) throw new ApiError(401, "UNAUTHORIZED", "Authentication is required.");
    const claims = await verifyAccessToken(this.accessSecret, authorization.slice(7));
    if (!claims) throw new ApiError(401, "UNAUTHORIZED", "Access token is invalid or expired.");
    return { userId: claims.sub, sessionId: claims.sid };
  }

  async authenticate(authorization: string | null) {
    const claims = await this.authenticateToken(authorization);
    const session = await this.prisma.session.findFirst({
      where: {
        id: claims.sessionId,
        userId: claims.userId,
        revokedAt: null,
        expiresAt: { gt: this.now() },
        user: { is: { isActive: true, isBot: false } },
      },
      select: { id: true, userId: true, deviceId: true },
    });
    if (!session) throw new ApiError(401, "UNAUTHORIZED", "Session is no longer active.");
    return { userId: session.userId, sessionId: session.id, deviceId: session.deviceId };
  }

  async logout(sessionId: string, userId: string) {
    await this.prisma.session.updateMany({
      where: { id: sessionId, userId, revokedAt: null },
      data: { revokedAt: this.now(), lastUsedAt: this.now() },
    });
    return { signedOut: true };
  }
}
