import { getVerifiedAccessIdentity, isAllowedOwner } from "./access.js";
import { readSallamPlatformStatus } from "./platform-status.js";
import { signMetricsRequest } from "./metrics-auth.js";

const SECURITY_HEADERS = {
  "content-security-policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; object-src 'none'",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "no-referrer",
  "permissions-policy": "camera=(), microphone=(), geolocation=()",
  "cache-control": "no-store",
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      ...SECURITY_HEADERS,
      "content-type": "application/json; charset=utf-8",
    },
  });
}

function withSecurityHeaders(response) {
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) headers.set(name, value);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname.startsWith("/api/")) {
      const identity = await getVerifiedAccessIdentity(request, env);
      if (!isAllowedOwner(identity, env.OWNER_EMAIL)) {
        return json({ success: false, error: { code: "OWNER_ACCESS_REQUIRED", message: "Доступ разрешён только владельцу SALLAM." } }, 403);
      }

      if (url.pathname === "/api/me" && request.method === "GET") {
        return json({ success: true, data: { email: identity.email, name: identity.name, role: "owner" } });
      }

      if (url.pathname === "/api/health" && request.method === "GET") {
        return json({ success: true, data: { service: "sallam-control-center", status: "ok", environment: env.APP_ENV || "unknown" } });
      }

      if (url.pathname === "/api/metrics" && request.method === "GET") {
        if (!env.SALLAM_API || !env.CONTROL_CENTER_METRICS_SECRET) {
          return json({ success: false, error: { code: "METRICS_NOT_CONFIGURED" } }, 503);
        }
        const timestamp = String(Math.floor(Date.now() / 1000));
        const signature = await signMetricsRequest(env.CONTROL_CENTER_METRICS_SECRET, timestamp);
        const upstream = await env.SALLAM_API.fetch(new Request("https://sallam-api/internal/control-center/metrics", {
          method: "GET",
          headers: { "x-sallam-metrics-timestamp": timestamp, "x-sallam-metrics-signature": signature, accept: "application/json" },
        }));
        if (!upstream.ok) {
          return json({ success: false, error: { code: upstream.status === 403 ? "METRICS_AUTH_FAILED" : "METRICS_UNAVAILABLE" } }, upstream.status === 403 ? 503 : 502);
        }
        const payload = await upstream.json().catch(() => null);
        if (!payload || payload.success !== true || !payload.data || typeof payload.data !== "object") {
          return json({ success: false, error: { code: "METRICS_RESPONSE_INVALID" } }, 502);
        }
        return json({ success: true, data: payload.data });
      }
      if (url.pathname === "/api/platform-status" && request.method === "GET") {
        // Use an internal Worker service binding instead of routing through workers.dev.
        // Keep the public URL fetch as a fallback for local environments without the binding.
        const apiFetcher = env.SALLAM_API
          ? (url, init) => env.SALLAM_API.fetch(new Request(url, init))
          : fetch;
        const status = await readSallamPlatformStatus(env.SALLAM_API_BASE, apiFetcher);
        return json({ success: true, data: status });
      }

      return json({ success: false, error: { code: "NOT_FOUND", message: "Маршрут не найден." } }, 404);
    }

    if (request.method !== "GET" && request.method !== "HEAD") {
      return withSecurityHeaders(new Response("Method not allowed", { status: 405, headers: { allow: "GET, HEAD" } }));
    }

    return withSecurityHeaders(await env.ASSETS.fetch(request));
  },
};
