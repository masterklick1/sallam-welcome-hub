import type { PrismaClient } from "../generated/prisma/client";
import { ApiError } from "./api-error";

type Db = PrismaClient;
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const cleanString = (value: unknown, max: number) =>
  typeof value === "string" ? value.trim().slice(0, max) : "";

/** The reactions a message can carry; the app offers exactly these. */
export const ALLOWED_REACTIONS = ["❤️", "👍", "😂", "😮", "😢", "🔥"];

export class MessageMutationService {
  constructor(private readonly db: Db, private readonly userId: string) {}

  private async requireOwnedMessage(messageIdValue: unknown) {
    const messageId = cleanString(messageIdValue, 64);
    if (!/^[0-9a-f-]{36}$/i.test(messageId)) {
      throw new ApiError(422, "VALIDATION_FAILED", "Message ID is invalid.");
    }
    const message = await this.db.message.findFirst({
      where: {
        id: messageId,
        senderId: this.userId,
        deletedAt: null,
        conversation: { members: { some: { userId: this.userId, leftAt: null } } },
      },
      select: { id: true, conversationId: true, kind: true, text: true, encryptionVersion: true, createdAt: true, editedAt: true },
    });
    if (!message) throw new ApiError(404, "NOT_FOUND", "Message not found.");
    return message;
  }

  async editMessage(messageIdValue: unknown, value: unknown) {
    if (!isRecord(value) || Object.keys(value).some((key) => key !== "text")) {
      throw new ApiError(422, "VALIDATION_FAILED", "Message update is invalid.");
    }
    const text = typeof value.text === "string" ? value.text.trim() : "";
    if (!text || text.length > 10000) {
      throw new ApiError(422, "VALIDATION_FAILED", "Message text must contain 1–10000 characters.");
    }
    const message = await this.requireOwnedMessage(messageIdValue);
    if (message.encryptionVersion != null) {
      throw new ApiError(409, "E2EE_REQUIRED", "Encrypted messages must be edited through the encrypted client.");
    }
    if (message.kind !== "TEXT") {
      throw new ApiError(422, "VALIDATION_FAILED", "Only text messages can be edited.");
    }
    const updated = await this.db.message.updateMany({
      where: { id: message.id, senderId: this.userId, deletedAt: null },
      data: { text, editedAt: new Date() },
    });
    if (updated.count !== 1) throw new ApiError(409, "CONFLICT", "Message changed. Refresh and try again.");
    return this.db.message.findUnique({
      where: { id: message.id },
      select: { id: true, conversationId: true, senderId: true, kind: true, text: true, editedAt: true, deletedAt: true, createdAt: true, updatedAt: true },
    });
  }

  /** Edits the caption of a bot-authored media message without changing its attachment. */
  async editMessageCaption(messageIdValue: unknown, value: unknown) {
    if (!isRecord(value) || Object.keys(value).some((key) => key !== "caption") ||
        typeof value.caption !== "string" || value.caption.length > 4000) {
      throw new ApiError(422, "VALIDATION_FAILED", "Caption must be a string containing at most 4000 characters.");
    }
    const messageId = cleanString(messageIdValue, 64);
    if (!/^[0-9a-f-]{36}$/i.test(messageId)) {
      throw new ApiError(422, "VALIDATION_FAILED", "Message ID is invalid.");
    }
    const message = await this.db.message.findFirst({
      where: {
        id: messageId,
        senderId: this.userId,
        deletedAt: null,
        encryptionVersion: null,
        kind: { in: ["IMAGE", "VIDEO", "AUDIO", "VOICE", "FILE"] },
        attachments: { some: {} },
        conversation: {
          encryptionMode: "PLAINTEXT",
          members: { some: { userId: this.userId, leftAt: null } },
        },
      },
      select: { id: true, conversationId: true },
    });
    if (!message) throw new ApiError(404, "NOT_FOUND", "Message not found.");

    const caption = value.caption.trim();
    const editedAt = new Date();
    const updated = await this.db.message.updateMany({
      where: {
        id: message.id,
        senderId: this.userId,
        deletedAt: null,
        encryptionVersion: null,
        kind: { in: ["IMAGE", "VIDEO", "AUDIO", "VOICE", "FILE"] },
        attachments: { some: {} },
        conversation: {
          encryptionMode: "PLAINTEXT",
          members: { some: { userId: this.userId, leftAt: null } },
        },
      },
      data: { text: caption || null, editedAt },
    });
    if (updated.count !== 1) throw new ApiError(409, "CONFLICT", "Message changed. Refresh and try again.");
    return this.db.message.findUnique({
      where: { id: message.id },
      select: { id: true, conversationId: true, senderId: true, kind: true, text: true, editedAt: true, deletedAt: true, createdAt: true, updatedAt: true },
    });
  }

  async deleteMessage(messageIdValue: unknown) {
    const message = await this.requireOwnedMessage(messageIdValue);
    const deletedAt = new Date();
    const deleted = await this.db.message.updateMany({
      where: { id: message.id, senderId: this.userId, deletedAt: null },
      data: { deletedAt, text: null },
    });
    if (deleted.count !== 1) throw new ApiError(409, "CONFLICT", "Message changed. Refresh and try again.");
    if (message.encryptionVersion != null) {
      await this.db.e2EEEnvelope.deleteMany({ where: { messageId: message.id } });
    }
    return {
      id: message.id,
      conversationId: message.conversationId,
      senderId: this.userId,
      deletedAt: deletedAt.toISOString(),
    };
  }

  /** Any member of the conversation may react to or hide a message, not only its sender. */
  private async requireVisibleMessage(messageIdValue: unknown) {
    const messageId = cleanString(messageIdValue, 64);
    if (!/^[0-9a-f-]{36}$/i.test(messageId)) {
      throw new ApiError(422, "VALIDATION_FAILED", "Message ID is invalid.");
    }
    const message = await this.db.message.findFirst({
      where: {
        id: messageId,
        conversation: { members: { some: { userId: this.userId, leftAt: null } } },
      },
      select: { id: true, conversationId: true, deletedAt: true },
    });
    if (!message) throw new ApiError(404, "NOT_FOUND", "Message not found.");
    return message;
  }

  /** Sets this person's one reaction on a message; `emoji: null` removes it. */
  async setReaction(messageIdValue: unknown, value: unknown) {
    if (!isRecord(value) || Object.keys(value).some((key) => key !== "emoji")) {
      throw new ApiError(422, "VALIDATION_FAILED", "Reaction is invalid.");
    }
    const emoji = value.emoji === null ? null : value.emoji;
    if (emoji !== null && (typeof emoji !== "string" || !ALLOWED_REACTIONS.includes(emoji))) {
      throw new ApiError(422, "VALIDATION_FAILED", "Reaction is not supported.");
    }
    const message = await this.requireVisibleMessage(messageIdValue);
    if (message.deletedAt) throw new ApiError(404, "NOT_FOUND", "Message not found.");
    if (emoji === null) {
      await this.db.messageReaction.deleteMany({ where: { messageId: message.id, userId: this.userId } });
    } else {
      await this.db.messageReaction.upsert({
        where: { messageId_userId: { messageId: message.id, userId: this.userId } },
        create: { messageId: message.id, userId: this.userId, emoji },
        update: { emoji },
      });
    }
    return { id: message.id, conversationId: message.conversationId, userId: this.userId, emoji };
  }

  /** "Delete for me": hides the message for this person only. */
  async hideMessage(messageIdValue: unknown) {
    const message = await this.requireVisibleMessage(messageIdValue);
    await this.db.messageHidden.upsert({
      where: { messageId_userId: { messageId: message.id, userId: this.userId } },
      create: { messageId: message.id, userId: this.userId },
      update: {},
    });
    return { id: message.id, conversationId: message.conversationId, hidden: true };
  }
}
