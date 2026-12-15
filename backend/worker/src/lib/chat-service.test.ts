import { describe, expect, it, vi } from "vitest";
import { ChatService } from "./chat-service";

describe("ChatService block enforcement", () => {
  it("returns the complete original message for an idempotent retry", async () => {
    const original = {
      id: "message-1",
      conversationId: "conversation-id",
      senderId: "current-user",
      kind: "TEXT",
      text: "Hello",
      createdAt: new Date("2026-12-14T12:00:00.000Z"),
    };
    const db = {
      conversationMember: { findFirst: vi.fn().mockResolvedValue({ id: "membership", role: "MEMBER" }) },
      conversation: { findFirst: vi.fn().mockResolvedValue(null) },
      message: { findUnique: vi.fn().mockResolvedValue(original) },
      userBlock: { findFirst: vi.fn() },
    };
    const service = new ChatService(db as never, "current-user");

    await expect(service.sendMessage({
      conversationId: "conversation-id",
      clientMessageId: "client-message-123",
      text: "Hello",
      kind: "TEXT",
    })).resolves.toEqual({ ...original, duplicate: true });
  });

  it("excludes users blocked in either direction from search", async () => {
    const findMany = vi.fn().mockResolvedValue([]);
    const db = { user: { findMany } };
    const service = new ChatService(db as never, "current-user");

    await service.searchUsers("alice");

    const where = findMany.mock.calls[0]![0].where;
    expect(where.NOT.OR).toEqual([
      { blocksReceived: { some: { actorId: "current-user" } } },
      { blocksMade: { some: { targetUserId: "current-user" } } },
    ]);
  });


  it("matches SALLAM numbers when the user omits the leading plus sign", async () => {
    const findMany = vi.fn().mockResolvedValue([]);
    const db = { user: { findMany } };
    const service = new ChatService(db as never, "current-user");

    await service.searchUsers("999 100 000 000");

    const where = findMany.mock.calls[0]![0].where;
    expect(where.OR).toContainEqual({
      sallamGoNumber: { contains: "+999100000000", mode: "insensitive" },
    });
  });

  it("hides contacts when either participant has blocked the other", async () => {
    const findMany = vi.fn().mockResolvedValue([]);
    const db = { contact: { findMany } };
    const service = new ChatService(db as never, "current-user");

    await service.listContacts();

    const where = findMany.mock.calls[0]![0].where;
    expect(where.target.NOT.OR).toEqual([
      { blocksReceived: { some: { actorId: "current-user" } } },
      { blocksMade: { some: { targetUserId: "current-user" } } },
    ]);
  });

  it("rejects messages in an existing direct conversation after a block", async () => {
    const memberFindFirst = vi.fn().mockResolvedValue({ id: "membership", role: "MEMBER" });
    const conversationFindFirst = vi.fn().mockResolvedValue({
      members: [{ userId: "other-user" }],
    });
    const blockFindFirst = vi.fn().mockResolvedValue({ id: "block" });
    const messageFindUnique = vi.fn();
    const db = {
      conversationMember: { findFirst: memberFindFirst },
      conversation: { findFirst: conversationFindFirst },
      userBlock: { findFirst: blockFindFirst },
      message: { findUnique: messageFindUnique },
    };
    const service = new ChatService(db as never, "current-user");

    await expect(service.sendMessage({
      conversationId: "conversation-id",
      clientMessageId: "client-message-123",
      text: "Hello",
      kind: "TEXT",
    })).rejects.toMatchObject({ status: 403 });

    expect(blockFindFirst).toHaveBeenCalled();
    expect(messageFindUnique).not.toHaveBeenCalled();
  });
});
