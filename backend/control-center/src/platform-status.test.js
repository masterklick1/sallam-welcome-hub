import test from "node:test";
import assert from "node:assert/strict";
import { readSallamPlatformStatus } from "./platform-status.js";

test("reports healthy API and database without forwarding upstream payload", async () => {
  const status = await readSallamPlatformStatus("https://sallam-api.example.workers.dev", async (url) => {
    assert.equal(url.pathname, "/ready");
    return Response.json({
      success: true,
      data: { service: "sallam-api", status: "ok", database: "connected", timestamp: "2026-12-27T00:00:00.000Z" },
      secretDiagnostic: "must not escape",
    });
  });

  assert.equal(status.service, "sallam-api");
  assert.equal(status.status, "healthy");
  assert.equal(status.database, "connected");
  assert.equal("secretDiagnostic" in status, false);
  assert.equal("diagnosticCode" in status, false);
});

test("reports the allowlisted missing-database configuration code", async () => {
  const status = await readSallamPlatformStatus("https://sallam-api.example.workers.dev", async () =>
    Response.json({
      success: false,
      data: { status: "not_ready", database: "unknown" },
      error: { code: "DATABASE_URL_MISSING", message: "private details" },
    }, { status: 503 })
  );

  assert.equal(status.status, "degraded");
  assert.equal(status.diagnosticCode, "DATABASE_URL_MISSING");
  assert.equal("message" in status, false);
});

test("reports the allowlisted database connectivity code without exposing upstream details", async () => {
  const status = await readSallamPlatformStatus("https://sallam-api.example.workers.dev", async () =>
    Response.json({
      success: false,
      data: { status: "not_ready" },
      error: { code: "DATABASE_UNAVAILABLE", message: "postgres://secret-host/private-db" },
    }, { status: 503 })
  );

  assert.equal(status.status, "degraded");
  assert.equal(status.diagnosticCode, "DATABASE_UNAVAILABLE");
  assert.equal(JSON.stringify(status).includes("secret-host"), false);
  assert.equal(JSON.stringify(status).includes("private-db"), false);
});

test("maps unknown upstream error codes to a generic safe diagnostic", async () => {
  const status = await readSallamPlatformStatus("https://sallam-api.example.workers.dev", async () =>
    Response.json({
      success: false,
      data: { status: "not_ready" },
      error: { code: "INTERNAL_ERROR", message: "private stack trace" },
    }, { status: 500 })
  );

  assert.equal(status.diagnosticCode, "READINESS_CHECK_FAILED");
  assert.equal(JSON.stringify(status).includes("private stack trace"), false);
});

test("reports degraded when the upstream readiness endpoint is not ready", async () => {
  const status = await readSallamPlatformStatus("https://sallam-api.example.workers.dev", async () =>
    Response.json({ success: false, data: { status: "not_ready", database: "unavailable" } }, { status: 503 })
  );

  assert.equal(status.status, "degraded");
  assert.equal(status.database, "unknown");
  assert.equal(status.httpStatus, 503);
  assert.equal(status.diagnosticCode, "READINESS_CHECK_FAILED");
});

test("fails closed for insecure or missing upstream configuration", async () => {
  const insecure = await readSallamPlatformStatus("http://localhost:8787");
  const missing = await readSallamPlatformStatus("");
  assert.equal(insecure.reason, "UPSTREAM_NOT_CONFIGURED");
  assert.equal(missing.reason, "UPSTREAM_NOT_CONFIGURED");
});

test("returns a redacted unavailable result when the upstream cannot be reached", async () => {
  const status = await readSallamPlatformStatus("https://sallam-api.example.workers.dev", async () => {
    throw new Error("private upstream error text");
  });

  assert.equal(status.status, "unavailable");
  assert.equal(status.reason, "UPSTREAM_UNREACHABLE");
  assert.equal("message" in status, false);
});
