import { describe, expect, it, vi } from "vitest";
import worker, { callGatewayRequired, type Env } from "./index";

const env: Env = {
  APP_ENV: "test",
  ALLOWED_ORIGINS: "http://localhost:5173",
};

describe("SALLAM Worker foundation", () => {
  it("serves a non-cached health response", async () => {
    const response = await worker.fetch(
      new Request("https://api.example.test/health"),
      env,
    );
    const body = await response.json() as {
      success: boolean;
      data: { service: string; status: string };
      requestId: string;
    };

    expect(response.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.data.service).toBe("sallam-api");
    expect(body.data.status).toBe("ok");
    expect(body.requestId.length).toBeGreaterThan(0);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("does not report readiness before a database adapter is connected", async () => {
    const response = await worker.fetch(
      new Request("https://api.example.test/ready"),
      { ...env, DATABASE_URL: "postgresql://placeholder.invalid/db" },
    );
    const body = await response.json() as {
      success: boolean;
      error: { code: string };
    };

    expect(response.status).toBe(503);
    expect(body.success).toBe(false);
    expect(body.error.code).toBe("DATABASE_UNAVAILABLE");
  });

  it("routes group bot membership requests to the chat handler", async () => {
    const response = await worker.fetch(
      new Request("https://api.example.test/api/v1/groups/00000000-0000-4000-8000-0000000000a1/bots", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ botId: "00000000-0000-4000-8000-0000000000b1" }),
      }),
      env,
    );
    const body = await response.json() as {
      success: boolean;
      error: { code: string };
    };

    // The test environment intentionally has no DB/token configuration.
    // Reaching handleChat returns SERVICE_NOT_CONFIGURED; an unrecognized
    // route would instead fall through to the generic NOT_IMPLEMENTED response.
    expect(response.status).toBe(503);
    expect(body.success).toBe(false);
    expect(body.error.code).toBe("SERVICE_NOT_CONFIGURED");
  });

  it("rejects unknown API routes without pretending they work", async () => {
    const response = await worker.fetch(
      new Request("https://api.example.test/api/v1/unknown"),
      env,
    );
    const body = await response.json() as {
      success: boolean;
      error: { code: string };
    };

    expect(response.status).toBe(501);
    expect(body.success).toBe(false);
    expect(body.error.code).toBe("NOT_IMPLEMENTED");
  });

  it("allows configured origins, Lovable preview subdomains, and localhost dev ports", async () => {
    const origins = [
      "http://localhost:5173",
      "http://localhost:4173",
      "https://sallam-go.lovable.app",
      "https://preview-branch.lovable.app",
      "https://feature--sallam-go.lovable.app",
    ];
    for (const origin of origins) {
      const response = await worker.fetch(
        new Request("https://api.example.test/health", { headers: { origin } }),
        env,
      );
      expect(response.headers.get("access-control-allow-origin")).toBe(origin);
    }
  });

  it("does not reflect deceptive or unrelated origins", async () => {
    const origins = [
      "https://evil.example",
      "https://lovable.app.evil.example",
      "https://notlovable.app",
      "https://evil-lovable.app",
      "http://localhost.evil.example:5173",
      "https://localhost:5173",
    ];
    for (const origin of origins) {
      const response = await worker.fetch(
        new Request("https://api.example.test/health", { headers: { origin } }),
        env,
      );
      expect(response.headers.get("access-control-allow-origin")).toBeNull();
    }
  });
});

describe("SALLAM required realtime gateway delivery", () => {
  const userId = "00000000-0000-4000-8000-0000000000a1";
  const payload = { event: "e2ee_envelope", envelopeId: "00000000-0000-4000-8000-0000000000e1" };

  function gateway(fetch: ReturnType<typeof vi.fn>) {
    return {
      idFromName: vi.fn((name: string) => ({ name })),
      get: vi.fn(() => ({ fetch })),
    } as unknown as DurableObjectNamespace;
  }

  it("accepts a successful gateway response even when the recipient has no open socket", async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json({ delivered: 0 }));
    await expect(callGatewayRequired({ ...env, SALLAM_REALTIME: gateway(fetch) }, userId, "/broadcast", payload)).resolves.toBeUndefined();
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("propagates non-success HTTP responses instead of reporting delivery success", async () => {
    const fetch = vi.fn().mockResolvedValue(new Response("unavailable", { status: 503 }));
    await expect(callGatewayRequired({ ...env, SALLAM_REALTIME: gateway(fetch) }, userId, "/broadcast", payload))
      .rejects.toThrow("HTTP 503");
  });

  it("propagates network failures from the gateway", async () => {
    const fetch = vi.fn().mockRejectedValue(new Error("network unavailable"));
    await expect(callGatewayRequired({ ...env, SALLAM_REALTIME: gateway(fetch) }, userId, "/broadcast", payload))
      .rejects.toThrow("network unavailable");
  });

  it("fails closed when the realtime gateway binding is missing", async () => {
    await expect(callGatewayRequired(env, userId, "/broadcast", payload))
      .rejects.toThrow("gateway is not configured");
  });
});
