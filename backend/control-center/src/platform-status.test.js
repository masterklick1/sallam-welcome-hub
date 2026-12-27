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
});

test("reports degraded when the upstream readiness endpoint is not ready", async () => {
  const status = await readSallamPlatformStatus("https://sallam-api.example.workers.dev", async () =>
    Response.json({ success: false, data: { status: "not_ready", database: "unavailable" } }, { status: 503 })
  );

  assert.equal(status.status, "degraded");
  assert.equal(status.database, "unknown");
  assert.equal(status.httpStatus, 503);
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
