import { describe, expect, it, vi } from "vitest";
import { ApiError } from "./api-error";
import { RegistrationService, type RegistrationRepository } from "./registration-service";
import { UnconfiguredVerificationProvider, type VerificationDeliveryProvider } from "./verification-delivery";

const validInput = {
  username: "sallam_user",
  displayName: "Sallam User",
  email: "user@example.com",
  phone: "+992900000000",
  password: "correct-horse-battery",
};

function repository(): RegistrationRepository {
  return {
    createPendingRegistration: vi.fn(async (input) => ({
      id: input.registrationId,
      expiresAt: input.registrationExpiresAt,
      emailChallengeId: input.challenges[0].id,
      phoneChallengeId: input.challenges[1].id,
    })),
    verifyChallenge: vi.fn(async () => ({
      result: "VERIFIED" as const,
      emailVerified: true,
      phoneVerified: false,
    })),
    invalidateRegistration: vi.fn(async () => undefined),
  };
}

function provider(channel: "EMAIL" | "SMS"): VerificationDeliveryProvider {
  return { channel, send: vi.fn(async () => undefined) };
}

describe("RegistrationService", () => {
  it("rejects invalid registration before touching persistence", async () => {
    const repo = repository();
    const service = new RegistrationService(
      repo,
      [provider("EMAIL"), provider("SMS")],
      "test-verification-secret-with-at-least-32-characters",
    );

    await expect(service.start({ ...validInput, phone: "123" })).rejects.toMatchObject({
      status: 422,
      code: "VALIDATION_FAILED",
    });
    expect(repo.createPendingRegistration).not.toHaveBeenCalled();
  });

  it("fails closed when a real delivery provider is not configured", async () => {
    const repo = repository();
    const service = new RegistrationService(
      repo,
      [provider("EMAIL"), new UnconfiguredVerificationProvider("SMS")],
      "test-verification-secret-with-at-least-32-characters",
    );

    await expect(service.start(validInput)).rejects.toMatchObject({
      status: 503,
      code: "SERVICE_NOT_CONFIGURED",
    });
    expect(repo.createPendingRegistration).not.toHaveBeenCalled();
  });

  it("creates a pending registration and sends both verification codes without returning them", async () => {
    const repo = repository();
    const email = provider("EMAIL");
    const sms = provider("SMS");
    const service = new RegistrationService(
      repo,
      [email, sms],
      "test-verification-secret-with-at-least-32-characters",
      () => new Date("2026-12-14T12:00:00.000Z"),
    );

    const result = await service.start(validInput);

    expect(result.registrationId).toBeTruthy();
    expect(result.emailChallengeId).toBeTruthy();
    expect(result.phoneChallengeId).toBeTruthy();
    expect(result).not.toHaveProperty("emailCode");
    expect(result).not.toHaveProperty("phoneCode");
    expect(email.send).toHaveBeenCalledOnce();
    expect(sms.send).toHaveBeenCalledOnce();
    expect(repo.createPendingRegistration).toHaveBeenCalledOnce();
    const stored = vi.mocked(repo.createPendingRegistration).mock.calls[0]?.[0];
    expect(stored?.passwordHash).not.toBe(validInput.password);
    expect(stored?.challenges.every((challenge) => challenge.codeMac.length > 20)).toBe(true);
  });

  it("invalidates the pending registration if either delivery provider fails", async () => {
    const repo = repository();
    const email = provider("EMAIL");
    const sms: VerificationDeliveryProvider = {
      channel: "SMS",
      send: vi.fn(async () => { throw new Error("provider unavailable"); }),
    };
    const service = new RegistrationService(
      repo,
      [email, sms],
      "test-verification-secret-with-at-least-32-characters",
    );

    await expect(service.start(validInput)).rejects.toMatchObject({
      status: 503,
      code: "SERVICE_NOT_CONFIGURED",
    });
    expect(repo.invalidateRegistration).toHaveBeenCalledOnce();
  });

  it("records a verified challenge through the repository's atomic operation", async () => {
    const repo = repository();
    const service = new RegistrationService(
      repo,
      [provider("EMAIL"), provider("SMS")],
      "test-verification-secret-with-at-least-32-characters",
    );
    const state = await service.verify({
      registrationId: "00000000-0000-4000-8000-000000000001",
      challengeId: "00000000-0000-4000-8000-000000000002",
      code: "012345",
      channel: "EMAIL",
    });

    expect(state).toEqual({ emailVerified: true, phoneVerified: false, accountCreated: false });
    expect(repo.verifyChallenge).toHaveBeenCalledWith(expect.objectContaining({
      registrationId: "00000000-0000-4000-8000-000000000001",
      challengeId: "00000000-0000-4000-8000-000000000002",
      channel: "EMAIL",
      candidateMac: expect.any(String),
    }));
  });

  it("rejects malformed verification input", async () => {
    const repo = repository();
    const service = new RegistrationService(
      repo,
      [provider("EMAIL"), provider("SMS")],
      "test-verification-secret-with-at-least-32-characters",
    );

    await expect(service.verify({
      registrationId: "not-a-uuid",
      challengeId: "not-a-uuid",
      code: "123",
      channel: "EMAIL",
    })).rejects.toBeInstanceOf(ApiError);
    expect(repo.verifyChallenge).not.toHaveBeenCalled();
  });
});
