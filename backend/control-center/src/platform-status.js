const HEALTH_TIMEOUT_MS = 5000;
const SAFE_DIAGNOSTIC_CODES = new Set([
  "DATABASE_URL_MISSING",
  "DATABASE_UNAVAILABLE",
]);

function safeDiagnosticCode(payload) {
  const code = payload && typeof payload === "object" ? payload.error?.code : null;
  return typeof code === "string" && SAFE_DIAGNOSTIC_CODES.has(code)
    ? code
    : "READINESS_CHECK_FAILED";
}

export async function readSallamPlatformStatus(apiBase, fetcher = fetch) {
  let healthUrl;
  try {
    healthUrl = new URL("/ready", apiBase);
    if (healthUrl.protocol !== "https:") throw new Error("HTTPS is required");
  } catch {
    return {
      service: "sallam-api",
      status: "unavailable",
      database: "unknown",
      reason: "UPSTREAM_NOT_CONFIGURED",
      checkedAt: new Date().toISOString(),
    };
  }

  try {
    const response = await fetcher(healthUrl, {
      method: "GET",
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
    });
    const payload = await response.json().catch(() => null);
    const data = payload && typeof payload === "object" ? payload.data : null;
    const healthy = response.ok && data?.status === "ok" && data?.database === "connected";

    return {
      service: "sallam-api",
      status: healthy ? "healthy" : "degraded",
      database: data?.database === "connected" ? "connected" : "unknown",
      ...(healthy ? {} : { diagnosticCode: safeDiagnosticCode(payload) }),
      httpStatus: response.status,
      checkedAt: new Date().toISOString(),
    };
  } catch {
    return {
      service: "sallam-api",
      status: "unavailable",
      database: "unknown",
      reason: "UPSTREAM_UNREACHABLE",
      checkedAt: new Date().toISOString(),
    };
  }
}
