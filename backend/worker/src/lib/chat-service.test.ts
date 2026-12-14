import { describe, expect, it, vi } from "vitest";
import { ChatService } from "./chat-service";

describe("ChatService block enforcement", () => {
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
