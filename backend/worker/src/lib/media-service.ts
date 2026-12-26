import type { PrismaClient } from "../generated/prisma/client";
import { ApiError } from "./api-error";

type Bucket = R2Bucket;
const MAX_FILE_BYTES = 20 * 1024 * 1024;
const MAX_ENCRYPTED_FILE_BYTES = MAX_FILE_BYTES + 16;
const ALLOWED_TYPES = new Set([
  "image/jpeg", "image/png", "image/webp", "image/gif", "image/svg+xml", "image/heic",
  "application/pdf", "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-excel", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-powerpoint", "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "text/plain", "text/csv", "application/rtf",
  "application/zip", "application/x-zip-compressed", "application/x-rar-compressed",
  "application/vnd.rar", "application/x-7z-compressed", "application/x-tar", "application/gzip",
  "audio/webm", "audio/ogg", "audio/mp4", "audio/mpeg", "audio/aac", "audio/wav", "audio/flac",
  "video/mp4", "video/webm", "video/quicktime",
  "application/octet-stream",
]);
const BLOCKED_EXTENSIONS = new Set([".exe", ".bat", ".cmd", ".sh", ".vbs", ".msi", ".apk", ".jar"]);

function isAllowedType(type: string): boolean {
  return ALLOWED_TYPES.has(type) || type.startsWith("audio/") || type.startsWith("video/");
}

function safeFileName(value: string): string {
  const name = value.normalize("NFKC").replace(/[\/\\\x00-\x1f\x7f]/g, "_").trim().slice(0, 180);
  return name || "file";
}

function detectMime(bytes: Uint8Array, claimedType: string): string {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image/png";
  if (bytes.length >= 12 && String.fromCharCode(...bytes.slice(0, 4)) === "RIFF" && String.fromCharCode(...bytes.slice(8, 12)) === "WEBP") return "image/webp";
  if (bytes.length >= 6 && ["GIF87a", "GIF89a"].includes(String.fromCharCode(...bytes.slice(0, 6)))) return "image/gif";
  if (bytes.length >= 5 && String.fromCharCode(...bytes.slice(0, 5)) === "%PDF-") return "application/pdf";
  if (bytes.length >= 4 && bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) return claimedType.startsWith("video/") ? claimedType : "audio/webm";
  if (bytes.length >= 4 && String.fromCharCode(...bytes.slice(0, 4)) === "OggS") return claimedType.startsWith("audio/") ? claimedType : "audio/ogg";
  if (bytes.length >= 8 && String.fromCharCode(...bytes.slice(4, 8)) === "ftyp") {
    return claimedType === "video/mp4" || claimedType === "video/quicktime" || claimedType === "image/heic" ? claimedType : "audio/mp4";
  }
  return claimedType;
}

export class MediaService {
  constructor(
    private readonly db: PrismaClient,
    private readonly bucket: Bucket,
    private readonly userId: string,
  ) {}

  async upload(request: Request) {
    const encryptedMedia = request.headers.get("x-sallam-e2ee-media") === "1";
    const maxBytes = encryptedMedia ? MAX_ENCRYPTED_FILE_BYTES : MAX_FILE_BYTES;
    const declaredLength = Number(request.headers.get("content-length") || 0);
    if (declaredLength > maxBytes) throw new ApiError(413, "PAYLOAD_TOO_LARGE", "File exceeds the 20 MB limit.");
    const claimedType = (request.headers.get("content-type") || "").split(";")[0]!.trim().toLowerCase();
    if (encryptedMedia && claimedType !== "application/octet-stream") {
      throw new ApiError(415, "UNSUPPORTED_MEDIA_TYPE", "Encrypted media must use application/octet-stream.");
    }
    if (!isAllowedType(claimedType)) throw new ApiError(415, "UNSUPPORTED_MEDIA_TYPE", "This file type is not supported.");
    const reader = request.body?.getReader();
    if (!reader) throw new ApiError(422, "VALIDATION_FAILED", "File body is missing.");
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel();
        throw new ApiError(413, "PAYLOAD_TOO_LARGE", "File exceeds the 20 MB limit.");
      }
      chunks.push(value);
    }
    if (!totalBytes) throw new ApiError(422, "VALIDATION_FAILED", "File size is invalid.");
    const raw = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
      raw.set(chunk, offset);
      offset += chunk.byteLength;
    }
    const actualType = encryptedMedia ? "application/octet-stream" : detectMime(raw, claimedType);
    if (actualType !== claimedType) throw new ApiError(415, "UNSUPPORTED_MEDIA_TYPE", "File content does not match its media type.");
    const encodedName = request.headers.get("x-file-name") || "file";
    let decodedName = "file";
    try { decodedName = decodeURIComponent(encodedName); } catch { decodedName = "file"; }
    const originalName = safeFileName(decodedName);
    const extension = originalName.includes(".") ? originalName.slice(originalName.lastIndexOf(".")).toLowerCase() : "";
    if (BLOCKED_EXTENSIONS.has(extension)) throw new ApiError(415, "UNSUPPORTED_MEDIA_TYPE", "Executable files are not allowed.");
    const uploadId = crypto.randomUUID();
    const storageKey = `staging/${this.userId}/${uploadId}`;
    await this.bucket.put(storageKey, raw, {
      httpMetadata: { contentType: actualType, cacheControl: "private, no-store" },
      customMetadata: {
        ownerId: this.userId,
        fileName: originalName,
        mimeType: actualType,
        sizeBytes: String(raw.byteLength),
        uploadedAt: new Date().toISOString(),
      },
    });
    return { uploadId, fileName: originalName, mimeType: actualType, sizeBytes: raw.byteLength };
  }

  async uploadUserAvatar(request: Request) {
    const uploaded = await this.upload(request);
    if (!["image/jpeg", "image/png", "image/webp", "image/gif"].includes(uploaded.mimeType)) {
      await this.bucket.delete(`staging/${this.userId}/${uploaded.uploadId}`);
      throw new ApiError(415, "UNSUPPORTED_MEDIA_TYPE", "Profile avatar must be a JPEG, PNG, WebP or GIF image.");
    }
    const user = await this.db.user.findFirst({ where: { id: this.userId, isActive: true }, select: { avatarKey: true } });
    if (!user) throw new ApiError(404, "NOT_FOUND", "User profile not found.");
    const stagingKey = `staging/${this.userId}/${uploaded.uploadId}`;
    const avatarKey = `profile-avatars/${this.userId}/${uploaded.uploadId}`;
    const staged = await this.bucket.get(stagingKey);
    if (!staged) throw new ApiError(404, "NOT_FOUND", "Uploaded avatar was not found.");
    await this.bucket.put(avatarKey, staged.body, {
      httpMetadata: { contentType: uploaded.mimeType, cacheControl: "private, no-store" },
      customMetadata: { ownerId: this.userId, fileName: uploaded.fileName },
    });
    await this.db.user.update({ where: { id: this.userId }, data: { avatarKey } });
    await this.bucket.delete(stagingKey);
    if (user.avatarKey?.startsWith(`profile-avatars/${this.userId}/`)) await this.bucket.delete(user.avatarKey);
    return { avatarKey };
  }

  async downloadUserAvatar(): Promise<Response> {
    const user = await this.db.user.findFirst({ where: { id: this.userId, isActive: true }, select: { avatarKey: true } });
    if (!user?.avatarKey || !user.avatarKey.startsWith(`profile-avatars/${this.userId}/`)) {
      throw new ApiError(404, "NOT_FOUND", "Profile avatar not found.");
    }
    const object = await this.bucket.get(user.avatarKey);
    if (!object || object.customMetadata?.ownerId !== this.userId) throw new ApiError(404, "NOT_FOUND", "Profile avatar not found.");
    return new Response(object.body, { status: 200, headers: {
      "content-type": object.httpMetadata?.contentType || "application/octet-stream",
      "content-length": String(object.size),
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
    } });
  }

  async downloadPeerUserAvatar(targetUserId: string): Promise<Response> {
    if (!/^[0-9a-f-]{36}$/i.test(targetUserId) || targetUserId === this.userId) {
      throw new ApiError(404, "NOT_FOUND", "Profile avatar not found.");
    }
    const target = await this.db.user.findFirst({
      where: {
        id: targetUserId, isActive: true, isBot: false,
        memberships: { some: { leftAt: null, conversation: { members: { some: { userId: this.userId, leftAt: null } } } } },
        blocksMade: { none: { targetUserId: this.userId } },
        blocksReceived: { none: { actorId: this.userId } },
      },
      select: { avatarKey: true },
    });
    if (!target?.avatarKey || !target.avatarKey.startsWith(`profile-avatars/${targetUserId}/`)) throw new ApiError(404, "NOT_FOUND", "Profile avatar not found.");
    const object = await this.bucket.get(target.avatarKey);
    if (!object || object.customMetadata?.ownerId !== targetUserId) throw new ApiError(404, "NOT_FOUND", "Profile avatar not found.");
    return new Response(object.body, { status: 200, headers: {
      "content-type": object.httpMetadata?.contentType || "application/octet-stream",
      "content-length": String(object.size), "cache-control": "private, no-store", "x-content-type-options": "nosniff",
    } });
  }

  async uploadGroupAvatar(conversationId: string, request: Request) {
    const member = await this.db.conversationMember.findFirst({
      where: { conversationId, userId: this.userId, leftAt: null, role: { in: ["OWNER", "ADMIN"] } },
      select: { id: true },
    });
    if (!member) throw new ApiError(403, "FORBIDDEN", "Only group administrators can change the group avatar.");
    const group = await this.db.conversation.findFirst({ where: { id: conversationId, type: "GROUP" }, select: { id: true, avatarKey: true } });
    if (!group) throw new ApiError(404, "NOT_FOUND", "Group not found.");
    const uploaded = await this.upload(request);
    const stagingKey = `staging/${this.userId}/${uploaded.uploadId}`;
    if (!["image/jpeg", "image/png", "image/webp", "image/gif"].includes(uploaded.mimeType)) {
      await this.bucket.delete(stagingKey);
      throw new ApiError(415, "UNSUPPORTED_MEDIA_TYPE", "Group avatar must be a JPEG, PNG, WebP or GIF image.");
    }
    const avatarKey = `group-avatars/${conversationId}/${uploaded.uploadId}`;
    const staged = await this.bucket.get(stagingKey);
    if (!staged) throw new ApiError(404, "NOT_FOUND", "Uploaded avatar was not found.");
    await this.bucket.put(avatarKey, staged.body, {
      httpMetadata: { contentType: uploaded.mimeType, cacheControl: "private, no-store" },
      customMetadata: { ownerId: this.userId, conversationId, fileName: uploaded.fileName },
    });
    await this.bucket.delete(stagingKey);
    await this.db.conversation.update({ where: { id: conversationId }, data: { avatarKey } });
    if (group.avatarKey?.startsWith(`group-avatars/${conversationId}/`)) await this.bucket.delete(group.avatarKey);
    const memberIds = (await this.db.conversationMember.findMany({ where: { conversationId, leftAt: null }, select: { userId: true } })).map((item) => item.userId);
    return { conversationId, avatarKey, memberIds };
  }

  async downloadGroupAvatar(conversationId: string): Promise<Response> {
    const group = await this.db.conversation.findFirst({
      where: { id: conversationId, type: "GROUP", members: { some: { userId: this.userId, leftAt: null } } },
      select: { avatarKey: true },
    });
    if (!group?.avatarKey) throw new ApiError(404, "NOT_FOUND", "Group avatar not found.");
    const object = await this.bucket.get(group.avatarKey);
    if (!object) throw new ApiError(404, "NOT_FOUND", "Group avatar not found.");
    return new Response(object.body, { status: 200, headers: {
      "content-type": object.httpMetadata?.contentType || "application/octet-stream",
      "content-length": String(object.size),
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
    } });
  }

  async prepareMessageAttachment(uploadIdValue: unknown) {
    const uploadId = typeof uploadIdValue === "string" ? uploadIdValue.trim() : "";
    if (!/^[0-9a-f-]{36}$/i.test(uploadId)) throw new ApiError(422, "VALIDATION_FAILED", "Upload details are invalid.");
    const stagingKey = `staging/${this.userId}/${uploadId}`;
    const finalKey = `attachments/${uploadId}`;
    const staged = await this.bucket.head(stagingKey);
    if (!staged) {
      const existing = await this.db.attachment.findFirst({
        where: {
          storageKey: finalKey,
          message: { senderId: this.userId },
        },
        select: { fileName: true, mimeType: true, sizeBytes: true },
      });
      if (existing) return {
        uploadId, stagingKey, storageKey: finalKey, fileName: existing.fileName,
        mimeType: existing.mimeType, sizeBytes: Number(existing.sizeBytes), alreadyCommitted: true,
      };
      throw new ApiError(404, "NOT_FOUND", "Uploaded file not found.");
    }
    if (staged.customMetadata?.ownerId !== this.userId) throw new ApiError(404, "NOT_FOUND", "Uploaded file not found.");
    const mimeType = staged.customMetadata?.mimeType || "";
    const fileName = safeFileName(staged.customMetadata?.fileName || "file");
    const sizeBytes = Number(staged.customMetadata?.sizeBytes || staged.size);
    const extension = fileName.includes(".") ? fileName.slice(fileName.lastIndexOf(".")).toLowerCase() : "";
    const maxBytes = mimeType === "application/octet-stream" ? MAX_ENCRYPTED_FILE_BYTES : MAX_FILE_BYTES;
    if (!isAllowedType(mimeType) || !Number.isSafeInteger(sizeBytes) || sizeBytes < 1 || sizeBytes > maxBytes || BLOCKED_EXTENSIONS.has(extension)) {
      throw new ApiError(422, "VALIDATION_FAILED", "Uploaded file metadata is invalid.");
    }
    const stagedObject = await this.bucket.get(stagingKey);
    if (!stagedObject) throw new ApiError(404, "NOT_FOUND", "Uploaded file not found.");
    await this.bucket.put(finalKey, stagedObject.body, {
      httpMetadata: { contentType: mimeType, cacheControl: "private, no-store" },
      customMetadata: { ownerId: this.userId, fileName, mimeType, sizeBytes: String(sizeBytes) },
    });
    return { uploadId, stagingKey, storageKey: finalKey, fileName, mimeType, sizeBytes, alreadyCommitted: false };
  }

  async prepareForwardAttachments(sourceAttachmentIdsValue: unknown) {
    if (!Array.isArray(sourceAttachmentIdsValue) || sourceAttachmentIdsValue.length < 1 || sourceAttachmentIdsValue.length > 10 ||
      sourceAttachmentIdsValue.some((id) => typeof id !== "string" || !/^[0-9a-f-]{36}$/i.test(id))) {
      throw new ApiError(422, "VALIDATION_FAILED", "Forwarded attachment IDs are invalid.");
    }
    const sourceIds = [...new Set(sourceAttachmentIdsValue as string[])];
    if (sourceIds.length !== sourceAttachmentIdsValue.length) throw new ApiError(422, "VALIDATION_FAILED", "Duplicate attachment IDs are not allowed.");
    const sources = await this.db.attachment.findMany({
      where: {
        id: { in: sourceIds },
        message: {
          deletedAt: null,
          conversation: { members: { some: { userId: this.userId, leftAt: null } } },
        },
      },
      select: { id: true, storageKey: true, fileName: true, mimeType: true, sizeBytes: true, width: true, height: true, durationMs: true },
    });
    if (sources.length !== sourceIds.length) throw new ApiError(403, "FORBIDDEN", "You cannot forward one or more attachments.");
    return sources.map((source) => ({
      storageKey: source.storageKey,
      fileName: source.fileName,
      mimeType: source.mimeType,
      sizeBytes: Number(source.sizeBytes),
      ...(source.width !== null ? { width: source.width } : {}),
      ...(source.height !== null ? { height: source.height } : {}),
      ...(source.durationMs !== null ? { durationMs: source.durationMs } : {}),
    }));
  }

  async rollbackForwardAttachments(_items: Array<{ storageKey: string }>) {
    // Forwarding reuses an existing R2 object; there is nothing to roll back.
  }

  async finalizeMessageAttachment(prepared: { stagingKey: string }) {
    await this.bucket.delete(prepared.stagingKey);
  }

  async rollbackMessageAttachment(prepared: { storageKey: string; stagingKey: string; alreadyCommitted?: boolean }) {
    if (prepared.alreadyCommitted) return;
    await Promise.all([this.bucket.delete(prepared.storageKey), this.bucket.delete(prepared.stagingKey)]);
  }

  async discardUpload(uploadIdValue: string) {
    if (!/^[0-9a-f-]{36}$/i.test(uploadIdValue)) {
      throw new ApiError(422, "VALIDATION_FAILED", "Upload details are invalid.");
    }
    const key = `staging/${this.userId}/${uploadIdValue}`;
    const object = await this.bucket.head(key);
    if (!object || object.customMetadata?.ownerId !== this.userId) {
      return { deleted: false };
    }
    await this.bucket.delete(key);
    return { deleted: true };
  }

  async attach(messageIdValue: string, uploadIdValue: unknown) {
    const messageId = messageIdValue;
    const uploadId = typeof uploadIdValue === "string" ? uploadIdValue.trim() : "";
    if (!/^[0-9a-f-]{36}$/i.test(messageId) || !/^[0-9a-f-]{36}$/i.test(uploadId)) {
      throw new ApiError(422, "VALIDATION_FAILED", "Attachment details are invalid.");
    }
    const message = await this.db.message.findFirst({
      where: { id: messageId, senderId: this.userId, deletedAt: null },
      select: { id: true, conversationId: true, encryptionVersion: true },
    });
    if (!message) throw new ApiError(404, "NOT_FOUND", "Message not found.");
    if (message.encryptionVersion != null) {
      throw new ApiError(409, "E2EE_REQUIRED", "Attachments in encrypted conversations must use encrypted media transport.");
    }
    const member = await this.db.conversationMember.findFirst({
      where: { conversationId: message.conversationId, userId: this.userId, leftAt: null },
      select: { id: true },
    });
    if (!member) throw new ApiError(404, "NOT_FOUND", "Conversation not found.");
    const finalKey = `attachments/${uploadId}`;
    const existing = await this.db.attachment.findFirst({
      where: { storageKey: finalKey, messageId },
      select: { id: true, messageId: true, fileName: true, mimeType: true, sizeBytes: true },
    });
    if (existing) {
      return { id: existing.id, fileName: existing.fileName, mimeType: existing.mimeType, sizeBytes: Number(existing.sizeBytes) };
    }
    const storageKey = `staging/${this.userId}/${uploadId}`;
    const staged = await this.bucket.head(storageKey);
    if (!staged || staged.customMetadata?.ownerId !== this.userId) throw new ApiError(404, "NOT_FOUND", "Uploaded file not found.");
    const mimeType = staged.customMetadata?.mimeType || "";
    const fileName = safeFileName(staged.customMetadata?.fileName || "file");
    const sizeBytes = Number(staged.customMetadata?.sizeBytes || staged.size);
    if (!isAllowedType(mimeType) || !Number.isSafeInteger(sizeBytes) || sizeBytes < 1 || sizeBytes > MAX_FILE_BYTES) {
      throw new ApiError(422, "VALIDATION_FAILED", "Uploaded file metadata is invalid.");
    }
    const stagedObject = await this.bucket.get(storageKey);
    if (!stagedObject) throw new ApiError(404, "NOT_FOUND", "Uploaded file not found.");
    await this.bucket.put(finalKey, stagedObject.body, {
      httpMetadata: { contentType: mimeType, cacheControl: "private, no-store" },
      customMetadata: { ownerId: this.userId, fileName, mimeType, sizeBytes: String(sizeBytes) },
    });
    let attachment;
    try {
      attachment = await this.db.$transaction(async (tx) => {
        const created = await tx.attachment.create({
          data: { messageId, storageKey: finalKey, fileName, mimeType, sizeBytes: BigInt(sizeBytes) },
          select: { id: true, fileName: true, mimeType: true, sizeBytes: true },
        });
        await tx.message.update({
          where: { id: messageId },
          data: { kind: mimeType.startsWith("image/") ? "IMAGE" : "FILE" },
        });
        return created;
      });
    } catch (error) {
      const concurrent = await this.db.attachment.findFirst({
        where: { storageKey: finalKey, messageId },
        select: { id: true, messageId: true, fileName: true, mimeType: true, sizeBytes: true },
      });
      if (concurrent) {
        await this.bucket.delete(storageKey);
        return { id: concurrent.id, fileName: concurrent.fileName, mimeType: concurrent.mimeType, sizeBytes: Number(concurrent.sizeBytes) };
      }
      await this.bucket.delete(finalKey);
      throw error;
    }
    await this.bucket.delete(storageKey);
    return { ...attachment, sizeBytes: Number(attachment.sizeBytes) };
  }

  async download(attachmentId: string): Promise<Response> {
    const attachment = await this.db.attachment.findFirst({
      where: { id: attachmentId },
      select: {
        id: true, storageKey: true, fileName: true, mimeType: true, sizeBytes: true,
        message: { select: { conversationId: true, deletedAt: true } },
      },
    });
    if (!attachment || attachment.message.deletedAt) throw new ApiError(404, "NOT_FOUND", "File not found.");
    const member = await this.db.conversationMember.findFirst({
      where: { conversationId: attachment.message.conversationId, userId: this.userId, leftAt: null },
      select: { id: true },
    });
    if (!member) throw new ApiError(404, "NOT_FOUND", "File not found.");
    const object = await this.bucket.get(attachment.storageKey);
    if (!object) throw new ApiError(404, "NOT_FOUND", "File not found.");
    const headers = new Headers({
      "content-type": attachment.mimeType,
      "content-length": String(object.size),
      "content-disposition": `attachment; filename="download"; filename*=UTF-8''${encodeURIComponent(attachment.fileName)}`,
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
    });
    return new Response(object.body, { status: 200, headers });
  }
}