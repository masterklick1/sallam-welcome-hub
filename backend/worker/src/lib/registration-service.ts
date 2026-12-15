import { ApiError } from "./api-error";
import { createVerificationCodeMac, generateVerificationCode, hashPassword } from "./auth-crypto";
import { validateRegistrationInput, type RegistrationInput } from "./validation";
import { requireDeliveryProvider, type VerificationChannel, type VerificationDeliveryProvider } from "./verification-delivery";

const REGISTRATION_TTL_MS = 30 * 60 * 1000;
const CHALLENGE_TTL_MS = 10 * 60 * 1000;
export type RegistrationChallengeRecord = { id: string; registrationId: string; target: string; channel: VerificationChannel; purpose: "REGISTRATION"; codeMac: string; expiresAt: Date };
export type PendingRegistrationRecord = { id: string; expiresAt: Date; emailChallengeId: string; phoneChallengeId?: string | null };
export type ChallengeVerificationResult = "VERIFIED" | "INVALID" | "EXPIRED" | "ALREADY_USED" | "ATTEMPTS_EXHAUSTED" | "NOT_FOUND";
export interface RegistrationRepository {
  createPendingRegistration(input: { registrationId: string; registration: RegistrationInput; passwordHash: string; registrationExpiresAt: Date; challenges: RegistrationChallengeRecord[] }): Promise<PendingRegistrationRecord>;
  verifyChallenge(input: { registrationId: string; challengeId: string; channel: VerificationChannel; candidateMac: string; now: Date }): Promise<{ result: ChallengeVerificationResult; emailVerified?: boolean; phoneVerified?: boolean; accountCreated?: boolean; userId?: string; sallamGoNumber?: string }>;
  invalidateRegistration(registrationId: string, invalidatedAt: Date): Promise<void>;
}
export type RegistrationStartResult = { registrationId: string; emailChallengeId: string; expiresAt: string };

export class RegistrationService {
  constructor(private readonly repository: RegistrationRepository, private readonly providers: readonly VerificationDeliveryProvider[], private readonly verificationSecret: string, private readonly now: () => Date = () => new Date()) {
    if (verificationSecret.length < 32) throw new Error("SALLAM_VERIFICATION_SECRET must contain at least 32 characters.");
  }
  async start(input: unknown): Promise<RegistrationStartResult> {
    const validated = validateRegistrationInput(input);
    if (!validated.success) throw new ApiError(422, "VALIDATION_FAILED", "Registration details are invalid.", { details: { issues: validated.issues } });
    const emailProvider = requireDeliveryProvider("EMAIL", this.providers);
    const registration = validated.value;
    const now = this.now();
    const expiresAt = new Date(now.getTime() + REGISTRATION_TTL_MS);
    const challengeExpiresAt = new Date(now.getTime() + CHALLENGE_TTL_MS);
    const registrationId = crypto.randomUUID();
    const emailChallengeId = crypto.randomUUID();
    const emailCode = generateVerificationCode();
    const [emailMac, passwordHash] = await Promise.all([
      createVerificationCodeMac(this.verificationSecret, emailChallengeId, emailCode),
      hashPassword(registration.password),
    ]);
    const pending = await this.repository.createPendingRegistration({
      registrationId, registration, passwordHash, registrationExpiresAt: expiresAt,
      challenges: [{ id: emailChallengeId, registrationId, target: registration.email, channel: "EMAIL", purpose: "REGISTRATION", codeMac: emailMac, expiresAt: challengeExpiresAt }],
    });
    if (pending.id !== registrationId || pending.emailChallengeId !== emailChallengeId) {
      await this.repository.invalidateRegistration(registrationId, this.now());
      throw new ApiError(500, "INTERNAL_ERROR", "Registration persistence returned inconsistent identifiers.");
    }
    try {
      await emailProvider.send({ channel: "EMAIL", purpose: "REGISTRATION", destination: registration.email, code: emailCode, expiresAt: challengeExpiresAt });
    } catch (error) {
      console.error("Registration email delivery error:", error instanceof Error
        ? { name: error.name, message: error.message }
        : String(error));
      await this.repository.invalidateRegistration(pending.id, this.now());
      throw new ApiError(503, "SERVICE_NOT_CONFIGURED", "Email verification delivery failed. The registration attempt was invalidated; please try again later.");
    }
    return { registrationId: pending.id, emailChallengeId: pending.emailChallengeId, expiresAt: pending.expiresAt.toISOString() };
  }
  async verify(input: { registrationId: string; challengeId: string; code: string; channel: VerificationChannel }): Promise<{ emailVerified: boolean; phoneVerified: boolean; accountCreated: boolean; userId?: string; sallamGoNumber?: string }> {
    if (!isUuid(input.registrationId) || !isUuid(input.challengeId) || !/^[0-9]{6}$/.test(input.code) || input.channel !== "EMAIL") {
      throw new ApiError(422, "VALIDATION_FAILED", "Email verification details are invalid.");
    }
    const candidateMac = await createVerificationCodeMac(this.verificationSecret, input.challengeId, input.code);
    const result = await this.repository.verifyChallenge({ registrationId: input.registrationId, challengeId: input.challengeId, candidateMac, channel: "EMAIL", now: this.now() });
    if (result.result !== "VERIFIED") {
      const messages: Record<Exclude<ChallengeVerificationResult, "VERIFIED">, string> = {
        INVALID: "Verification code is incorrect.", EXPIRED: "Verification code has expired.", ALREADY_USED: "Verification code has already been used.",
        ATTEMPTS_EXHAUSTED: "Too many incorrect attempts. Request a new code.", NOT_FOUND: "Verification challenge was not found.",
      };
      throw new ApiError(result.result === "ATTEMPTS_EXHAUSTED" ? 429 : 400, result.result === "ATTEMPTS_EXHAUSTED" ? "RATE_LIMITED" : "BAD_REQUEST", messages[result.result]);
    }
    return { emailVerified: result.emailVerified === true, phoneVerified: result.phoneVerified === true, accountCreated: result.accountCreated === true, ...(result.userId ? { userId: result.userId } : {}), ...(result.sallamGoNumber ? { sallamGoNumber: result.sallamGoNumber } : {}) };
  }
}
function isUuid(value: string): boolean { return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value); }
