import { createDatabase } from "./lib/database";

export interface Env {
  APP_ENV: string;
  ALLOWED_ORIGINS: string;
  DATABASE_URL?: string;
}

type HealthPayload = {
  service: "sallam-api";
  status: "ok" | "not_ready";
  environment: string;
  timestamp: string;
};

function json(data: unknown, status = 200, headers?: HeadersInit): Response {
  const responseHeaders = new Headers(headers);
  responseHeaders.set("content-type", "application/json; charset=utf-8");
  responseHeaders.set("cache-control", "no-store");
  return new Response(JSON.stringify(data), { status, headers: responseHeaders });
}

function corsHeaders(request: Request, env: Env): Headers {
  const origin = request.headers.get("origin");
  const allowed = new Set(
    (env.ALLOWED_ORIGINS ?? "")
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean),
  );
  const headers = new Headers({
    "access-control-allow-methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
    "access-control-allow-headers": "authorization, content-type, idempotency-key, x-request-id",
    "access-control-max-age": "86400",
    vary: "Origin",
  });
  if (origin && allowed.has(origin)) headers.set("access-control-allow-origin", origin);
  return headers;
}

function requestId(request: Request): string {
  const supplied = request.headers.get("x-request-id");
  return supplied && /^[a-zA-Z0-9._-]{8,100}$/.test(supplied)
    ? supplied
    : crypto.randomUUID();
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const cors = corsHeaders(request, env);
    const id = requestId(request);
    cors.set("x-request-id", id);

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: cors });
    }

    if (url.pathname === "/health" && request.method === "GET") {
      const body: HealthPayload = {
        service: "sallam-api",
        status: "ok",
        environment: env.APP_ENV || "unknown",
        timestamp: new Date().toISOString(),
      };
      return json({ success: true, data: body, error: null, requestId: id }, 200, cors);
    }

    if (url.pathname === "/ready" && request.method === "GET") {
      if (!env.DATABASE_URL) {
        return json(
          {
            success: false,
            data: { service: "sallam-api", status: "not_ready", environment: env.APP_ENV || "unknown" },
            error: { code: "DATABASE_URL_MISSING", message: "Database connection is not configured." },
            requestId: id,
          },
          503,
          cors,
        );
      }

      const prisma = createDatabase(env);
      try {
        await prisma.$queryRaw`SELECT 1`;
        return json(
          {
            success: true,
            data: {
              service: "sallam-api",
              status: "ok",
              environment: env.APP_ENV || "unknown",
              database: "connected",
              timestamp: new Date().toISOString(),
            },
            error: null,
            requestId: id,
          },
          200,
          cors,
        );
      } catch {
        return json(
          {
            success: false,
            data: { service: "sallam-api", status: "not_ready", environment: env.APP_ENV || "unknown" },
            error: { code: "DATABASE_UNAVAILABLE", message: "Database connectivity check failed." },
            requestId: id,
          },
          503,
          cors,
        );
      } finally {
        await prisma.$disconnect();
      }
    }

    if (url.pathname.startsWith("/api/v1/")) {
      return json(
        {
          success: false,
          data: null,
          error: { code: "NOT_IMPLEMENTED", message: "This API endpoint is not implemented yet." },
          requestId: id,
        },
        501,
        cors,
      );
    }

    return json(
      {
        success: false,
        data: null,
        error: { code: "NOT_FOUND", message: "Route not found." },
        requestId: id,
      },
      404,
      cors,
    );
  },
};
