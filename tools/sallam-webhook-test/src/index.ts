interface Env {
  SALLAM_WEBHOOK_SECRET: string;
}

const MAX_BODY_BYTES = 1024 * 1024;

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function expectedSignature(rawBody: Uint8Array, secret: string): Promise<string> {
  // This mirrors the SALLAM contract: SHA-256(secret) as lowercase hex,
  // then HMAC-SHA256(raw UTF-8 request bytes) using that hex string as the key.
  const secretDigest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret));
  const keyHex = toHex(new Uint8Array(secretDigest));
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(keyHex),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, rawBody);
  return "sha256=" + toHex(new Uint8Array(signature));
}

function constantTimeEqual(left: string, right: string): boolean {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) {
    difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return difference === 0;
}

async function readBodyLimited(request: Request): Promise<Uint8Array | null> {
  const declaredLength = request.headers.get("content-length");
  if (declaredLength && Number(declaredLength) > MAX_BODY_BYTES) return null;
  if (!request.body) return new Uint8Array();

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_BODY_BYTES) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/health") {
      return json({ ok: true, service: "sallam-webhook-test-receiver" });
    }

    if (url.pathname !== "/" || request.method !== "POST") {
      return json({ ok: false, error: "Not found" }, url.pathname === "/" ? 405 : 404);
    }

    const secret = env.SALLAM_WEBHOOK_SECRET;
    if (typeof secret !== "string" || secret.length < 16 || secret.length > 256) {
      console.error(JSON.stringify({ event: "webhook_receiver_not_configured" }));
      return json({ ok: false, error: "Receiver is not configured" }, 503);
    }

    const rawBody = await readBodyLimited(request);
    if (rawBody === null) return json({ ok: false, error: "Payload too large" }, 413);

    const receivedSignature = request.headers.get("x-sallam-signature") ?? "";
    const botId = request.headers.get("x-sallam-bot-id") ?? "";
    const updateId = request.headers.get("x-sallam-update-id") ?? "";

    if (!/^sha256=[a-f0-9]{64}$/.test(receivedSignature)) {
      return json({ ok: false, error: "Missing or invalid signature" }, 401);
    }

    const calculatedSignature = await expectedSignature(rawBody, secret);
    if (!constantTimeEqual(receivedSignature, calculatedSignature)) {
      return json({ ok: false, error: "Signature verification failed" }, 401);
    }

    if (!botId || !/^\d+$/.test(updateId)) {
      return json({ ok: false, error: "Missing or invalid SALLAM delivery headers" }, 400);
    }

    let payload: unknown;
    try {
      payload = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(rawBody));
    } catch {
      return json({ ok: false, error: "Invalid JSON payload" }, 400);
    }

    if (!isRecord(payload) || typeof payload.type !== "string") {
      return json({ ok: false, error: "Invalid update shape" }, 400);
    }

    // Do not log message text, user data, secrets, or the full payload.
    // A repeated (botId, updateId) in logs indicates an at-least-once retry.
    console.log(JSON.stringify({
      event: "sallam_webhook_received",
      botId,
      updateId,
      updateType: payload.type,
    }));

    // 204 is a successful acknowledgement. SALLAM removes this update from
    // its queue after receiving any 2xx response.
    return new Response(null, { status: 204 });
  },
};
