import { describe, expect, it, vi } from "vitest";
import { AuthService } from "./auth-service";

describe("AuthService bot-principal isolation", () => {
  it("only searches human accounts during password login", async () => {
    const findFirst = vi.fn().mockResolvedValue(null);
    const service = new AuthService({ user: { findFirst } } as never, "x".repeat(48));
    await expect(service.login({
      identifier: "helper_bot",
      password: "not-a-real-password",
      device: { platform: "WEB", installationId: "test-install-0001" },
    })).rejects.toThrow();

    expect(findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ isBot: false }),
    }));
  });
});
