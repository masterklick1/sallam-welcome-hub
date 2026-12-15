import { describe, expect, it, vi } from "vitest";
import { ResendEmailVerificationProvider } from "./resend-email-provider";

const message = {
  channel: "EMAIL" as const,
  purpose: "REGISTRATION" as const,
  destination: "person@example.com",
  code: "123456",
  expiresAt: new Date(Date.now() + 10 * 60_000),
};

describe("ResendEmailVerificationProvider", () => {
  it("sends a registration code using the configured SALLAM sender", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response("{}", { status: 200 }));
    const provider = new ResendEmailVerificationProvider("re_test_secret_123", undefined, fetcher);

    await provider.send(message);

    expect(fetcher).toHaveBeenCalledOnce();
    const call = fetcher.mock.calls.at(0);
    if (!call) throw new Error("Expected Resend fetch call.");
    const [url, init] = call;
    expect(url).toBe("https://api.resend.com/emails");
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer re_test_secret_123");
    const body = JSON.parse(String(init?.body));
    expect(body.from).toBe("SALLAM <auth@sallam.masterklick.co>");
    expect(body.to).toEqual(["person@example.com"]);
    expect(body.text).toContain("123456");
    expect(body.html).toContain("123456");
  });

  it("binds the injected fetch function to globalThis before invoking it", async () => {
    const fetcher = vi.fn<typeof fetch>(function (this: unknown) {
      expect(this).toBe(globalThis);
      return Promise.resolve(new Response("{}", { status: 200 }));
    });
    const provider = new ResendEmailVerificationProvider("re_test_secret_123", undefined, fetcher);

    await provider.send(message);

    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("does not expose provider response details when Resend rejects a request", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response("private provider detail", { status: 401 }));
    const provider = new ResendEmailVerificationProvider("re_test_secret_123", undefined, fetcher);

    await expect(provider.send(message)).rejects.toMatchObject({
      status: 503,
      code: "EMAIL_DELIVERY_FAILED",
    });
  });

  it("rejects an empty API key", () => {
    expect(() => new ResendEmailVerificationProvider("")).toThrow();
  });
});
