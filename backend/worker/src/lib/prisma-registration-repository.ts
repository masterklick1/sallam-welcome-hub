import type { PrismaClient } from "../generated/prisma/client";
import type { ChallengeVerificationResult, PendingRegistrationRecord, RegistrationChallengeRecord, RegistrationRepository } from "./registration-service";

type VerificationInput = { registrationId: string; challengeId: string; channel: "EMAIL" | "SMS"; candidateMac: string; now: Date };
const TRANSACTION_OPTIONS = { maxWait: 10_000, timeout: 20_000 } as const;

export class PrismaRegistrationRepository implements RegistrationRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async createPendingRegistration(input: {
    registrationId: string;
    registration: { username: string; displayName: string; email: string; phone?: string; password: string };
    passwordHash: string;
    registrationExpiresAt: Date;
    challenges: RegistrationChallengeRecord[];
  }): Promise<PendingRegistrationRecord> {
    // Validate before writing so a malformed request cannot leave an orphan attempt.
    const email = input.challenges.find((item) => item.channel === "EMAIL");
    if (!email) throw new Error("Email registration challenge is required.");

    // Prisma nested create is one atomic database operation. An interactive
    // transaction here added a transaction handshake without providing any
    // additional atomicity and was the source of register/start 500s.
    await this.prisma.registrationAttempt.create({
      data: {
        id: input.registrationId,
        username: input.registration.username,
        displayName: input.registration.displayName,
        email: input.registration.email,
        // The legacy column is non-null; empty means no phone supplied. User.phone remains NULL.
        phone: input.registration.phone ?? "",
        passwordHash: input.passwordHash,
        expiresAt: input.registrationExpiresAt,
        challenges: { create: input.challenges.map((challenge) => ({
          id: challenge.id, target: challenge.target, channel: challenge.channel, purpose: challenge.purpose,
          codeMac: challenge.codeMac, expiresAt: challenge.expiresAt,
        })) },
      },
    });
    return { id: input.registrationId, expiresAt: input.registrationExpiresAt, emailChallengeId: email.id };
  }

  async verifyChallenge(input: VerificationInput): Promise<{
    result: ChallengeVerificationResult; emailVerified?: boolean; phoneVerified?: boolean; accountCreated?: boolean; userId?: string; sallamGoNumber?: string;
  }> {
    return this.prisma.$transaction(async (tx) => {
      const attempt = await tx.registrationAttempt.findUnique({
        where: { id: input.registrationId },
        select: { expiresAt: true, completedAt: true },
      });
      if (!attempt) return { result: "NOT_FOUND" as const };
      if (attempt.completedAt || attempt.expiresAt <= input.now) return { result: "EXPIRED" as const };

      const challenge = await tx.verificationChallenge.findFirst({
        where: { id: input.challengeId, registrationId: input.registrationId, channel: input.channel, purpose: "REGISTRATION" },
      });
      if (!challenge) return { result: "NOT_FOUND" as const };
      if (challenge.consumedAt) return { result: "ALREADY_USED" as const };
      if (challenge.expiresAt <= input.now) return { result: "EXPIRED" as const };
      if (challenge.attempts >= challenge.maxAttempts) return { result: "ATTEMPTS_EXHAUSTED" as const };

      if (challenge.codeMac !== input.candidateMac) {
        const changed = await tx.verificationChallenge.updateMany({
          where: { id: challenge.id, consumedAt: null, expiresAt: { gt: input.now }, attempts: { lt: challenge.maxAttempts } },
          data: { attempts: { increment: 1 } },
        });
        if (changed.count === 0) return { result: "ATTEMPTS_EXHAUSTED" as const };
        const latest = await tx.verificationChallenge.findUnique({ where: { id: challenge.id }, select: { attempts: true, maxAttempts: true } });
        return { result: latest && latest.attempts >= latest.maxAttempts ? "ATTEMPTS_EXHAUSTED" as const : "INVALID" as const };
      }

      const consumed = await tx.verificationChallenge.updateMany({
        where: { id: challenge.id, consumedAt: null, expiresAt: { gt: input.now }, attempts: { lt: challenge.maxAttempts }, codeMac: input.candidateMac },
        data: { consumedAt: input.now },
      });
      if (consumed.count !== 1) return { result: "ALREADY_USED" as const };

      await tx.registrationAttempt.update({ where: { id: input.registrationId }, data: { emailVerifiedAt: input.now } });
      const registration = await tx.registrationAttempt.findUnique({
        where: { id: input.registrationId },
        select: { username: true, displayName: true, email: true, phone: true, passwordHash: true, emailVerifiedAt: true },
      });
      if (!registration?.emailVerifiedAt) return { result: "NOT_FOUND" as const };

      const completed = await tx.registrationAttempt.updateMany({
        where: { id: input.registrationId, completedAt: null, expiresAt: { gt: input.now }, emailVerifiedAt: { not: null } },
        data: { completedAt: input.now },
      });
      if (completed.count !== 1) return { result: "ALREADY_USED" as const };

      // Allocate inside the account transaction; PostgreSQL sequence handles concurrent signups.
      const allocated = await tx.$queryRaw<Array<{ value: string }>>`SELECT nextval('sallam_go_number_seq')::text AS value`;
      const sequenceValue = allocated[0]?.value;
      if (!sequenceValue || !/^[0-9]{9}$/.test(sequenceValue)) throw new Error("SALLAM-Go number sequence is exhausted or misconfigured.");
      const sallamGoNumber = `+999${sequenceValue}`;
      const user = await tx.user.create({
        data: {
          username: registration.username,
          displayName: registration.displayName,
          email: registration.email,
          sallamGoNumber,
          ...(registration.phone ? { phone: registration.phone } : {}),
          passwordHash: registration.passwordHash,
          emailVerifiedAt: registration.emailVerifiedAt,
        },
        select: { id: true, sallamGoNumber: true },
      });
      return { result: "VERIFIED" as const, emailVerified: true, phoneVerified: false, accountCreated: true, userId: user.id, sallamGoNumber: user.sallamGoNumber };
    }, TRANSACTION_OPTIONS);
  }

  async invalidateRegistration(registrationId: string, invalidatedAt: Date): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await tx.registrationAttempt.updateMany({ where: { id: registrationId, completedAt: null }, data: { expiresAt: invalidatedAt } });
      await tx.verificationChallenge.updateMany({ where: { registrationId, consumedAt: null }, data: { consumedAt: invalidatedAt } });
    }, TRANSACTION_OPTIONS);
  }
}
