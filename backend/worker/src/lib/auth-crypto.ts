const encoder = new TextEncoder();

const PASSWORD_HASH_ALGORITHM = "pbkdf2-sha256";
const PASSWORD_HASH_ITERATIONS = 600_000;
const PASSWORD_HASH_BITS = 256;
const PASSWORD_SALT_BYTES = 16;
const TOKEN_BYTES = 32;
const OTP_LENGTH = 6;
const OTP_SPACE = 1_000_000;

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).split("=").join("").split("+").join("-").split("/").join("_");
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.length);
  copy.set(bytes);
  return copy.buffer;
}

function fromBase64Url(value: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error("Invalid base64url value.");
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function randomBytes(length: number): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(length));
}

function constantTimeEqual(left: Uint8Array, right: Uint8Array): boolean {
  let difference = left.length ^ right.length;
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    difference |= (left[index] ?? 0) ^ (right[index] ?? 0);
  }
  return difference === 0;
}

async function importHmacKey(secret: string): Promise<CryptoKey> {
  if (secret.length < 32) throw new Error("HMAC secret must contain at least 32 characters.");
  return crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

/** Creates an unbiased, zero-padded six-digit verification code. */
export function generateVerificationCode(): string {
  const limit = Math.floor(0x1_0000_0000 / OTP_SPACE) * OTP_SPACE;
  const buffer = new Uint32Array(1);
  let value: number;
  do {
    crypto.getRandomValues(buffer);
    value = buffer[0] ?? 0;
  } while (value >= limit);
  return String(value % OTP_SPACE).padStart(OTP_LENGTH, "0");
}

/** Stores a keyed MAC, bound to a challenge ID, rather than a plain code hash. */
export async function createVerificationCodeMac(
  secret: string,
  challengeId: string,
  code: string,
): Promise<string> {
  if (!/^[0-9]{6}$/.test(code)) throw new Error("Verification code must be six digits.");
  const key = await importHmacKey(secret);
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    encoder.encode(`sallam:verification:v1:${challengeId}:${code}`),
  );
  return toBase64Url(new Uint8Array(signature));
}

export async function verifyVerificationCodeMac(
  secret: string,
  challengeId: string,
  code: string,
  expectedMac: string,
): Promise<boolean> {
  try {
    const actual = await createVerificationCodeMac(secret, challengeId, code);
    return constantTimeEqual(encoder.encode(actual), encoder.encode(expectedMac));
  } catch {
    return false;
  }
}

/** Generates an opaque refresh token. Persist only its SHA-256 digest. */
export function generateOpaqueToken(): string {
  return toBase64Url(randomBytes(TOKEN_BYTES));
}

export async function hashOpaqueToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(token));
  return toBase64Url(new Uint8Array(digest));
}

/** PBKDF2-SHA-256 password hash using a per-password random salt. */
export async function hashPassword(password: string): Promise<string> {
  if (password.length < 1 || password.length > 1024) {
    throw new Error("Password length is outside the supported range.");
  }
  const salt = randomBytes(PASSWORD_SALT_BYTES);
  const key = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveBits"]);
  const derived = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: toArrayBuffer(salt), iterations: PASSWORD_HASH_ITERATIONS },
    key,
    PASSWORD_HASH_BITS,
  );
  return [
    PASSWORD_HASH_ALGORITHM,
    String(PASSWORD_HASH_ITERATIONS),
    toBase64Url(salt),
    toBase64Url(new Uint8Array(derived)),
  ].join("$");
}

export async function verifyPassword(password: string, encodedHash: string): Promise<boolean> {
  try {
    const [algorithm, iterationText, saltText, expectedText, extra] = encodedHash.split("$");
    if (algorithm !== PASSWORD_HASH_ALGORITHM || extra !== undefined) return false;
    const iterations = Number(iterationText);
    if (!Number.isSafeInteger(iterations) || iterations < PASSWORD_HASH_ITERATIONS || iterations > 1_000_000) {
      return false;
    }
    if (password.length < 1 || password.length > 1024 || !saltText || !expectedText) return false;
    const salt = fromBase64Url(saltText);
    const expected = fromBase64Url(expectedText);
    if (salt.length !== PASSWORD_SALT_BYTES || expected.length !== PASSWORD_HASH_BITS / 8) return false;
    const key = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveBits"]);
    const derived = await crypto.subtle.deriveBits(
      { name: "PBKDF2", hash: "SHA-256", salt: toArrayBuffer(salt), iterations },
      key,
      PASSWORD_HASH_BITS,
    );
    return constantTimeEqual(new Uint8Array(derived), expected);
  } catch {
    return false;
  }
}
