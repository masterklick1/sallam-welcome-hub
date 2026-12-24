/**
 * Client-side E2EE media encryption.
 *
 * Only ciphertext is uploaded to SALLAM storage. The raw AES key, IV and
 * original file metadata must travel inside the existing Signal-protected
 * E2EE message envelope; they must never be sent as upload headers/metadata.
 */
const AES_KEY_BYTES = 32;
const GCM_IV_BYTES = 12;
const MAX_MEDIA_BYTES = 20 * 1024 * 1024;

export type EncryptedMedia = {
  ciphertext: Blob;
  key: string;
  iv: string;
  algorithm: 'AES-GCM';
  version: 1;
};

export type EncryptedMediaDescriptor = {
  version: 1;
  algorithm: 'AES-GCM';
  key: string;
  iv: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
};

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

function base64ToBytes(value: string): Uint8Array {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value) || value.length % 4 !== 0) {
    throw new Error('Encrypted media key material is invalid.');
  }
  const binary = atob(value);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

export async function encryptMediaBlob(blob: Blob): Promise<EncryptedMedia> {
  if (!(blob instanceof Blob) || blob.size < 1 || blob.size > MAX_MEDIA_BYTES) {
    throw new Error('Media file size is invalid.');
  }
  const rawKey = crypto.getRandomValues(new Uint8Array(AES_KEY_BYTES));
  const iv = crypto.getRandomValues(new Uint8Array(GCM_IV_BYTES));
  const key = await crypto.subtle.importKey('raw', rawKey, { name: 'AES-GCM' }, false, ['encrypt']);
  const plaintext = await blob.arrayBuffer();
  const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plaintext);
  return {
    ciphertext: new Blob([encrypted], { type: 'application/octet-stream' }),
    key: bytesToBase64(rawKey),
    iv: bytesToBase64(iv),
    algorithm: 'AES-GCM',
    version: 1,
  };
}

export async function decryptMediaBlob(
  ciphertext: Blob,
  descriptor: Pick<EncryptedMediaDescriptor, 'key' | 'iv' | 'algorithm' | 'version' | 'mimeType'>,
): Promise<Blob> {
  if (!(ciphertext instanceof Blob) || ciphertext.size < 17 || ciphertext.size > MAX_MEDIA_BYTES + 16) {
    throw new Error('Encrypted media payload is invalid.');
  }
  if (descriptor.version !== 1 || descriptor.algorithm !== 'AES-GCM') {
    throw new Error('Unsupported encrypted media format.');
  }
  const rawKey = base64ToBytes(descriptor.key);
  const iv = base64ToBytes(descriptor.iv);
  if (rawKey.byteLength !== AES_KEY_BYTES || iv.byteLength !== GCM_IV_BYTES) {
    throw new Error('Encrypted media key material has an invalid length.');
  }
  const key = await crypto.subtle.importKey('raw', rawKey, { name: 'AES-GCM' }, false, ['decrypt']);
  const plaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, await ciphertext.arrayBuffer());
  return new Blob([plaintext], { type: descriptor.mimeType || 'application/octet-stream' });
}

export function createEncryptedMediaDescriptor(
  file: File,
  encrypted: EncryptedMedia,
): EncryptedMediaDescriptor {
  return {
    version: encrypted.version,
    algorithm: encrypted.algorithm,
    key: encrypted.key,
    iv: encrypted.iv,
    fileName: file.name,
    mimeType: file.type || 'application/octet-stream',
    sizeBytes: file.size,
  };
}
