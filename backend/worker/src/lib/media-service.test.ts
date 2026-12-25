import { describe, expect, it, vi } from "vitest";
import { MediaService } from "./media-service";

function fakeBucket() {
  const objects = new Map<string, { bytes: Uint8Array; customMetadata: Record<string, string>; httpMetadata?: Record<string, string> }>();
  const bucket = {
    put: vi.fn(async (key: string, value: ArrayBuffer | ArrayBufferView | string | ReadableStream, options?: { customMetadata?: Record<string, string>; httpMetadata?: Record<string, string> }) => {
      let bytes: Uint8Array;
      if (value instanceof Uint8Array) bytes = value;
      else if (value instanceof ArrayBuffer) bytes = new Uint8Array(value);
      else if (value instanceof ReadableStream) {
        const reader = value.getReader();
        const parts: Uint8Array[] = [];
        let total = 0;
        while (true) {
          const { done, value: part } = await reader.read();
          if (done) break;
          parts.push(part);
          total += part.byteLength;
        }
        bytes = new Uint8Array(total);
        let offset = 0;
        for (const part of parts) { bytes.set(part, offset); offset += part.byteLength; }
      } else bytes = new Uint8Array();
      objects.set(key, { bytes, customMetadata: options?.customMetadata || {}, ...(options?.httpMetadata ? { httpMetadata: options.httpMetadata } : {}) });
      return {} as R2Object;
    }),
    head: vi.fn(async (key: string) => {
      const item = objects.get(key);
      return item ? { size: item.bytes.length, customMetadata: item.customMetadata } as R2Object : null;
    }),
    get: vi.fn(async (key: string) => {
      const item = objects.get(key);
      if (!item) return null;
      return { size: item.bytes.length, body: new Blob([Uint8Array.from(item.bytes).buffer as ArrayBuffer]).stream(), customMetadata: item.customMetadata } as R2ObjectBody;
    }),
    delete: vi.fn(async (key: string) => { objects.delete(key); }),
  };
  return { bucket: bucket as unknown as R2Bucket, objects };
}

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);

describe("SALLAM private media", () => {
  it("stores only signature-verified supported files in the private staging prefix", async () => {
    const { bucket, objects } = fakeBucket();
    const service = new MediaService({} as never, bucket, "user-1");
    const request = new Request("https://sallam.test/api/v1/media/upload", {
      method: "POST",
      headers: { "content-type": "image/png", "x-file-name": "photo.png" },
      body: png,
    });
    const result = await service.upload(request);
    expect(result.mimeType).toBe("image/png");
    expect(objects.has(`staging/user-1/${result.uploadId}`)).toBe(true);
  });

  it("accepts a recorded voice message", async () => {
    const { bucket, objects } = fakeBucket();
    const service = new MediaService({} as never, bucket, "user-1");
    const result = await service.upload(new Request("https://sallam.test/api/v1/media/upload", {
      method: "POST",
      headers: { "content-type": "audio/webm;codecs=opus", "x-file-name": "voice.webm" },
      body: new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01]),
    }));
    expect(result.mimeType).toBe("audio/webm");
    expect(objects.has(`staging/user-1/${result.uploadId}`)).toBe(true);
  });

  it("stores E2EE ciphertext as opaque application/octet-stream and finalizes staging", async () => {
    const { bucket, objects } = fakeBucket();
    const db = { attachment: { findFirst: vi.fn().mockResolvedValue(null) } };
    const service = new MediaService(db as never, bucket, "user-1");
    const ciphertext = new Uint8Array([0x00, 0x7f, 0x31, 0x92, 0xaa, 0x10, 0x03, 0x55, 0x21, 0x42, 0x99, 0x08, 0x16, 0x27, 0x38, 0x49]);
    const uploaded = await service.upload(new Request("https://sallam.test/api/v1/media/upload", {
      method: "POST",
      headers: {
        "content-type": "application/octet-stream",
        "x-file-name": "encrypted.bin",
        "x-sallam-e2ee-media": "1",
      },
      body: ciphertext,
    }));
    expect(uploaded.mimeType).toBe("application/octet-stream");
    expect(objects.get(`staging/user-1/${uploaded.uploadId}`)?.httpMetadata?.contentType).toBe("application/octet-stream");

    const prepared = await service.prepareMessageAttachment(uploaded.uploadId);
    expect(prepared).toMatchObject({
      uploadId: uploaded.uploadId,
      storageKey: `attachments/${uploaded.uploadId}`,
      fileName: "encrypted.bin",
      mimeType: "application/octet-stream",
      sizeBytes: ciphertext.byteLength,
    });
    expect(Array.from(objects.get(prepared.storageKey)?.bytes || [])).toEqual(Array.from(ciphertext));
    await service.finalizeMessageAttachment(prepared);
    expect(objects.has(`staging/user-1/${uploaded.uploadId}`)).toBe(false);
  });

  it("rejects a MIME declaration that does not match the file signature", async () => {
    const { bucket } = fakeBucket();
    const service = new MediaService({} as never, bucket, "user-1");
    const request = new Request("https://sallam.test/api/v1/media/upload", {
      method: "POST",
      headers: { "content-type": "image/png" },
      body: new Uint8Array([0xff, 0xd8, 0xff, 0x00]),
    });
    await expect(service.upload(request)).rejects.toMatchObject({ status: 415 });
    expect(bucket.put).not.toHaveBeenCalled();
  });

  it("associates an owned staged upload with a message in the same conversation", async () => {
    const { bucket, objects } = fakeBucket();
    const created = {
      id: "00000000-0000-4000-8000-000000000002",
      fileName: "photo.png",
      mimeType: "image/png",
      sizeBytes: 9n,
    };
    const create = vi.fn().mockResolvedValue(created);
    const updateMessage = vi.fn().mockResolvedValue({});
    const db = {
      message: {
        findFirst: vi.fn().mockResolvedValue({ id: "00000000-0000-4000-8000-000000000003", conversationId: "conversation-1" }),
        update: updateMessage,
      },
      conversationMember: { findFirst: vi.fn().mockResolvedValue({ id: "membership" }) },
      attachment: { findFirst: vi.fn().mockResolvedValue(null), create },
      $transaction: vi.fn(async (callback: (tx: unknown) => Promise<unknown>) => callback({
        attachment: { create },
        message: { update: updateMessage },
      })),
    };
    const service = new MediaService(db as never, bucket, "user-1");
    const uploaded = await service.upload(new Request("https://sallam.test/api/v1/media/upload", {
      method: "POST",
      headers: { "content-type": "image/png", "x-file-name": "photo.png" },
      body: png,
    }));
    const result = await service.attach("00000000-0000-4000-8000-000000000003", uploaded.uploadId);
    expect(result).toMatchObject({ id: created.id, fileName: "photo.png", mimeType: "image/png", sizeBytes: 9 });
    expect(create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ messageId: "00000000-0000-4000-8000-000000000003", storageKey: `attachments/${uploaded.uploadId}` }),
    }));
    expect(bucket.delete).toHaveBeenCalledWith(`staging/user-1/${uploaded.uploadId}`);
    expect(Array.from(objects.get(`attachments/${uploaded.uploadId}`)?.bytes || [])).toEqual(Array.from(png));
  });

  it("rejects executable file extensions before staging", async () => {
    const blockedExtensions = [".exe", ".bat", ".cmd", ".sh", ".vbs", ".msi", ".apk", ".jar"];
    for (const extension of blockedExtensions) {
      const { bucket } = fakeBucket();
      const service = new MediaService({} as never, bucket, "user-1");
      const request = new Request("https://sallam.test/api/v1/media/upload", {
        method: "POST",
        headers: { "content-type": "image/png", "x-file-name": `payload${extension}` },
        body: png,
      });
      await expect(service.upload(request)).rejects.toMatchObject({ status: 415 });
      expect(bucket.put).not.toHaveBeenCalled();
    }
  });

  it("does not return an attachment to a user outside its conversation", async () => {
    const { bucket } = fakeBucket();
    const db = {
      attachment: {
        findFirst: vi.fn().mockResolvedValue({
          id: "00000000-0000-4000-8000-000000000001",
          storageKey: "attachments/upload",
          fileName: "photo.png",
          mimeType: "image/png",
          sizeBytes: 9n,
          message: { conversationId: "conversation-1", deletedAt: null },
        }),
      },
      conversationMember: { findFirst: vi.fn().mockResolvedValue(null) },
    };
    const service = new MediaService(db as never, bucket, "outsider");
    await expect(service.download("00000000-0000-4000-8000-000000000001"))
      .rejects.toMatchObject({ status: 404 });
    expect(bucket.get).not.toHaveBeenCalled();
  });
  it("does not expose a bot principal as a peer avatar", async () => {
    const { bucket } = fakeBucket();
    const findFirst = vi.fn().mockResolvedValue(null);
    const service = new MediaService({ user: { findFirst } } as never, bucket, "human-user");
    await expect(service.downloadPeerUserAvatar("00000000-0000-4000-8000-000000000001"))
      .rejects.toMatchObject({ status: 404 });
    expect(findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ isBot: false }),
    }));
  });
});
