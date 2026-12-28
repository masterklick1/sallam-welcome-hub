import { describe, expect, it, vi } from "vitest";
import { loadBotConversationHistory } from "./bot-history";

describe("loadBotConversationHistory", () => {
  it("includes group participants in recent plaintext context while preserving chronological order", async () => {
    const findMany = vi.fn().mockResolvedValue([
      { senderId: "bot-runtime", text: "Bot's earlier answer" },
      { senderId: "member-b", text: "Another member's question" },
      { senderId: "member-a", text: "First question" },
    ]);
    const db = { message: { findMany } } as never;

    const history = await loadBotConversationHistory(db, "bot-runtime", {
      senderId: "member-a",
      conversationId: "group-123",
      messageId: "current-message",
      text: "Current question",
      createdAt: "2026-12-28T00:00:00.000Z",
    });

    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        conversationId: "group-123",
        id: { not: "current-message" },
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

  it("keeps encrypted conversations outside the history query", async () => {
    const findMany = vi.fn().mockResolvedValue([]);
    await loadBotConversationHistory({ message: { findMany } } as never, "bot-runtime", {
      senderId: "member-a",
      conversationId: "chat-123",
      messageId: "current-message",
      text: "Current question",
      createdAt: "2026-12-28T00:00:00.000Z",
    });
    expect(findMany.mock.calls[0]?.[0]?.where.conversation).toEqual({
      encryptionMode: "PLAINTEXT",
      type: { in: ["DIRECT", "GROUP"] },
    });
  });
});
