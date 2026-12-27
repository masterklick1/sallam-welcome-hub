import { getVerifiedAccessIdentity, isAllowedOwner } from "./access.js";

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}

export default {
  async fetch(request, env, context) {
    const url = new URL(request.url);

    if (url.pathname.startsWith("/api/")) {
      const identity = await getVerifiedAccessIdentity(context);
      if (!isAllowedOwner(identity, env.OWNER_EMAIL)) {
        return json({ success: false, error: { code: "OWNER_ACCESS_REQUIRED", message: "Доступ разрешён только владельцу SALLAM." } }, 403);
      }

      if (url.pathname === "/api/me" && request.method === "GET") {
        return json({ success: true, data: { email: identity.email, name: identity.name, role: "owner" } });
      }

      if (url.pathname === "/api/health" && request.method === "GET") {
        return json({ success: true, data: { service: "sallam-control-center", status: "ok", environment: env.APP_ENV || "unknown" } });
      }

      return json({ success: false, error: { code: "NOT_FOUND", message: "Маршрут не найден." } }, 404);
    }

    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response("Method not allowed", { status: 405, headers: { allow: "GET, HEAD" } });
    }

    return env.ASSETS.fetch(request);
  },
};
