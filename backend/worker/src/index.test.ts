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
    expect(body.error.code).toBe("DATABASE_ADAPTER_NOT_CONNECTED");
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

  it("adds CORS only for configured origins", async () => {
    const allowed = await worker.fetch(
      new Request("https://api.example.test/health", {
        headers: { origin: "http://localhost:5173" },
      }),
      env,
    );
    const denied = await worker.fetch(
      new Request("https://api.example.test/health", {
        headers: { origin: "https://evil.example" },
      }),
      env,
    );

    expect(allowed.headers.get("access-control-allow-origin")).toBe("http://localhost:5173");
    expect(denied.headers.get("access-control-allow-origin")).toBeNull();
  });
});
