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
});
