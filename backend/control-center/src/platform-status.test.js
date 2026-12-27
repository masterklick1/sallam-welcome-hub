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
  assert.equal("upstreamDiagnostics" in status, false);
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
  assert.equal(status.upstreamDiagnostics.responseKind, "json_error");
});

test("exposes safe metadata for an upstream 404 without exposing its body", async () => {
  const status = await readSallamPlatformStatus("https://sallam-api.example.workers.dev", async () =>
    new Response("<html><body>private route details</body></html>", {
      status: 404,
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cf-ray": "abc123-LHR",
      },
    })
  );

  assert.equal(status.status, "degraded");
  assert.equal(status.httpStatus, 404);
  assert.equal(status.upstreamDiagnostics.requestedHost, "sallam-api.example.workers.dev");
  assert.equal(status.upstreamDiagnostics.requestedPath, "/ready");
  assert.equal(status.upstreamDiagnostics.httpStatus, 404);
  assert.equal(status.upstreamDiagnostics.contentType, "text/html");
  assert.equal(status.upstreamDiagnostics.responseKind, "html");
  assert.equal(status.upstreamDiagnostics.cfRay, "abc123-LHR");
  assert.equal(JSON.stringify(status).includes("private route details"), false);
});

test("classifies a non-JSON 404 response without leaking its content", async () => {
  const status = await readSallamPlatformStatus("https://sallam-api.example.workers.dev", async () =>
    new Response("secret internal text", { status: 404, headers: { "content-type": "text/plain" } })
  );

  assert.equal(status.upstreamDiagnostics.responseKind, "text");
  assert.equal(JSON.stringify(status).includes("secret internal text"), false);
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


test("reports API liveness separately from database readiness", async () => {
  const requestedPaths = [];
  const status = await readSallamPlatformStatus("https://sallam-api.example.workers.dev", async (url) => {
    requestedPaths.push(url.pathname);
    if (url.pathname === "/health") {
      return Response.json({ success: true, data: { service: "sallam-api", status: "ok" } });
    }
    return Response.json({
      success: true,
      data: { service: "sallam-api", status: "ok", database: "connected" },
    });
  });

  assert.deepEqual(requestedPaths.sort(), ["/health", "/ready"]);
  assert.equal(status.status, "healthy");
  assert.equal(status.apiLiveness, "healthy");
  assert.equal(status.apiHealthHttpStatus, 200);
  assert.equal(status.database, "connected");
});
