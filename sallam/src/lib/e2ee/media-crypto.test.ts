import { describe, expect, it } from 'vitest';
import {
  decryptMediaBlob, encryptMediaFile, getDecryptedMediaUrl, mediaBase64ToBytes, mediaBytesToBase64,
  parseSallamE2EEMediaPayload, setDecryptedMediaUrl, clearDecryptedMediaUrl,
} from './media-crypto';

describe('SALLAM E2EE media crypto', () => {
  it('encrypts and decrypts media with AES-256-GCM', async () => {
    const original = new File(['private voice payload'], 'voice.webm', { type: 'audio/webm' });
    const encrypted = await encryptMediaFile(original);
    expect(await encrypted.encryptedBlob.text()).not.toContain('private voice payload');
    const decrypted = await decryptMediaBlob(await encrypted.encryptedBlob.arrayBuffer(), encrypted.rawKey, encrypted.iv, original.type);
    expect(await decrypted.text()).toBe('private voice payload');
    expect(decrypted.type).toBe('audio/webm');
  });

  it('rejects ciphertext tampering', async () => {
    const encrypted = await encryptMediaFile(new Blob(['private image bytes']));
    const bytes = new Uint8Array(await encrypted.encryptedBlob.arrayBuffer());
    bytes[0] ^= 0xff;
    await expect(decryptMediaBlob(bytes.buffer, encrypted.rawKey, encrypted.iv, 'image/png')).rejects.toThrow();
  });

  it('round-trips key material through base64', async () => {
    const encrypted = await encryptMediaFile(new Blob(['payload']));
    expect(mediaBase64ToBytes(mediaBytesToBase64(encrypted.rawKey))).toEqual(encrypted.rawKey);
    expect(mediaBase64ToBytes(mediaBytesToBase64(encrypted.iv))).toEqual(encrypted.iv);
  });

  it('keeps decrypted URLs in memory and revokes them on clear', () => {
    const url = URL.createObjectURL(new Blob(['private']));
    setDecryptedMediaUrl('attachment-1', url);
    expect(getDecryptedMediaUrl('attachment-1')).toBe(url);
    clearDecryptedMediaUrl('attachment-1');
    expect(getDecryptedMediaUrl('attachment-1')).toBeNull();
  });

  it('parses authenticated media payloads and leaves legacy plaintext untouched', () => {
    const payload = {
      v: 1,
      type: 'media',
      text: 'caption',
      mediaKey: mediaBytesToBase64(new Uint8Array(32).fill(7)),
      iv: mediaBytesToBase64(new Uint8Array(12).fill(3)),
      fileName: 'photo.jpg',
      mimeType: 'image/jpeg',
      sizeBytes: 1234,
      kind: 'IMAGE',
    };
    expect(parseSallamE2EEMediaPayload(JSON.stringify(payload))).toEqual(payload);
    expect(parseSallamE2EEMediaPayload('old plain text')).toBeNull();
    expect(parseSallamE2EEMediaPayload(JSON.stringify({ ...payload, mediaKey: 'bad' }))).toBeNull();
  });

  it('rejects empty and oversized media before encryption', async () => {
    await expect(encryptMediaFile(new Blob([]))).rejects.toThrow('Media file must be between 1 byte and 20 MB.');
    await expect(encryptMediaFile(new Blob([new Uint8Array(20 * 1024 * 1024 + 1)]))).rejects.toThrow('Media file must be between 1 byte and 20 MB.');
  });
});
