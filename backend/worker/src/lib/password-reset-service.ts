import type { PrismaClient } from "../generated/prisma/client";
import { ApiError } from "./api-error";
import { createVerificationCodeMac, generateVerificationCode, hashPassword } from "./auth-crypto";
import type { VerificationDeliveryProvider } from "./verification-delivery";

const CODE_TTL_MS = 10 * 60 * 1000;
const GENERIC_RESULT = { accepted: true, message: "Если аккаунт с таким email существует, код подтверждения отправлен." };

export class PasswordResetService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly emailProvider: VerificationDeliveryProvider,
    private readonly secret: string,
    private readonly now: () => Date = () => new Date(),
  ) {
    if (secret.length < 32) throw new Error("SALLAM_VERIFICATION_SECRET must contain at least 32 characters.");
  }

  async requestCode(value: unknown) {
    if (!value || typeof value !== "object" || Array.isArray(value) ||
        typeof (value as Record<string, unknown>).email !== "string") {
      throw new ApiError(422, "VALIDATION_FAILED", "Enter a valid email address.");
    }
    const email = ((value as { email: string }).email).trim().toLowerCase();
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
      throw new ApiError(422, "VALIDATION_FAILED", "Enter a valid email address.");
    }
    const user = await this.prisma.user.findFirst({
      where: { email, emailVerifiedAt: { not: null }, isActive: true, isBot: false },
      select: { id: true },
    });
    const now = this.now();
    const challengeId = crypto.randomUUID();
    const code = generateVerificationCode();
    const codeMac = await createVerificationCodeMac(this.secret, challengeId, code);
    await this.prisma.$transaction(async (tx) => {
      await tx.verificationChallenge.updateMany({
        where: { target: email, purpose: "PASSWORD_RESET", consumedAt: null },
        data: { consumedAt: now },
      });
      await tx.verificationChallenge.create({
        data: {
          id: challengeId, target: email, channel: "EMAIL", purpose: "PASSWORD_RESET",
          codeMac, expiresAt: new Date(now.getTime() + CODE_TTL_MS), maxAttempts: 5,
        },
      });
    }, { maxWait: 10_000, timeout: 20_000 });

    if (user) try {
      await this.emailProvider.send({
        channel: "EMAIL", purpose: "PASSWORD_RESET", destination: email, code,
        expiresAt: new Date(now.getTime() + CODE_TTL_MS),
      });
    } catch (error) {
      await this.prisma.verificationChallenge.updateMany({
        where: { id: challengeId, consumedAt: null }, data: { consumedAt: this.now() },
      });
      console.error("Password reset email delivery failed:", error instanceof Error ? error.message : String(error));
      throw new ApiError(503, "EMAIL_DELIVERY_FAILED", "Не удалось отправить код. Попробуйте позже.");
    }
    return { ...GENERIC_RESULT, challengeId };
  }

  async confirm(value: unknown) {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new ApiError(422, "VALIDATION_FAILED", "Reset details are invalid.");
    }
    const input = value as Record<string, unknown>;
    const email = typeof input.email === "string" ? input.email.trim().toLowerCase() : "";
    const challengeId = typeof input.challengeId === "string" ? input.challengeId : "";
    const code = typeof input.code === "string" ? input.code : "";
    const password = typeof input.password === "string" ? input.password : "";
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) || !/^[0-9a-f-]{36}$/i.test(challengeId) ||
        !/^[0-9]{6}$/.test(code) || password.length < 8 || password.length > 128) {
      throw new ApiError(422, "VALIDATION_FAILED", "Проверьте email, код и новый пароль (не менее 8 символов).");
    }
    const now = this.now();
    const candidateMac = await createVerificationCodeMac(this.secret, challengeId, code);
    // Keep the CPU-heavy PBKDF2 derivation outside the interactive transaction.
    const passwordHash = await hashPassword(password);
    // Resolve the verified active account before opening the transaction. Re-check
    // those predicates in the transactional update to preserve the security guard.
    const user = await this.prisma.user.findFirst({
      where: { email, emailVerifiedAt: { not: null }, isActive: true, isBot: false },
      select: { id: true },
    });
    if (!user) {
      throw new ApiError(400, "BAD_REQUEST", "Код неверный, истёк или уже использован.");
    }
    const result = await this.prisma.$transaction(async (tx) => {
      const challenge = await tx.verificationChallenge.findFirst({
        where: { id: challengeId, target: email, channel: "EMAIL", purpose: "PASSWORD_RESET" },
      });
      if (!challenge || challenge.consumedAt || challenge.expiresAt <= now) return "INVALID";
      if (challenge.attempts >= challenge.maxAttempts) return "LOCKED";
      if (challenge.codeMac !== candidateMac) {
        const changed = await tx.verificationChallenge.updateMany({
          where: { id: challengeId, consumedAt: null, expiresAt: { gt: now }, attempts: { lt: challenge.maxAttempts } },
          data: { attempts: { increment: 1 } },
        });
        return changed.count ? "INVALID" : "LOCKED";
      }
      const consumed = await tx.verificationChallenge.updateMany({
        where: { id: challengeId, target: email, consumedAt: null, expiresAt: { gt: now }, attempts: { lt: challenge.maxAttempts }, codeMac: candidateMac },
        data: { consumedAt: now },
      });
      if (consumed.count !== 1) return "INVALID";
      const updated = await tx.user.updateMany({
        where: { id: user.id, email, emailVerifiedAt: { not: null }, isActive: true, isBot: false },
        data: { passwordHash },
      });
      if (updated.count !== 1) return "INVALID";
      await tx.session.updateMany({
        where: { userId: user.id, revokedAt: null },
        data: { revokedAt: now, lastUsedAt: now },
      });
      return "OK";
    }, { maxWait: 10_000, timeout: 20_000 });
    if (result === "LOCKED") throw new ApiError(429, "RATE_LIMITED", "Слишком много попыток. Запросите новый код.");
    if (result !== "OK") throw new ApiError(400, "BAD_REQUEST", "Код неверный, истёк или уже использован.");
    return { passwordUpdated: true, sessionsRevoked: true };
  }
}
