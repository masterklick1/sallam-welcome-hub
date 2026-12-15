import { describe, expect, it } from "vitest";
import worker, { type Env } from "./index";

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
