import { describe, expect, it } from 'vitest';
import { createEncryptedMediaDescriptor, decryptMediaBlob, encryptMediaBlob } from './media-crypto';

describe('SALLAM E2EE media crypto', () => {
  it('encrypts media and decrypts it with the descriptor carried in E2EE payload', async () => {
    const original = new File(['private voice payload'], 'voice.webm', { type: 'audio/webm' });
    const encrypted = await encryptMediaBlob(original);
    const descriptor = createEncryptedMediaDescriptor(original, encrypted);
    expect(await encrypted.ciphertext.text()).not.toContain('private voice payload');
    const decrypted = await decryptMediaBlob(encrypted.ciphertext, descriptor);
    expect(await decrypted.text()).toBe('private voice payload');
    expect(decrypted.type).toBe('audio/webm');
    expect(descriptor.fileName).toBe('voice.webm');
    expect(descriptor.sizeBytes).toBe(original.size);
  });

  it('rejects ciphertext tampering', async () => {
    const original = new Blob(['private image bytes'], { type: 'image/png' });
    const encrypted = await encryptMediaBlob(original);
    const bytes = new Uint8Array(await encrypted.ciphertext.arrayBuffer());
    bytes[0] ^= 0xff;
    await expect(decryptMediaBlob(new Blob([bytes]), {
      key: encrypted.key, iv: encrypted.iv, algorithm: encrypted.algorithm, version: encrypted.version, mimeType: 'image/png',
    })).rejects.toThrow();
  });

  it('rejects invalid key material and unsupported versions', async () => {
    const encrypted = await encryptMediaBlob(new Blob(['x']));
    await expect(decryptMediaBlob(encrypted.ciphertext, {
      key: 'bad', iv: encrypted.iv, algorithm: 'AES-GCM', version: 1, mimeType: 'application/octet-stream',
    })).rejects.toThrow();
    await expect(decryptMediaBlob(encrypted.ciphertext, {
      key: encrypted.key, iv: encrypted.iv, algorithm: 'AES-GCM', version: 2, mimeType: 'application/octet-stream',
    } as never)).rejects.toThrow('Unsupported encrypted media format.');
  });

  it('rejects empty and oversized media before encryption', async () => {
    await expect(encryptMediaBlob(new Blob([]))).rejects.toThrow('Media file size is invalid.');
    await expect(encryptMediaBlob(new Blob([new Uint8Array(20 * 1024 * 1024 + 1)]))).rejects.toThrow('Media file size is invalid.');
  });
});
