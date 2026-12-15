import { describe, expect, it, vi } from "vitest";
import { PrismaRegistrationRepository } from "./prisma-registration-repository";

describe("PrismaRegistrationRepository.createPendingRegistration", () => {
  const now = new Date("2026-12-15T08:00:00.000Z");
  const input = {
    registrationId: "11111111-1111-4111-8111-111111111111",
    registration: { username: "sallam_user", displayName: "Sallam User", email: "user@example.com", password: "unused-by-repository" },
    passwordHash: "hashed-password",
    registrationExpiresAt: new Date(now.getTime() + 30 * 60_000),
    challenges: [{
      id: "22222222-2222-4222-8222-222222222222",
      registrationId: "11111111-1111-4111-8111-111111111111",
      target: "user@example.com",
      channel: "EMAIL" as const,
      purpose: "REGISTRATION" as const,
      codeMac: "mac",
      expiresAt: new Date(now.getTime() + 10 * 60_000),
    }],
  };

  const emailChallenge = input.challenges[0]!;

  it("persists the attempt and nested challenge in one atomic Prisma create without opening an interactive transaction", async () => {
    const prisma = {
      registrationAttempt: { create: vi.fn().mockResolvedValue({ id: input.registrationId }) },
      $transaction: vi.fn(),
    };
    const repository = new PrismaRegistrationRepository(prisma as never);

    await expect(repository.createPendingRegistration(input)).resolves.toEqual({
      id: input.registrationId,
      expiresAt: input.registrationExpiresAt,
      emailChallengeId: emailChallenge.id,
    });

    expect(prisma.registrationAttempt.create).toHaveBeenCalledOnce();
    expect(prisma.registrationAttempt.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        id: input.registrationId,
        username: "sallam_user",
        email: "user@example.com",
        phone: "",
        passwordHash: "hashed-password",
        challenges: { create: [{
          id: input.challenges[0].id,
          target: "user@example.com",
          channel: "EMAIL",
          purpose: "REGISTRATION",
          codeMac: "mac",
          expiresAt: emailChallenge.expiresAt,
        }] },
      }),
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("rejects a missing email challenge before writing anything", async () => {
    const prisma = { registrationAttempt: { create: vi.fn() }, $transaction: vi.fn() };
    const repository = new PrismaRegistrationRepository(prisma as never);

    await expect(repository.createPendingRegistration({ ...input, challenges: [] }))
      .rejects.toThrow("Email registration challenge is required.");
    expect(prisma.registrationAttempt.create).not.toHaveBeenCalled();
  });
});
