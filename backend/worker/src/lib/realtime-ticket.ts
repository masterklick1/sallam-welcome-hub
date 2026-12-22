const encoder = new TextEncoder();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type RealtimeTicketClaims = {
  userId: string;
  sessionId: string;
  deviceId: string;
  expiresAt: number;
  nonce: string;
};

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlDecode(value: string): Uint8Array {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(normalized + "=".repeat((4 - normalized.length % 4) % 4));
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

async function signingKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

export async function createRealtimeTicket(
  userId: string,
  sessionId: string,
  deviceId: string,
  secret: string,
): Promise<{ ticket: string; expiresIn: number }> {
  if (!UUID.test(deviceId)) throw new Error("A valid authenticated device id is required.");
  const claims: RealtimeTicketClaims = {
    userId,
    sessionId,
    deviceId,
    expiresAt: Math.floor(Date.now() / 1000) + 60,
    nonce: base64UrlEncode(crypto.getRandomValues(new Uint8Array(18))),
  };
  const payload = base64UrlEncode(encoder.encode(JSON.stringify(claims)));
  const signature = await crypto.subtle.sign("HMAC", await signingKey(secret), encoder.encode(payload));
  return { ticket: payload + "." + base64UrlEncode(new Uint8Array(signature)), expiresIn: 60 };
}

export async function verifyRealtimeTicket(ticket: string, secret: string): Promise<RealtimeTicketClaims | null> {
  try {
    if (!ticket || ticket.length > 2048) return null;
    const [payload, signature, extra] = ticket.split(".");
    if (!payload || !signature || extra) return null;
    const signatureBytes = base64UrlDecode(signature);
    const signatureBuffer = signatureBytes.buffer.slice(signatureBytes.byteOffset, signatureBytes.byteOffset + signatureBytes.byteLength) as ArrayBuffer;
    const valid = await crypto.subtle.verify("HMAC", await signingKey(secret), signatureBuffer, encoder.encode(payload));
    if (!valid) return null;
    const claims = JSON.parse(new TextDecoder().decode(base64UrlDecode(payload))) as RealtimeTicketClaims;
    if (!claims.userId || !claims.sessionId || !UUID.test(claims.deviceId) || !claims.nonce ||
        !Number.isInteger(claims.expiresAt) || claims.expiresAt <= Math.floor(Date.now() / 1000)) return null;
    return claims;
  } catch {
    return null;
  }
}
