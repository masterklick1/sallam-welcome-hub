export type ApiErrorCode =
  | "BAD_REQUEST"
  | "CONFLICT"
  | "VALIDATION_FAILED"
  | "UNSUPPORTED_MEDIA_TYPE"
  | "PAYLOAD_TOO_LARGE"
  | "NOT_FOUND"
  | "METHOD_NOT_ALLOWED"
  | "RATE_LIMITED"
  | "INVALID_CREDENTIALS"
  | "INVALID_REFRESH_TOKEN"
  | "UNAUTHORIZED"
  | "SERVICE_NOT_CONFIGURED"
  | "EMAIL_DELIVERY_FAILED"
  | "PAIRING_EXPIRED"
  | "FORBIDDEN"
  | "WRONG_PASSWORD"
  | "PRIVACY_RESTRICTED"
  | "TRANSLATION_UNAVAILABLE"
  | "E2EE_REQUIRED"
  | "E2EE_DEVICE_NOT_READY"
  | "E2EE_DEVICE_SET_CHANGED"
  | "REALTIME_DELIVERY_FAILED"
  | "PERSISTENCE_FAILED"
  | "INTERNAL_ERROR";

export class ApiError extends Error {
  readonly status: number;
  readonly code: ApiErrorCode;
  readonly details?: Record<string, unknown>;
  readonly retryAfterSeconds?: number;

  constructor(
    status: number,
    code: ApiErrorCode,
    message: string,
    options: { details?: Record<string, unknown>; retryAfterSeconds?: number } = {},
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    if (options.details !== undefined) this.details = options.details;
    if (options.retryAfterSeconds !== undefined) this.retryAfterSeconds = options.retryAfterSeconds;
  }
}

export function errorResponse(error: unknown, requestId: string, cors?: HeadersInit): Response {
  const headers = new Headers(cors);
  headers.set("content-type", "application/json; charset=utf-8");
  headers.set("cache-control", "no-store");

  if (error instanceof ApiError) {
    if (error.retryAfterSeconds !== undefined) {
      headers.set("retry-after", String(error.retryAfterSeconds));
    }
    return new Response(JSON.stringify({
      success: false,
      data: null,
      error: {
        code: error.code,
        message: error.message,
        ...(error.details ? { details: error.details } : {}),
      },
      requestId,
    }), { status: error.status, headers });
  }

  return new Response(JSON.stringify({
    success: false,
    data: null,
    error: { code: "INTERNAL_ERROR", message: "An unexpected server error occurred." },
    requestId,
  }), { status: 500, headers });
}

export async function readJsonBody(request: Request, maxBytes = 16_384): Promise<unknown> {
  const contentType = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  if (contentType !== "application/json") {
    throw new ApiError(415, "UNSUPPORTED_MEDIA_TYPE", "Content-Type must be application/json.");
  }

  const declaredLength = request.headers.get("content-length");
  if (declaredLength !== null) {
    const length = Number(declaredLength);
    if (!Number.isSafeInteger(length) || length < 0 || length > maxBytes) {
      throw new ApiError(413, "PAYLOAD_TOO_LARGE", "Request body exceeds the allowed size.");
    }
  }

  const raw = await request.text();
  if (new TextEncoder().encode(raw).byteLength > maxBytes) {
    throw new ApiError(413, "PAYLOAD_TOO_LARGE", "Request body exceeds the allowed size.");
  }

  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw new ApiError(400, "BAD_REQUEST", "Request body contains invalid JSON.");
  }
}
