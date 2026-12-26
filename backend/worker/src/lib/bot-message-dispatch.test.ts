import { describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "../generated/prisma/client";
import { createBotMessageDispatcher } from "./bot-message-dispatch";

const input = {
  senderId: "human-user-id",
  conversationId: "conversation-id",
  messageId: "message-id",
  text: "Hello bot",
  createdAt: "2026-12-26T09:00:00.000Z",
};

function setup(options: { sender?: boolean; conversation?: boolean; bots?: Array<{ id: string; ownerUserId: string; runtimeUserId: string | null }> } = {}) {
  const userFindFirst = vi.fn().mockResolvedValue(options.sender === false ? null : { id: input.senderId });
  const conversationFindFirst = vi.fn().mockResolvedValue(options.conversation === false ? null : {
    members: [{ userId: input.senderId }, { userId: "bot-runtime-id" }],
  });
  const botFindMany = vi.fn().mockResolvedValue(options.bots ?? [
    { id: "bot-id", ownerUserId: "bot-owner-id", runtimeUserId: "bot-runtime-id" },
  ]);
  const db = {
    user: { findFirst: userFindFirst },
    conversation: { findFirst: conversationFindFirst },
    bot: { findMany: botFindMany },
  } as unknown as PrismaClient;
  const createUpdate = vi.fn().mockResolvedValue({ webhook: true });
  const deliverWebhook = vi.fn().mockResolvedValue(undefined);
  const createService = vi.fn(() => ({ createUpdate, deliverWebhook }));
  return { db, userFindFirst, conversationFindFirst, botFindMany, createUpdate, deliverWebhook, createService };
}

describe("createBotMessageDispatcher", () => {
  it("creates an ordered bot update and starts webhook delivery when configured", async () => {
    const state = setup();
    const dispatch = createBotMessageDispatcher(state.db, true, state.createService);

    await dispatch(input);

    expect(state.userFindFirst).toHaveBeenCalledWith({
      where: { id: input.senderId, isActive: true, isBot: false },
      select: { id: true },
    });
    expect(state.conversationFindFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        id: input.conversationId,
        type: { in: ["DIRECT", "GROUP"] },
        members: { some: { userId: input.senderId, leftAt: null } },
      }),
    }));
    expect(state.botFindMany).toHaveBeenCalledWith({
      where: { runtimeUserId: { in: [input.senderId, "bot-runtime-id"] }, isActive: true },
      select: { id: true, ownerUserId: true, runtimeUserId: true },
    });
    expect(state.createService).toHaveBeenCalledWith(state.db, "bot-owner-id");
    expect(state.createUpdate).toHaveBeenCalledWith("bot-id", {
      chat_id: input.conversationId,
      text: input.text,
      message_id: input.messageId,
      from_user_id: input.senderId,
      created_at: input.createdAt,
    }, "message");
    expect(state.deliverWebhook).not.toHaveBeenCalled();
  });

  it("does not query or dispatch when the runtime is disabled", async () => {
    const state = setup();
    const targets = await createBotMessageDispatcher(state.db, false, state.createService)(input);
    expect(targets).toEqual([]);
    expect(state.userFindFirst).not.toHaveBeenCalled();
    expect(state.createUpdate).not.toHaveBeenCalled();
  });

  it("ignores inactive or bot-authored senders and conversations without a valid member context", async () => {
    const inactive = setup({ sender: false });
    expect(await createBotMessageDispatcher(inactive.db, true, inactive.createService)(input)).toEqual([]);
    expect(inactive.conversationFindFirst).not.toHaveBeenCalled();

    const missingConversation = setup({ conversation: false });
    expect(await createBotMessageDispatcher(missingConversation.db, true, missingConversation.createService)(input)).toEqual([]);
    expect(missingConversation.botFindMany).not.toHaveBeenCalled();
    expect(missingConversation.createUpdate).not.toHaveBeenCalled();
  });

  it("does not invoke webhook delivery for bots configured for polling only", async () => {
    const state = setup();
    state.createUpdate.mockResolvedValue({ webhook: false });
    const targets = await createBotMessageDispatcher(state.db, true, state.createService)(input);
    expect(state.createUpdate).toHaveBeenCalledOnce();
    expect(targets).toEqual([]);
  });

  it("ignores blank and oversized messages", async () => {
    const state = setup();
    const dispatch = createBotMessageDispatcher(state.db, true, state.createService);
    await dispatch({ ...input, text: "   " });
    await dispatch({ ...input, text: "x".repeat(4001) });
    expect(state.userFindFirst).not.toHaveBeenCalled();
  });

  it("returns webhook targets without executing network delivery in the dispatch path", async () => {
    const state = setup();
    const targets = await createBotMessageDispatcher(state.db, true, state.createService)(input);
    expect(targets).toEqual([{ botId: "bot-id", ownerUserId: "bot-owner-id" }]);
    expect(state.deliverWebhook).not.toHaveBeenCalled();
  });
});
