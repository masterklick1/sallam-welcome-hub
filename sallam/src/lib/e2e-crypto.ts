/**
 * SALLAM secret-chat cryptographic primitives.
 *
 * ECDH P-256 establishes a shared secret; HKDF-SHA-256 binds it to the
 * conversation and the two account IDs; AES-256-GCM authenticates each
 * message with a fresh 96-bit nonce and caller-supplied message context.
 *
 * IMPORTANT: this module does not authenticate a peer's public key. The UI
 * must compare the displayed safety fingerprints out-of-band before enabling
 * secret-chat sending. Never silently trust a newly received peer key.
 */
export const E2E_VERSION = 1 as const;

export type E2EKeyPair = {
  publicKey: string; // base64url raw P-256 public key
  privateKey: string; // base64url PKCS#8; keep only on this device
};

export type E2ECiphertext = {
  version: typeof E2E_VERSION;
  iv: string;
  data: string;
};

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function fromBase64Url(value: string): Uint8Array<ArrayBuffer> {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error("Invalid E2E key or ciphertext encoding.");
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(base64 + "=".repeat((4 - base64.length % 4) % 4));
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  if (toBase64Url(bytes) !== value) throw new Error("Non-canonical E2E key or ciphertext encoding.");
  return bytes;
}

export async function generateE2EKeyPair(): Promise<E2EKeyPair> {
  const pair = await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"],
  ) as CryptoKeyPair;
  const [publicKey, privateKey] = await Promise.all([
    crypto.subtle.exportKey("raw", pair.publicKey),
    crypto.subtle.exportKey("pkcs8", pair.privateKey),
  ]);
  return {
    publicKey: toBase64Url(new Uint8Array(publicKey)),
    privateKey: toBase64Url(new Uint8Array(privateKey)),
  };
}

async function importPrivateKey(encoded: string | CryptoKey): Promise<CryptoKey> {
  if (typeof encoded !== "string") {
    if (encoded.type !== "private" || encoded.algorithm.name !== "ECDH" || !encoded.usages.includes("deriveBits")) {
      throw new Error("Invalid local E2E private key.");
    }
    return encoded;
  }
  return crypto.subtle.importKey("pkcs8", fromBase64Url(encoded), { name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
}

async function importPublicKey(encoded: string): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", fromBase64Url(encoded), { name: "ECDH", namedCurve: "P-256" }, false, []);
}

async function deriveAesKey(
  ownPrivateKey: string | CryptoKey, peerPublicKey: string, conversationId: string, ownUserId: string, peerUserId: string,
): Promise<CryptoKey> {
  if (!conversationId || !ownUserId || !peerUserId || ownUserId === peerUserId) throw new Error("Invalid E2E conversation context.");
  const [privateKey, publicKey] = await Promise.all([importPrivateKey(ownPrivateKey), importPublicKey(peerPublicKey)]);
  const shared = await crypto.subtle.deriveBits({ name: "ECDH", public: publicKey }, privateKey, 256);
  const material = await crypto.subtle.importKey("raw", shared, "HKDF", false, ["deriveKey"]);
  const participants = [ownUserId, peerUserId].sort().join(":");
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: encoder.encode("SALLAM-E2E-v1"), info: encoder.encode(`${conversationId}:${participants}`) },
    material, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"],
  );
}

function aad(conversationId: string, senderId: string, messageId: string): Uint8Array<ArrayBuffer> {
  if (!conversationId || !senderId || !messageId) throw new Error("E2E message context is incomplete.");
  const encoded = encoder.encode(`SALLAM-E2E-v1:${conversationId}:${senderId}:${messageId}`);
  const bytes = new Uint8Array(new ArrayBuffer(encoded.byteLength));
  bytes.set(encoded);
  return bytes;
}

export async function encryptE2EMessage(input: {
  plaintext: string; ownPrivateKey: string | CryptoKey; peerPublicKey: string;
  conversationId: string; ownUserId: string; peerUserId: string; messageId: string;
}): Promise<E2ECiphertext> {
  if (typeof input.plaintext !== "string" || input.plaintext.length > 100_000) throw new Error("E2E message is invalid or too large.");
  const key = await deriveAesKey(input.ownPrivateKey, input.peerPublicKey, input.conversationId, input.ownUserId, input.peerUserId);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: aad(input.conversationId, input.ownUserId, input.messageId), tagLength: 128 },
    key, encoder.encode(input.plaintext),
  );
  return { version: E2E_VERSION, iv: toBase64Url(iv), data: toBase64Url(new Uint8Array(encrypted)) };
}

export async function decryptE2EMessage(input: {
  ciphertext: E2ECiphertext; ownPrivateKey: string | CryptoKey; peerPublicKey: string;
  conversationId: string; ownUserId: string; peerUserId: string; messageId: string;
}): Promise<string> {
  if (input.ciphertext.version !== E2E_VERSION) throw new Error("Unsupported E2E encryption version.");
  const key = await deriveAesKey(input.ownPrivateKey, input.peerPublicKey, input.conversationId, input.ownUserId, input.peerUserId);
  const plaintext = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: fromBase64Url(input.ciphertext.iv), additionalData: aad(input.conversationId, input.peerUserId, input.messageId), tagLength: 128 },
    key, fromBase64Url(input.ciphertext.data),
  );
  return decoder.decode(plaintext);
}

/** SHA-256 fingerprint for manual, out-of-band peer-key verification. */
export async function e2eSafetyFingerprint(publicKey: string, userId: string): Promise<string> {
  if (!userId) throw new Error("User ID is required for a safety fingerprint.");
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(`SALLAM-E2E-v1:${userId}:${publicKey}`)));
  return Array.from(digest.slice(0, 20), (byte) => byte.toString(16).padStart(2, "0").toUpperCase()).join("").match(/.{1,4}/g)!.join(" ");
}

/** Wire representation: 12-byte IV followed by AES-GCM ciphertext and tag. */
export function packE2ECiphertext(value: E2ECiphertext): string {
  if (value.version !== E2E_VERSION) throw new Error("Unsupported E2E encryption version.");
  const iv = fromBase64Url(value.iv);
  const data = fromBase64Url(value.data);
  if (iv.length !== 12 || data.length < 16) throw new Error("Invalid E2E ciphertext.");
  const bytes = new Uint8Array(iv.length + data.length);
  bytes.set(iv); bytes.set(data, iv.length);
  return toBase64Url(bytes);
}


const DEVICE_KEY_DB = "sallam-e2e-device-keys";
const DEVICE_KEY_STORE = "identity";
const DEVICE_KEY_ID = "current";

type StoredDeviceKey = { id: string; publicKey: string; privateKey: CryptoKey };

function openDeviceKeyDb(): Promise<IDBDatabase> {
  if (typeof indexedDB === "undefined") return Promise.reject(new Error("Secure local key storage is unavailable."));
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DEVICE_KEY_DB, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(DEVICE_KEY_STORE)) {
        request.result.createObjectStore(DEVICE_KEY_STORE, { keyPath: "id" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Could not open secure local key storage."));
    request.onblocked = () => reject(new Error("Local key storage is blocked by another SALLAM tab."));
  });
}

function withDeviceKeyStore<T>(mode: IDBTransactionMode, operation: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDeviceKeyDb().then((db) => new Promise<T>((resolve, reject) => {
    const transaction = db.transaction(DEVICE_KEY_STORE, mode);
    const request = operation(transaction.objectStore(DEVICE_KEY_STORE));
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Local E2E key storage failed."));
    transaction.oncomplete = () => db.close();
    transaction.onerror = () => { db.close(); reject(transaction.error ?? new Error("Local E2E key storage failed.")); };
    transaction.onabort = () => { db.close(); reject(transaction.error ?? new Error("Local E2E key storage was interrupted.")); };
  }));
}

/**
 * Creates a device identity once and persists its non-extractable private
 * CryptoKey in IndexedDB. Only the public key is returned for server publishing.
 * Clearing browser/app storage loses this identity; it must then be re-verified.
 */
export async function getOrCreateDeviceE2EKeyPair(): Promise<{ publicKey: string; privateKey: CryptoKey }> {
  const stored = await withDeviceKeyStore<StoredDeviceKey | undefined>("readonly", (store) => store.get(DEVICE_KEY_ID));
  if (stored?.privateKey && stored.privateKey.type === "private" && stored.privateKey.algorithm.name === "ECDH") {
    return { publicKey: stored.publicKey, privateKey: stored.privateKey };
  }
  const pair = await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"],
  ) as CryptoKeyPair;
  const [publicBytes, privateBytes] = await Promise.all([
    crypto.subtle.exportKey("raw", pair.publicKey),
    crypto.subtle.exportKey("pkcs8", pair.privateKey),
  ]);
  const publicKey = toBase64Url(new Uint8Array(publicBytes));
  const privateKey = await crypto.subtle.importKey(
    "pkcs8", privateBytes, { name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"],
  );
  await withDeviceKeyStore<IDBValidKey>("readwrite", (store) => store.put({
    id: DEVICE_KEY_ID, publicKey, privateKey,
  } satisfies StoredDeviceKey));
  return { publicKey, privateKey };
}
