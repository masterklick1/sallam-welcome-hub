import type { PrismaClient } from "../generated/prisma/client";
import { ApiError } from "./api-error";

type Db = PrismaClient;
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const cleanString = (value: unknown, max: number) =>
  typeof value === "string" ? value.trim().slice(0, max) : "";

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
      select: { id: true, conversationId: true, kind: true, text: true, createdAt: true, editedAt: true },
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

  async deleteMessage(messageIdValue: unknown) {
    const message = await this.requireOwnedMessage(messageIdValue);
    const deletedAt = new Date();
    const deleted = await this.db.message.updateMany({
      where: { id: message.id, senderId: this.userId, deletedAt: null },
      data: { deletedAt, text: null },
    });
    if (deleted.count !== 1) throw new ApiError(409, "CONFLICT", "Message changed. Refresh and try again.");
    return {
      id: message.id,
      conversationId: message.conversationId,
      senderId: this.userId,
      deletedAt: deletedAt.toISOString(),
    };
  }
}
