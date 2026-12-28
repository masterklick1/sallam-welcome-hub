import { ApiError } from "./api-error";

export type BotApiRateLimitBinding = {
  limit(input: { key: string }): Promise<{ success: boolean }>;
};

/**
 * Applies a Cloudflare Worker Rate Limiting binding to an authenticated bot.
 * Cloudflare's binding is intentionally used as a best-effort abuse guard;
 * its counters are approximate and local to each Cloudflare location.
 */
export async function enforceBotApiRateLimit(
  binding: BotApiRateLimitBinding | undefined,
  key: string,
  scope: "requests" | "writes" | "media" | "polling",
): Promise<void> {
  if (!binding) {
    throw new ApiError(503, "SERVICE_NOT_CONFIGURED", "Bot API rate limiting is not configured.");
  }

  let decision: { success: boolean };
  try {
    decision = await binding.limit({ key });
  } catch {
    throw new ApiError(503, "SERVICE_NOT_CONFIGURED", "Bot API rate limiting is temporarily unavailable.");
  }

  if (!decision.success) {
    const messages = {
      requests: "Bot API request limit exceeded. Try again shortly.",
      writes: "Bot API write limit exceeded. Try again shortly.",
      media: "Bot API media upload limit exceeded. Try again shortly.",
      polling: "Bot API polling limit exceeded. Try again shortly.",
    };
    throw new ApiError(429, "RATE_LIMITED", messages[scope], { retryAfterSeconds: 60 });
  }
}
