import { describe, expect, it, vi } from "vitest";
import { ApiError } from "./api-error";
import {
  requireDeliveryProvider,
  UnconfiguredVerificationProvider,
  type VerificationDelivery,
  type VerificationDeliveryProvider,
} from "./verification-delivery";

describe("SALLAM verification delivery providers", () => {
  it("fails closed when email delivery is not configured", async () => {
    const provider = new UnconfiguredVerificationProvider("EMAIL");
    const message: VerificationDelivery = {
      channel: "EMAIL",
      purpose: "REGISTRATION",
      destination: "user@example.com",
      code: "012345",
      expiresAt: new Date("2026-12-14T10:00:00.000Z"),
    };
    await expect(provider.send(message)).rejects.toMatchObject({
      status: 503,
      code: "SERVICE_NOT_CONFIGURED",
    });
  });

  it("does not select an unconfigured provider as an available integration", () => {
    expect(() => requireDeliveryProvider("SMS", [
      new UnconfiguredVerificationProvider("SMS"),
    ])).toThrow(ApiError);
  });

  it("selects a configured provider by channel", async () => {
    const send = vi.fn(async (_message: VerificationDelivery) => undefined);
    const provider: VerificationDeliveryProvider = { channel: "EMAIL", send };
    expect(requireDeliveryProvider("EMAIL", [provider])).toBe(provider);
    await provider.send({
      channel: "EMAIL",
      purpose: "REGISTRATION",
      destination: "user@example.com",
      code: "123456",
      expiresAt: new Date(),
    });
    expect(send).toHaveBeenCalledOnce();
  });

  it("returns a clear error if the requested channel has no provider", () => {
    expect(() => requireDeliveryProvider("EMAIL", [])).toThrow(
      expect.objectContaining({ code: "SERVICE_NOT_CONFIGURED" }),
    );
  });
});
