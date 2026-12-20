import { ApiError } from "./api-error";
import type { VerificationDelivery, VerificationDeliveryProvider } from "./verification-delivery";

/** Sends verification messages through Resend. The API key is only read from Worker secrets. */
export class ResendEmailVerificationProvider implements VerificationDeliveryProvider {
  readonly channel = "EMAIL" as const;
  private readonly fetcher: typeof fetch;

  constructor(
    private readonly apiKey: string,
    private readonly from = "SALLAM <auth@sallam.masterklick.co>",
    fetcher: typeof fetch = fetch,
  ) {
    if (!apiKey || apiKey.trim().length < 10) {
      throw new ApiError(503, "SERVICE_NOT_CONFIGURED", "Email verification delivery is not configured.");
    }
    // Cloudflare Workers' global fetch requires the globalThis receiver.
    this.fetcher = typeof fetcher === "function" ? fetcher.bind(globalThis) : fetch;
  }

  async send(message: VerificationDelivery): Promise<void> {
    if (message.channel !== "EMAIL") {
      throw new ApiError(400, "BAD_REQUEST", "Unsupported verification channel.");
    }

    const expiresInMinutes = Math.max(1, Math.ceil((message.expiresAt.getTime() - Date.now()) / 60_000));
    const subject = message.purpose === "REGISTRATION"
      ? "Подтверждение регистрации в SALLAM"
      : "Код подтверждения SALLAM";
    const safeCode = escapeHtml(message.code);
    const text = `Ваш код подтверждения SALLAM: ${message.code}\\nСрок действия: ${expiresInMinutes} мин.\\nЕсли вы не запрашивали этот код, проигнорируйте письмо.`;
    const html = `<!doctype html><html lang="ru"><body style="font-family:Arial,sans-serif;color:#171717"><h2>SALLAM</h2><p>Ваш код подтверждения:</p><p style="font-size:32px;font-weight:700;letter-spacing:8px">${safeCode}</p><p>Код действует ещё примерно ${expiresInMinutes} мин.</p><p>Если вы не запрашивали этот код, просто проигнорируйте письмо.</p></body></html>`;

    try {
      const response = await this.fetcher("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          authorization: `Bearer ${this.apiKey}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ from: this.from, to: [message.destination], subject, text, html }),
      });
      if (!response.ok) {
        const errorText = (await response.text()).slice(0, 2000);
        console.error("Resend API rejected email:", JSON.stringify({
          status: response.status,
          statusText: response.statusText,
          response: errorText,
        }));
        throw new Error(`Resend error (${response.status}): ${errorText}`);
      }
    } catch (error) {
      console.error("Resend email request failed:", error instanceof Error
        ? { name: error.name, message: error.message }
        : String(error));
      throw new ApiError(503, "EMAIL_DELIVERY_FAILED", "We could not send the verification email. Please try again later.");
    }
  }

  /** Sends an account notice (no code). Failures are returned, never thrown: a notice must not break sign-in. */
  async sendNotice(message: { to: string; subject: string; text: string; html: string }): Promise<boolean> {
    try {
      const response = await this.fetcher("https://api.resend.com/emails", {
        method: "POST",
        headers: { authorization: `Bearer ${this.apiKey}`, "content-type": "application/json" },
        body: JSON.stringify({ from: this.from, to: [message.to], subject: message.subject, text: message.text, html: message.html }),
      });
      if (!response.ok) console.error("Resend API rejected notice:", JSON.stringify({ status: response.status }));
      return response.ok;
    } catch (error) {
      console.error("Resend notice request failed:", error instanceof Error ? error.message : String(error));
      return false;
    }
  }
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character] ?? character);
}
