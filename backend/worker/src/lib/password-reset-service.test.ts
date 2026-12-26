import { beforeEach, describe, expect, it, vi } from "vitest";
import { PasswordResetService } from "./password-reset-service";

vi.mock("./auth-crypto", () => ({
  createVerificationCodeMac: vi.fn(async () => "expected-mac"),
  generateVerificationCode: vi.fn(() => "123456"),
  hashPassword: vi.fn(async () => "new-password-hash"),
}));

const now = new Date("2026-12-15T08:00:00.000Z");
const user = { id: "11111111-1111-4111-8111-111111111111" };
const challenge = {
  id: "22222222-2222-4222-8222-222222222222",
  target: "person@example.com",
  channel: "EMAIL",
  purpose: "PASSWORD_RESET",
  codeMac: "expected-mac",
  expiresAt: new Date(now.getTime() + 60_000),
  consumedAt: null,
  attempts: 0,
  maxAttempts: 5,
};

describe("PasswordResetService.confirm", () => {
  let prisma: any;
  let tx: any;
  let service: PasswordResetService;

  beforeEach(() => {
    vi.clearAllMocks();
    tx = {
      verificationChallenge: {
        findFirst: vi.fn().mockResolvedValue({ ...challenge }),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      user: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      session: {
        updateMany: vi.fn().mockResolvedValue({ count: 2 }),
      },
    };
    prisma = {
      user: { findFirst: vi.fn().mockResolvedValue(user) },
      $transaction: vi.fn(async (callback: (client: unknown) => unknown, options: unknown) => callback(tx)),
    };
    service = new PasswordResetService(prisma, { send: vi.fn() } as any, "x".repeat(32), () => now);
  });

  it("updates the password and revokes sessions with a 20-second transaction timeout", async () => {
    await expect(service.confirm({
      email: " Person@Example.com ",
      challengeId: challenge.id,
      code: "123456",
      password: "new-secure-password",
    })).resolves.toEqual({ passwordUpdated: true, sessionsRevoked: true });

    expect(prisma.user.findFirst).toHaveBeenCalledWith({
      where: { email: "person@example.com", emailVerifiedAt: { not: null }, isActive: true, isBot: false },
      select: { id: true },
    });
    expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), {
      maxWait: 10_000,
      timeout: 20_000,
    });
    expect(tx.user.updateMany).toHaveBeenCalledWith({
      where: {
        id: user.id,
        email: "person@example.com",
        emailVerifiedAt: { not: null },
        isActive: true,
        isBot: false,
      },
      data: { passwordHash: "new-password-hash" },
    });
    expect(tx.session.updateMany).toHaveBeenCalledWith({
      where: { userId: user.id, revokedAt: null },
      data: { revokedAt: now, lastUsedAt: now },
    });
    expect(tx.user.findUnique).toBeUndefined();
  });

  it("does not open a transaction when no verified active account exists", async () => {
    prisma.user.findFirst.mockResolvedValue(null);

    await expect(service.confirm({
      email: "person@example.com",
      challengeId: challenge.id,
      code: "123456",
      password: "new-secure-password",
    })).rejects.toMatchObject({ status: 400, code: "BAD_REQUEST" });

    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("does not update the password when the challenge is invalid", async () => {
    tx.verificationChallenge.findFirst.mockResolvedValue(null);

    await expect(service.confirm({
      email: "person@example.com",
      challengeId: challenge.id,
      code: "123456",
      password: "new-secure-password",
    })).rejects.toMatchObject({ status: 400, code: "BAD_REQUEST" });

    expect(tx.user.updateMany).not.toHaveBeenCalled();
    expect(tx.session.updateMany).not.toHaveBeenCalled();
  });
});
