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

function classifyResponse(contentType, body) {
  const mime = contentType.toLowerCase();
  if (mime.includes("json")) {
    try {
      const payload = JSON.parse(body);
      if (payload && typeof payload === "object") {
        if (payload.success === true) return "json_success";
        if (payload.success === false || payload.error) return "json_error";
      }
    } catch {
      return "invalid_json";
    }
    return "json_other";
  }
  if (mime.includes("html") || /^\s*<!doctype html|^\s*<html/i.test(body)) return "html";
  return body.trim() ? "text" : "empty";
}

function safeFinalUrl(response) {
  if (!response.url) return null;
  try {
    const url = new URL(response.url);
    return `${url.origin}${url.pathname}`;
  } catch {
    return null;
  }
}

function safeCfRay(response) {
  const value = response.headers.get("cf-ray");
  return value && /^[a-zA-Z0-9-]{1,128}$/.test(value) ? value : null;
}

async function readApiLiveness(apiBase, fetcher) {
  try {
    const healthUrl = new URL("/health", apiBase);
    if (healthUrl.protocol !== "https:") return { status: "unknown", httpStatus: null };
    const response = await fetcher(healthUrl, {
      method: "GET",
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
    });
    const body = await response.text();
    let payload = null;
    try { payload = JSON.parse(body); } catch { /* Never expose upstream content. */ }
    const healthy = response.ok && payload?.success === true && payload?.data?.status === "ok";
    return { status: healthy ? "healthy" : "degraded", httpStatus: response.status };
  } catch {
    return { status: "unavailable", httpStatus: null };
  }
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

  const apiLiveness = await readApiLiveness(apiBase, fetcher);

  try {
    const response = await fetcher(healthUrl, {
      method: "GET",
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
    });
    const body = await response.text();
    let payload = null;
    try {
      payload = JSON.parse(body);
    } catch {
      // Keep upstream response bodies private; only a coarse classification is returned.
    }
    const data = payload && typeof payload === "object" ? payload.data : null;
    const healthy = response.ok && data?.status === "ok" && data?.database === "connected";

    return {
      service: "sallam-api",
      status: healthy ? "healthy" : "degraded",
      apiLiveness: apiLiveness.status,
      apiHealthHttpStatus: apiLiveness.httpStatus,
      database: data?.database === "connected" ? "connected" : "unknown",
      ...(healthy ? {} : {
        diagnosticCode: safeDiagnosticCode(payload),
        upstreamDiagnostics: {
          requestedHost: healthUrl.host,
          requestedPath: healthUrl.pathname,
          httpStatus: response.status,
          redirected: response.redirected,
          finalUrl: safeFinalUrl(response),
          contentType: (response.headers.get("content-type") || "").split(";")[0].trim().slice(0, 80) || null,
          responseKind: classifyResponse(response.headers.get("content-type") || "", body),
          cfRay: safeCfRay(response),
        },
      }),
      httpStatus: response.status,
      checkedAt: new Date().toISOString(),
    };
  } catch {
    return {
      service: "sallam-api",
      status: "unavailable",
      apiLiveness: apiLiveness.status,
      apiHealthHttpStatus: apiLiveness.httpStatus,
      database: "unknown",
      reason: "UPSTREAM_UNREACHABLE",
      checkedAt: new Date().toISOString(),
    };
  }
}
