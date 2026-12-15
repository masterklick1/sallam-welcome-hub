import { describe, expect, it, vi } from "vitest";
import { ApiError } from "./api-error";
import { RegistrationService, type RegistrationRepository } from "./registration-service";
import type { VerificationDeliveryProvider } from "./verification-delivery";

const validInput = { username: "sallam_user", displayName: "Sallam User", email: "user@example.com", password: "correct-horse-battery" };
function repository(): RegistrationRepository {
  return {
    createPendingRegistration: vi.fn(async (input) => ({ id: input.registrationId, expiresAt: input.registrationExpiresAt, emailChallengeId: input.challenges[0].id })),
    verifyChallenge: vi.fn(async () => ({ result: "VERIFIED" as const, emailVerified: true, phoneVerified: false, accountCreated: true, userId: "00000000-0000-4000-8000-000000000009", sallamGoNumber: "+999100000001" })),
    invalidateRegistration: vi.fn(async () => undefined),
  };
}
function emailProvider(): VerificationDeliveryProvider {
  return { channel: "EMAIL", send: vi.fn(async () => undefined) };
}

describe("RegistrationService email-first flow", () => {
  it("accepts registration without a phone number and sends only email verification", async () => {
    const repo = repository();
    const email = emailProvider();
    const service = new RegistrationService(repo, [email], "test-verification-secret-with-at-least-32-characters");
    const result = await service.start(validInput);
    expect(result.registrationId).toBeTruthy();
    expect(result.emailChallengeId).toBeTruthy();
    expect(result).not.toHaveProperty("phoneChallengeId");
    expect(email.send).toHaveBeenCalledOnce();
    const saved = vi.mocked(repo.createPendingRegistration).mock.calls[0]?.[0];
    expect(saved?.challenges).toHaveLength(1);
    expect(saved?.challenges[0]?.channel).toBe("EMAIL");
    expect(saved?.registration.phone).toBeUndefined();
    expect(saved?.passwordHash).not.toBe(validInput.password);
  });

  it("keeps a supplied phone optional and does not require an SMS provider", async () => {
    const repo = repository();
    const service = new RegistrationService(repo, [emailProvider()], "test-verification-secret-with-at-least-32-characters");
    await expect(service.start({ ...validInput, phone: "+992900000000" })).resolves.toHaveProperty("emailChallengeId");
    expect(repo.createPendingRegistration).toHaveBeenCalledOnce();
  });

  it("fails closed when email delivery is not configured", async () => {
    const repo = repository();
    const service = new RegistrationService(repo, [], "test-verification-secret-with-at-least-32-characters");
    await expect(service.start(validInput)).rejects.toMatchObject({ status: 503, code: "SERVICE_NOT_CONFIGURED" });
    expect(repo.createPendingRegistration).not.toHaveBeenCalled();
  });

  it("verifies email and reports the created account", async () => {
    const repo = repository();
    const service = new RegistrationService(repo, [emailProvider()], "test-verification-secret-with-at-least-32-characters");
    const state = await service.verify({
      registrationId: "00000000-0000-4000-8000-000000000001",
      challengeId: "00000000-0000-4000-8000-000000000002",
      code: "012345",
      channel: "EMAIL",
    });
    expect(state).toEqual({
      emailVerified: true,
      phoneVerified: false,
      accountCreated: true,
      userId: "00000000-0000-4000-8000-000000000009",
      sallamGoNumber: "+999100000001",
    });
  });

  it("rejects SMS as a registration verification channel", async () => {
    const repo = repository();
    const service = new RegistrationService(repo, [emailProvider()], "test-verification-secret-with-at-least-32-characters");
    await expect(service.verify({
      registrationId: "00000000-0000-4000-8000-000000000001",
      challengeId: "00000000-0000-4000-8000-000000000002",
      code: "012345",
      channel: "SMS",
    })).rejects.toBeInstanceOf(ApiError);
    expect(repo.verifyChallenge).not.toHaveBeenCalled();
  });
});
