import { describe, expect, it, vi } from "vitest";
import { MessageMutationService } from "./message-mutation-service";

const ownedMessage = {
  id: "123e4567-e89b-12d3-a456-426614174000",
  conversationId: "223e4567-e89b-12d3-a456-426614174000",
  kind: "TEXT",
  text: "Before",
  createdAt: new Date("2026-12-15T10:00:00.000Z"),
  editedAt: null,
};

describe("MessageMutationService", () => {
  it("edits only the sender's active text message", async () => {
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const updated = { ...ownedMessage, text: "After", editedAt: new Date() };
    const db = {
      message: {
        findFirst: vi.fn().mockResolvedValue(ownedMessage),
        updateMany,
        findUnique: vi.fn().mockResolvedValue(updated),
      },
    };
    const service = new MessageMutationService(db as never, "sender-id");

    await expect(service.editMessage(ownedMessage.id, { text: "After" })).resolves.toEqual(updated);
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: ownedMessage.id, senderId: "sender-id", deletedAt: null },
      data: { text: "After", editedAt: expect.any(Date) },
    });
  });

  it("edits the caption of the sender's active plaintext media message", async () => {
    const mediaMessage = { ...ownedMessage, kind: "IMAGE" };
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const updated = { ...mediaMessage, text: "Updated caption", editedAt: new Date() };
    const db = {
      message: {
        findFirst: vi.fn().mockResolvedValue({ id: mediaMessage.id, conversationId: mediaMessage.conversationId }),
        updateMany,
        findUnique: vi.fn().mockResolvedValue(updated),
      },
    };
    const service = new MessageMutationService(db as never, "sender-id");

    await expect(service.editMessageCaption(mediaMessage.id, { caption: " Updated caption " })).resolves.toEqual(updated);
    expect(db.message.findFirst).toHaveBeenCalledWith({
      where: {
        id: mediaMessage.id,
        senderId: "sender-id",
        deletedAt: null,
        encryptionVersion: null,
        kind: { in: ["IMAGE", "VIDEO", "AUDIO", "VOICE", "FILE"] },
        attachments: { some: {} },
        conversation: {
          encryptionMode: "PLAINTEXT",
          members: { some: { userId: "sender-id", leftAt: null } },
        },
      },
      select: { id: true, conversationId: true },
    });
    expect(updateMany).toHaveBeenCalledWith({
      where: {
        id: mediaMessage.id,
        senderId: "sender-id",
        deletedAt: null,
        encryptionVersion: null,
        kind: { in: ["IMAGE", "VIDEO", "AUDIO", "VOICE", "FILE"] },
        attachments: { some: {} },
        conversation: {
          encryptionMode: "PLAINTEXT",
          members: { some: { userId: "sender-id", leftAt: null } },
        },
      },
      data: { text: "Updated caption", editedAt: expect.any(Date) },
    });
  });

  it("allows clearing a media caption and rejects invalid edits", async () => {
    const mediaMessage = { ...ownedMessage, kind: "VIDEO" };
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const db = {
      message: {
        findFirst: vi.fn().mockResolvedValue({ id: mediaMessage.id, conversationId: mediaMessage.conversationId }),
        updateMany,
        findUnique: vi.fn().mockResolvedValue({ ...mediaMessage, text: null }),
      },
    };
    const service = new MessageMutationService(db as never, "sender-id");

    await expect(service.editMessageCaption(mediaMessage.id, { caption: "" })).resolves.toMatchObject({ text: null });
    await expect(service.editMessageCaption(mediaMessage.id, { caption: "x".repeat(4001) }))
      .rejects.toMatchObject({ status: 422, code: "VALIDATION_FAILED" });
    await expect(service.editMessageCaption(mediaMessage.id, { caption: "ok", reply_markup: {} }))
      .rejects.toMatchObject({ status: 422, code: "VALIDATION_FAILED" });
    expect(updateMany).toHaveBeenCalledTimes(1);
  });

  it("does not edit captions when the message is not an owned plaintext media message with an attachment", async () => {
    const findFirst = vi.fn().mockResolvedValue(null);
    const updateMany = vi.fn();
    const service = new MessageMutationService({ message: { findFirst, updateMany } } as never, "sender-id");

    await expect(service.editMessageCaption(ownedMessage.id, { caption: "Nope" }))
      .rejects.toMatchObject({ status: 404, code: "NOT_FOUND" });
    expect(updateMany).not.toHaveBeenCalled();
  });
  it("does not allow editing another user's message", async () => {
    const db = { message: { findFirst: vi.fn().mockResolvedValue(null) } };
    const service = new MessageMutationService(db as never, "not-the-sender");

    await expect(service.editMessage(ownedMessage.id, { text: "Nope" }))
      .rejects.toMatchObject({ status: 404, code: "NOT_FOUND" });
  });

  it("does not allow editing non-text messages", async () => {
    const db = {
      message: {
        findFirst: vi.fn().mockResolvedValue({ ...ownedMessage, kind: "IMAGE" }),
        updateMany: vi.fn(),
      },
    };
    const service = new MessageMutationService(db as never, "sender-id");

    await expect(service.editMessage(ownedMessage.id, { text: "Nope" }))
      .rejects.toMatchObject({ status: 422, code: "VALIDATION_FAILED" });
    expect(db.message.updateMany).not.toHaveBeenCalled();
  });

  it("soft-deletes the sender's message without deleting its record", async () => {
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const db = {
      message: {
        findFirst: vi.fn().mockResolvedValue(ownedMessage),
        updateMany,
      },
    };
    const service = new MessageMutationService(db as never, "sender-id");

    const result = await service.deleteMessage(ownedMessage.id);

    expect(result).toMatchObject({
      id: ownedMessage.id,
      conversationId: ownedMessage.conversationId,
      senderId: "sender-id",
    });
    expect(result.deletedAt).toEqual(expect.any(String));
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: ownedMessage.id, senderId: "sender-id", deletedAt: null },
      data: { deletedAt: expect.any(Date), text: null },
    });
  });

  it("rejects invalid message IDs before querying the database", async () => {
    const findFirst = vi.fn();
    const service = new MessageMutationService({ message: { findFirst } } as never, "sender-id");

    await expect(service.deleteMessage("not-an-id"))
      .rejects.toMatchObject({ status: 422, code: "VALIDATION_FAILED" });
    expect(findFirst).not.toHaveBeenCalled();
  });

  it("lets any member set one reaction and replaces the earlier one", async () => {
    const upsert = vi.fn().mockResolvedValue({});
    const db = {
      message: { findFirst: vi.fn().mockResolvedValue({ id: ownedMessage.id, conversationId: ownedMessage.conversationId, deletedAt: null }) },
      messageReaction: { upsert, deleteMany: vi.fn() },
    };
    const service = new MessageMutationService(db as never, "reader-id");

    await expect(service.setReaction(ownedMessage.id, { emoji: "🔥" })).resolves.toEqual({
      id: ownedMessage.id, conversationId: ownedMessage.conversationId, userId: "reader-id", emoji: "🔥",
    });
    expect(upsert).toHaveBeenCalledWith({
      where: { messageId_userId: { messageId: ownedMessage.id, userId: "reader-id" } },
      create: { messageId: ownedMessage.id, userId: "reader-id", emoji: "🔥" },
      update: { emoji: "🔥" },
    });
    expect(db.message.findFirst.mock.calls[0]![0].where).toEqual({
      id: ownedMessage.id,
      conversation: { members: { some: { userId: "reader-id", leftAt: null } } },
    });
  });

  it("removes the reaction when emoji is null", async () => {
    const deleteMany = vi.fn().mockResolvedValue({ count: 1 });
    const db = {
      message: { findFirst: vi.fn().mockResolvedValue({ id: ownedMessage.id, conversationId: ownedMessage.conversationId, deletedAt: null }) },
      messageReaction: { upsert: vi.fn(), deleteMany },
    };
    const service = new MessageMutationService(db as never, "reader-id");

    await service.setReaction(ownedMessage.id, { emoji: null });
    expect(deleteMany).toHaveBeenCalledWith({ where: { messageId: ownedMessage.id, userId: "reader-id" } });
    expect(db.messageReaction.upsert).not.toHaveBeenCalled();
  });

  it("rejects reactions outside the allowed set, on deleted messages and from non-members", async () => {
    const findFirst = vi.fn().mockResolvedValue({ id: ownedMessage.id, conversationId: ownedMessage.conversationId, deletedAt: new Date() });
    const service = new MessageMutationService({ message: { findFirst }, messageReaction: { upsert: vi.fn() } } as never, "reader-id");

    await expect(service.setReaction(ownedMessage.id, { emoji: "💩" })).rejects.toMatchObject({ status: 422 });
    await expect(service.setReaction(ownedMessage.id, { emoji: "👍" })).rejects.toMatchObject({ status: 404 });
    findFirst.mockResolvedValue(null);
    await expect(service.setReaction(ownedMessage.id, { emoji: "👍" })).rejects.toMatchObject({ status: 404 });
  });

  it("hides a message only for the person who asked and leaves the message itself alone", async () => {
    const upsert = vi.fn().mockResolvedValue({});
    const updateMany = vi.fn();
    const db = {
      message: { findFirst: vi.fn().mockResolvedValue({ id: ownedMessage.id, conversationId: ownedMessage.conversationId, deletedAt: null }), updateMany },
      messageHidden: { upsert },
    };
    const service = new MessageMutationService(db as never, "reader-id");

    await expect(service.hideMessage(ownedMessage.id)).resolves.toEqual({
      id: ownedMessage.id, conversationId: ownedMessage.conversationId, hidden: true,
    });
    expect(upsert).toHaveBeenCalledWith({
      where: { messageId_userId: { messageId: ownedMessage.id, userId: "reader-id" } },
      create: { messageId: ownedMessage.id, userId: "reader-id" },
      update: {},
    });
    expect(updateMany).not.toHaveBeenCalled();
  });
});
