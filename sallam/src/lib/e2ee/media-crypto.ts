/**
 * E2EE media primitives. Plaintext files and media keys never enter localStorage.
 * Only ciphertext is uploaded; the raw key and IV travel inside a Signal envelope.
 */
const KEY_BYTES = 32;
const IV_BYTES = 12;
const MAX_MEDIA_BYTES = 20 * 1024 * 1024;
const decryptedMediaUrls = new Map<string, string>();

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
  const key = await crypto.subtle.importKey('raw', rawKey, { name: 'AES-GCM' }, false, ['decrypt']);
  const decryptedBuffer = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, encryptedBuffer);
  return new Blob([decryptedBuffer], { type: mimeType || 'application/octet-stream' });
}

export function mediaBytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

export function mediaBase64ToBytes(value: string): Uint8Array {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value) || value.length % 4 !== 0) throw new Error('Invalid media key encoding.');
  const binary = atob(value);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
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
}
