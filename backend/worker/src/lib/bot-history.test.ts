import { describe, expect, it, vi } from "vitest";
import { loadBotConversationHistory } from "./bot-history";

const joinedAt = new Date("2026-12-27T00:00:00.000Z");
const incoming = {
  senderId: "member-a",
  conversationId: "group-123",
  messageId: "current-message",
  text: "Current question",
  createdAt: "2026-12-28T00:00:00.000Z",
};

describe("loadBotConversationHistory", () => {
  it("includes group participants in recent plaintext context after the bot joined", async () => {
    const findMany = vi.fn().mockResolvedValue([
      { senderId: "bot-runtime", text: "Bot's earlier answer" },
      { senderId: "member-b", text: "Another member's question" },
      { senderId: "member-a", text: "First question" },
    ]);
    const findMembership = vi.fn().mockResolvedValue({ joinedAt });
    const db = { message: { findMany }, conversationMember: { findFirst: findMembership } } as never;

    const history = await loadBotConversationHistory(db, "bot-runtime", incoming);

    expect(findMembership).toHaveBeenCalledWith({
      where: { conversationId: "group-123", userId: "bot-runtime", leftAt: null },
      select: { joinedAt: true },
    });
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        conversationId: "group-123",
        id: { not: "current-message" },
        createdAt: {
          gte: joinedAt,
          lte: new Date(incoming.createdAt),
        },
        conversation: {
          encryptionMode: "PLAINTEXT",
          type: { in: ["DIRECT", "GROUP"] },
        },
      }),
      take: 10,
    }));
    expect(findMany.mock.calls[0]?.[0]?.where).not.toHaveProperty("senderId");
    expect(history).toEqual([
      { role: "user", content: "First question" },
      { role: "user", content: "Another member's question" },
      { role: "assistant", content: "Bot's earlier answer" },
    ]);
  });

  it("returns no history when the bot is no longer a member", async () => {
    const findMany = vi.fn();
    const findMembership = vi.fn().mockResolvedValue(null);
    const db = { message: { findMany }, conversationMember: { findFirst: findMembership } } as never;
    expect(await loadBotConversationHistory(db, "bot-runtime", incoming)).toEqual([]);
    expect(findMany).not.toHaveBeenCalled();
  });

  it("keeps encrypted conversations outside the history query", async () => {
    const findMany = vi.fn().mockResolvedValue([]);
    const db = {
      message: { findMany },
      conversationMember: { findFirst: vi.fn().mockResolvedValue({ joinedAt }) },
    } as never;
    await loadBotConversationHistory(db, "bot-runtime", incoming);
    expect(findMany.mock.calls[0]?.[0]?.where.conversation).toEqual({
      encryptionMode: "PLAINTEXT",
      type: { in: ["DIRECT", "GROUP"] },
    });
  });
});
