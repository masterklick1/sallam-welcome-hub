import { describe, expect, it, vi } from "vitest";
import { ApiError } from "./api-error";
import { enforceBotApiRateLimit } from "./bot-api-rate-limit";

describe("Bot API rate limiting", () => {
  it("allows a request when the Cloudflare binding accepts the key", async () => {
    const limit = vi.fn().mockResolvedValue({ success: true });
    await expect(enforceBotApiRateLimit({ limit }, "bot:123", "requests")).resolves.toBeUndefined();
    expect(limit).toHaveBeenCalledWith({ key: "bot:123" });
  });

  it("returns 429 with Retry-After when the request budget is exhausted", async () => {
    const limit = vi.fn().mockResolvedValue({ success: false });
    await expect(enforceBotApiRateLimit({ limit }, "bot:123", "writes")).rejects.toMatchObject({
      status: 429,
      code: "RATE_LIMITED",
      retryAfterSeconds: 60,
    });
  });

  it("returns 429 when the per-bot polling budget is exhausted", async () => {
    const limit = vi.fn().mockResolvedValue({ success: false });
    await expect(enforceBotApiRateLimit({ limit }, "bot:123", "polling")).rejects.toMatchObject({
      status: 429,
      code: "RATE_LIMITED",
      retryAfterSeconds: 60,
    });
  });

  it("fails closed when the required binding is missing", async () => {
    await expect(enforceBotApiRateLimit(undefined, "bot:123", "requests")).rejects.toMatchObject({
      status: 503,
      code: "SERVICE_NOT_CONFIGURED",
    });
  });

  it("fails closed when the Cloudflare binding cannot be reached", async () => {
    const limit = vi.fn().mockRejectedValue(new Error("binding unavailable"));
    await expect(enforceBotApiRateLimit({ limit }, "bot:123", "media")).rejects.toMatchObject({
      status: 503,
      code: "SERVICE_NOT_CONFIGURED",
    });
  });

  it("keeps the error type explicit for API middleware", async () => {
    const limit = vi.fn().mockResolvedValue({ success: false });
    await expect(enforceBotApiRateLimit({ limit }, "bot:123", "media")).rejects.toBeInstanceOf(ApiError);
  });
});
