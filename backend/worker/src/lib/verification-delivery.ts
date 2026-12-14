import { ApiError } from "./api-error";

export type VerificationChannel = "EMAIL" | "SMS";
export type VerificationPurpose = "REGISTRATION" | "PASSWORD_RESET" | "CHANGE_EMAIL" | "CHANGE_PHONE";

export type VerificationDelivery = {
  channel: VerificationChannel;
  purpose: VerificationPurpose;
  destination: string;
  code: string;
  expiresAt: Date;
};

export interface VerificationDeliveryProvider {
  readonly channel: VerificationChannel;
  send(message: VerificationDelivery): Promise<void>;
}

/**
 * Fail-closed provider used until a real email/SMS integration is configured.
 * It deliberately never logs or returns verification codes.
 */
export class UnconfiguredVerificationProvider implements VerificationDeliveryProvider {
  constructor(readonly channel: VerificationChannel) {}

  async send(_message: VerificationDelivery): Promise<never> {
    throw new ApiError(
      503,
      "SERVICE_NOT_CONFIGURED",
      this.channel === "EMAIL"
        ? "Email verification delivery is not configured."
        : "SMS verification delivery is not configured.",
    );
  }
}

export function requireDeliveryProvider(
  channel: VerificationChannel,
  providers: readonly VerificationDeliveryProvider[],
): VerificationDeliveryProvider {
  const provider = providers.find((candidate) => candidate.channel === channel);
  if (!provider || provider instanceof UnconfiguredVerificationProvider) {
    throw new ApiError(
      503,
      "SERVICE_NOT_CONFIGURED",
      channel === "EMAIL"
        ? "Email verification delivery is not configured."
        : "SMS verification delivery is not configured.",
    );
  }
  return provider;
}
