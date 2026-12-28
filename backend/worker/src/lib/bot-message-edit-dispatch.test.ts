import { describe, expect, it, vi } from "vitest";
import { createBotMessageEditDispatcher } from "./bot-message-edit-dispatch";

const input = {
  senderId: "human-user",
  conversationId: "conversation-1",
  messageId: "message-1",
  text: "Updated message text",
  createdAt: "2026-12-28T08:00:00.000Z",
  editedAt: "2026-12-28T08:10:00.000Z",
};

function makeDb(conversation: unknown = {
  members: [{ userId: input.senderId }, { userId: "bot-user" }],
}) {
  return {
    user: { findFirst: vi.fn().mockResolvedValue({ id: input.senderId }) },
    conversation: { findFirst: vi.fn().mockResolvedValue(conversation) },
    bot: {
      findMany: vi.fn().mockResolvedValue([{
        id: "bot-1",
        ownerUserId: "bot-owner",
        runtimeUserId: "bot-user",
      }]),
    },
  };
}

describe("Bot message edit dispatcher", () => {
  it("queues edited_message for active bot members and triggers webhook delivery", async () => {
    const db = makeDb();
    const service = {
      createUpdate: vi.fn().mockResolvedValue({ webhook: true }),
      deliverWebhook: vi.fn().mockResolvedValue(true),
    };
    const createService = vi.fn(() => service);

    await createBotMessageEditDispatcher(db as never, true, createService as never)(input);

    expect(createService).toHaveBeenCalledWith(db, "bot-owner");
    expect(service.createUpdate).toHaveBeenCalledWith("bot-1", {
      chat_id: input.conversationId,
      text: input.text,
      message_id: input.messageId,
      from_user_id: input.senderId,
      created_at: input.createdAt,
      edited_at: input.editedAt,
    }, "edited_message");
    expect(service.deliverWebhook).toHaveBeenCalledWith("bot-1");
  });

  it("does not dispatch edits from encrypted conversations", async () => {
    const db = makeDb(null);
    const createService = vi.fn();

    await createBotMessageEditDispatcher(db, true, createService as never)(input);

    expect(db.conversation.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ encryptionMode: "PLAINTEXT" }),
    }));
    expect(db.bot.findMany).not.toHaveBeenCalled();
    expect(createService).not.toHaveBeenCalled();
  });

  it("does nothing when bot runtime is disabled", async () => {
    const db = makeDb();
    const createService = vi.fn();

    await createBotMessageEditDispatcher(db as never, false, createService as never)(input);

    expect(db.user.findFirst).not.toHaveBeenCalled();
    expect(db.conversation.findFirst).not.toHaveBeenCalled();
    expect(db.bot.findMany).not.toHaveBeenCalled();
    expect(createService).not.toHaveBeenCalled();
  });
});
