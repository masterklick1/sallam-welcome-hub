/**
 * E2EE media primitives. Plaintext files and media keys never enter localStorage.
 * Ciphertext is uploaded to R2; the media key and IV travel inside a Signal envelope.
 * The optional local cache stores decrypted media encrypted at rest with a non-extractable
 * device-local key in an isolated IndexedDB database.
 */
const KEY_BYTES = 32;
const IV_BYTES = 12;
const MAX_MEDIA_BYTES = 20 * 1024 * 1024;
const MEDIA_CACHE_DB = 'sallam-e2ee-media-cache';
const MEDIA_CACHE_VERSION = 1;
const MEDIA_KEY_STORE = 'keys';
const MEDIA_STORE = 'media';
const decryptedMediaUrls = new Map<string, string>();

export type SallamE2EEMediaKind = 'IMAGE' | 'VIDEO' | 'AUDIO' | 'VOICE' | 'FILE';

export type SallamE2EEMediaPayload = {
  v: 1;
  type: 'media';
  text?: string;
  mediaKey: string;
  iv: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  kind: SallamE2EEMediaKind;
  durationMs?: number;
  width?: number;
  height?: number;
};

type StoredMediaKey = { id: string; key: CryptoKey };
type StoredMedia = {
  id: string;
  iv: Uint8Array;
  ciphertext: ArrayBuffer;
  mimeType: string;
  createdAt: number;
};

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('E2EE media cache request failed.'));
  });
}

function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error('E2EE media cache transaction failed.'));
    transaction.onabort = () => reject(transaction.error ?? new Error('E2EE media cache transaction aborted.'));
  });
}

function openMediaCache(): Promise<IDBDatabase> {
  if (typeof indexedDB === 'undefined' || !globalThis.crypto?.subtle) {
    return Promise.reject(new Error('Secure E2EE media cache is unavailable.'));
  }
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(MEDIA_CACHE_DB, MEDIA_CACHE_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(MEDIA_KEY_STORE)) db.createObjectStore(MEDIA_KEY_STORE, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(MEDIA_STORE)) db.createObjectStore(MEDIA_STORE, { keyPath: 'id' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Could not open secure E2EE media cache.'));
  });
}

async function getOrCreateMediaCacheKey(db: IDBDatabase): Promise<CryptoKey> {
  const read = db.transaction(MEDIA_KEY_STORE, 'readonly');
  const existing = await requestResult(read.objectStore(MEDIA_KEY_STORE).get('device-media-key')) as StoredMediaKey | undefined;
  if (existing?.key) return existing.key;
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const write = db.transaction(MEDIA_KEY_STORE, 'readwrite');
  const completed = transactionDone(write);
  try {
    await requestResult(write.objectStore(MEDIA_KEY_STORE).add({ id: 'device-media-key', key } satisfies StoredMediaKey));
    await completed;
    return key;
  } catch {
    await completed.catch(() => undefined);
    const retry = db.transaction(MEDIA_KEY_STORE, 'readonly');
    const winner = await requestResult(retry.objectStore(MEDIA_KEY_STORE).get('device-media-key')) as StoredMediaKey | undefined;
    if (winner?.key) return winner.key;
    throw new Error('Could not initialize the secure E2EE media cache key.');
  }
}

export async function generateMediaKey(): Promise<{ key: CryptoKey; rawKey: Uint8Array }> {
  const rawKey = crypto.getRandomValues(new Uint8Array(KEY_BYTES));
  const key = await crypto.subtle.importKey('raw', rawKey, { name: 'AES-GCM' }, false, ['encrypt']);
  return { key, rawKey };
}

export async function encryptMediaFile(file: Blob | File): Promise<{ encryptedBlob: Blob; rawKey: Uint8Array; iv: Uint8Array }> {
  if (!(file instanceof Blob) || file.size < 1 || file.size > MAX_MEDIA_BYTES) throw new Error('Media file must be between 1 byte and 20 MB.');
  const { key, rawKey } = await generateMediaKey();
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, await file.arrayBuffer());
  return { encryptedBlob: new Blob([ciphertext], { type: 'application/octet-stream' }), rawKey, iv };
}

export async function decryptMediaBlob(encryptedBuffer: ArrayBuffer, rawKey: Uint8Array, iv: Uint8Array, mimeType: string): Promise<Blob> {
  if (rawKey.byteLength !== KEY_BYTES || iv.byteLength !== IV_BYTES || encryptedBuffer.byteLength < 16 || encryptedBuffer.byteLength > MAX_MEDIA_BYTES + 16) {
    throw new Error('Encrypted media payload is invalid.');
  }
  const keyData = rawKey.slice().buffer as ArrayBuffer;
  const ivData = iv.slice().buffer as ArrayBuffer;
  const key = await crypto.subtle.importKey('raw', keyData, { name: 'AES-GCM' }, false, ['decrypt']);
  const decryptedBuffer = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: ivData }, key, encryptedBuffer);
  return new Blob([decryptedBuffer], { type: mimeType || 'application/octet-stream' });
}

export function mediaBytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

export function mediaBase64ToBytes(value: string): Uint8Array {
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    throw new Error('Invalid media key encoding.');
  }
  const binary = atob(value);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

export function parseSallamE2EEMediaPayload(plaintext: string): SallamE2EEMediaPayload | null {
  if (!plaintext.startsWith('{"v":1')) return null;
  let value: unknown;
  try { value = JSON.parse(plaintext); } catch { return null; }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const payload = value as Record<string, unknown>;
  if (payload.v !== 1 || payload.type !== 'media' ||
      typeof payload.mediaKey !== 'string' || typeof payload.iv !== 'string' ||
      typeof payload.fileName !== 'string' || payload.fileName.length < 1 || payload.fileName.length > 180 ||
      typeof payload.mimeType !== 'string' || payload.mimeType.length < 1 || payload.mimeType.length > 160 ||
      typeof payload.sizeBytes !== 'number' || !Number.isSafeInteger(payload.sizeBytes) || payload.sizeBytes < 1 || payload.sizeBytes > MAX_MEDIA_BYTES ||
      !['IMAGE', 'VIDEO', 'AUDIO', 'VOICE', 'FILE'].includes(String(payload.kind))) return null;
  try {
    if (mediaBase64ToBytes(payload.mediaKey).byteLength !== KEY_BYTES || mediaBase64ToBytes(payload.iv).byteLength !== IV_BYTES) return null;
  } catch { return null; }
  for (const field of ['durationMs', 'width', 'height'] as const) {
    const number = payload[field];
    if (number !== undefined && (typeof number !== 'number' || !Number.isSafeInteger(number) || number < 0 || number > 100_000)) return null;
  }
  return {
    v: 1,
    type: 'media',
    ...(typeof payload.text === 'string' ? { text: payload.text } : {}),
    mediaKey: payload.mediaKey,
    iv: payload.iv,
    fileName: payload.fileName,
    mimeType: payload.mimeType,
    sizeBytes: payload.sizeBytes as number,
    kind: payload.kind as SallamE2EEMediaKind,
    ...(typeof payload.durationMs === 'number' ? { durationMs: payload.durationMs } : {}),
    ...(typeof payload.width === 'number' ? { width: payload.width } : {}),
    ...(typeof payload.height === 'number' ? { height: payload.height } : {}),
  };
}

/** Stores the local plaintext blob encrypted at rest in isolated IndexedDB. */
export async function cacheDecryptedMediaBlob(attachmentId: string, blob: Blob): Promise<void> {
  if (!attachmentId || !(blob instanceof Blob) || blob.size > MAX_MEDIA_BYTES) throw new Error('Decrypted media cache entry is invalid.');
  const db = await openMediaCache();
  try {
    const key = await getOrCreateMediaCacheKey(db);
    const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
    const ivData = iv.slice().buffer as ArrayBuffer;
    const additionalData = new TextEncoder().encode(attachmentId).buffer as ArrayBuffer;
    const ciphertext = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: ivData, additionalData },
      key,
      await blob.arrayBuffer(),
    );
    const transaction = db.transaction(MEDIA_STORE, 'readwrite');
    transaction.objectStore(MEDIA_STORE).put({
      id: attachmentId, iv, ciphertext, mimeType: blob.type || 'application/octet-stream', createdAt: Date.now(),
    } satisfies StoredMedia);
    await transactionDone(transaction);
  } finally { db.close(); }
}

export async function getCachedDecryptedMediaBlob(attachmentId: string): Promise<Blob | null> {
  if (!attachmentId) return null;
  const db = await openMediaCache();
  try {
    const transaction = db.transaction(MEDIA_STORE, 'readonly');
    const record = await requestResult(transaction.objectStore(MEDIA_STORE).get(attachmentId)) as StoredMedia | undefined;
    if (!record) return null;
    const key = await getOrCreateMediaCacheKey(db);
    try {
      const ivData = record.iv.slice().buffer as ArrayBuffer;
      const additionalData = new TextEncoder().encode(attachmentId).buffer as ArrayBuffer;
      const plaintext = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: ivData, additionalData },
        key,
        record.ciphertext,
      );
      return new Blob([plaintext], { type: record.mimeType || 'application/octet-stream' });
    } catch {
      await clearCachedDecryptedMediaBlob(attachmentId);
      return null;
    }
  } finally { db.close(); }
}

export async function clearCachedDecryptedMediaBlob(attachmentId: string): Promise<void> {
  if (!attachmentId || typeof indexedDB === 'undefined') return;
  const db = await openMediaCache();
  try {
    const transaction = db.transaction(MEDIA_STORE, 'readwrite');
    transaction.objectStore(MEDIA_STORE).delete(attachmentId);
    await transactionDone(transaction);
  } finally { db.close(); }
}

export function getDecryptedMediaUrl(attachmentId: string): string | null {
  return decryptedMediaUrls.get(attachmentId) ?? null;
}

export function setDecryptedMediaUrl(attachmentId: string, url: string): void {
  const previous = decryptedMediaUrls.get(attachmentId);
  if (previous && previous !== url) URL.revokeObjectURL(previous);
  decryptedMediaUrls.set(attachmentId, url);
}

export function clearDecryptedMediaUrl(attachmentId: string): void {
  const url = decryptedMediaUrls.get(attachmentId);
  if (url) URL.revokeObjectURL(url);
  decryptedMediaUrls.delete(attachmentId);
  void clearCachedDecryptedMediaBlob(attachmentId).catch(() => undefined);
}
