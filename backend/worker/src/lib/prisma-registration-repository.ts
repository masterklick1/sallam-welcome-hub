import type { PrismaClient } from "../generated/prisma/client";
import type {
  ChallengeVerificationResult,
  PendingRegistrationRecord,
  RegistrationChallengeRecord,
  RegistrationRepository,
} from "./registration-service";

type VerificationInput = {
  registrationId: string;
  challengeId: string;
  channel: "EMAIL" | "SMS";
  candidateMac: string;
  now: Date;
};

export class PrismaRegistrationRepository implements RegistrationRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async createPendingRegistration(input: {
    registrationId: string;
    registration: {
      username: string;
      displayName: string;
      email: string;
      phone: string;
      password: string;
    };
    passwordHash: string;
    registrationExpiresAt: Date;
    challenges: [RegistrationChallengeRecord, RegistrationChallengeRecord];
  }): Promise<PendingRegistrationRecord> {
    return this.prisma.$transaction(async (tx) => {
      await tx.registrationAttempt.create({
        data: {
          id: input.registrationId,
          username: input.registration.username,
          displayName: input.registration.displayName,
          email: input.registration.email,
          phone: input.registration.phone,
          passwordHash: input.passwordHash,
          expiresAt: input.registrationExpiresAt,
          challenges: {
            create: input.challenges.map((challenge) => ({
              id: challenge.id,
              target: challenge.target,
              channel: challenge.channel,
              purpose: challenge.purpose,
              codeMac: challenge.codeMac,
              expiresAt: challenge.expiresAt,
            })),
          },
        },
      });

      const email = input.challenges.find((item) => item.channel === "EMAIL");
      const phone = input.challenges.find((item) => item.channel === "SMS");
      if (!email || !phone) throw new Error("Both registration challenges are required.");

      return {
        id: input.registrationId,
        expiresAt: input.registrationExpiresAt,
        emailChallengeId: email.id,
        phoneChallengeId: phone.id,
      };
    });
  }

  async verifyChallenge(input: VerificationInput): Promise<{
    result: ChallengeVerificationResult;
    emailVerified?: boolean;
    phoneVerified?: boolean;
  }> {
    return this.prisma.$transaction(async (tx) => {
      const registrationState = await tx.registrationAttempt.findUnique({
        where: { id: input.registrationId },
        select: { expiresAt: true, completedAt: true },
      });
      if (!registrationState) return { result: "NOT_FOUND" as const };
      if (registrationState.completedAt || registrationState.expiresAt <= input.now) {
        return { result: "EXPIRED" as const };
      }

      const challenge = await tx.verificationChallenge.findFirst({
        where: {
          id: input.challengeId,
          registrationId: input.registrationId,
          channel: input.channel,
          purpose: "REGISTRATION",
        },
      });

      if (!challenge) return { result: "NOT_FOUND" as const };
      if (challenge.consumedAt) return { result: "ALREADY_USED" as const };
      if (challenge.expiresAt <= input.now) return { result: "EXPIRED" as const };
      if (challenge.attempts >= challenge.maxAttempts) return { result: "ATTEMPTS_EXHAUSTED" as const };

      if (challenge.codeMac !== input.candidateMac) {
        const changed = await tx.verificationChallenge.updateMany({
          where: {
            id: challenge.id,
            consumedAt: null,
            expiresAt: { gt: input.now },
            attempts: { lt: challenge.maxAttempts },
          },
          data: { attempts: { increment: 1 } },
        });

        if (changed.count === 0) {
          const latest = await tx.verificationChallenge.findUnique({ where: { id: challenge.id } });
          if (!latest) return { result: "NOT_FOUND" as const };
          if (latest.consumedAt) return { result: "ALREADY_USED" as const };
          if (latest.expiresAt <= input.now) return { result: "EXPIRED" as const };
          if (latest.attempts >= latest.maxAttempts) return { result: "ATTEMPTS_EXHAUSTED" as const };
        }

        const latest = await tx.verificationChallenge.findUnique({ where: { id: challenge.id } });
        return {
          result: latest && latest.attempts >= latest.maxAttempts
            ? "ATTEMPTS_EXHAUSTED" as const
            : "INVALID" as const,
        };
      }

      const consumed = await tx.verificationChallenge.updateMany({
        where: {
          id: challenge.id,
          consumedAt: null,
          expiresAt: { gt: input.now },
          attempts: { lt: challenge.maxAttempts },
          codeMac: input.candidateMac,
        },
        data: { consumedAt: input.now },
      });
      if (consumed.count !== 1) return { result: "ALREADY_USED" as const };

      await tx.registrationAttempt.update({
        where: { id: input.registrationId },
        data: input.channel === "EMAIL"
          ? { emailVerifiedAt: input.now }
          : { phoneVerifiedAt: input.now },
      });

      const registration = await tx.registrationAttempt.findUnique({
        where: { id: input.registrationId },
        select: { username: true, displayName: true, email: true, phone: true, passwordHash: true, emailVerifiedAt: true, phoneVerifiedAt: true },
      });
      if (!registration) return { result: "NOT_FOUND" as const };

      const emailVerified = registration.emailVerifiedAt !== null;
      const phoneVerified = registration.phoneVerifiedAt !== null;
      let accountCreated = false;
      let userId: string | undefined;

      if (emailVerified && phoneVerified) {
        const completed = await tx.registrationAttempt.updateMany({
          where: {
            id: input.registrationId,
            completedAt: null,
            expiresAt: { gt: input.now },
            emailVerifiedAt: { not: null },
            phoneVerifiedAt: { not: null },
          },
          data: { completedAt: input.now },
        });

        if (completed.count === 1) {
          const user = await tx.user.create({
            data: {
              username: registration.username,
              displayName: registration.displayName,
              email: registration.email,
              phone: registration.phone,
              passwordHash: registration.passwordHash,
              emailVerifiedAt: registration.emailVerifiedAt,
              phoneVerifiedAt: registration.phoneVerifiedAt,
            },
            select: { id: true },
          });
          accountCreated = true;
          userId = user.id;
        }
      }

      return {
        result: "VERIFIED" as const,
        emailVerified,
        phoneVerified,
        accountCreated,
        ...(userId ? { userId } : {}),
      };
    });
  }

  async invalidateRegistration(registrationId: string, invalidatedAt: Date): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await tx.registrationAttempt.updateMany({
        where: { id: registrationId, completedAt: null },
        data: { expiresAt: invalidatedAt },
      });
      await tx.verificationChallenge.updateMany({
        where: { registrationId, consumedAt: null },
        data: { consumedAt: invalidatedAt },
      });
    });
  }
}
