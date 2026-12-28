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

function setup(options: { sender?: boolean; conversation?: boolean; conversationType?: "DIRECT" | "GROUP"; encryptionMode?: "PLAINTEXT" | "E2EE"; bots?: Array<{ id: string; ownerUserId: string; runtimeUserId: string | null; username?: string; autoReplyEnabled?: boolean; instructions?: string; welcomeMessage?: string }> } = {}) {
  const userFindFirst = vi.fn().mockResolvedValue(options.sender === false ? null : { id: input.senderId });
  const conversationFindFirst = vi.fn().mockResolvedValue(options.conversation === false ? null : {
    type: options.conversationType ?? "DIRECT",
    encryptionMode: options.encryptionMode ?? "PLAINTEXT",
    members: [{ userId: input.senderId }, { userId: "bot-runtime-id" }],
  });
  const botFindMany = vi.fn().mockResolvedValue(options.bots ?? [
    { id: "bot-id", ownerUserId: "bot-owner-id", runtimeUserId: "bot-runtime-id", username: "sallam_helper", autoReplyEnabled: true, instructions: "Be concise", welcomeMessage: "Hello" },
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
  it("creates an ordered bot update and delivers its configured webhook", async () => {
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
      select: { id: true, ownerUserId: true, runtimeUserId: true, username: true, autoReplyEnabled: true, instructions: true, welcomeMessage: true },
    });
    expect(state.createService).toHaveBeenCalledWith(state.db, "bot-owner-id");
    expect(state.createUpdate).toHaveBeenCalledWith("bot-id", {
      chat_id: input.conversationId,
      text: input.text,
      message_id: input.messageId,
      from_user_id: input.senderId,
      created_at: input.createdAt,
    }, "message");
    expect(state.deliverWebhook).toHaveBeenCalledWith("bot-id");
  });

  it("does not query or dispatch when the runtime is disabled", async () => {
    const state = setup();
    await createBotMessageDispatcher(state.db, false, state.createService)(input);
    expect(state.userFindFirst).not.toHaveBeenCalled();
    expect(state.createUpdate).not.toHaveBeenCalled();
  });

  it("ignores inactive or bot-authored senders and conversations without a valid member context", async () => {
    const inactive = setup({ sender: false });
    await createBotMessageDispatcher(inactive.db, true, inactive.createService)(input);
    expect(inactive.conversationFindFirst).not.toHaveBeenCalled();

    const missingConversation = setup({ conversation: false });
    await createBotMessageDispatcher(missingConversation.db, true, missingConversation.createService)(input);
    expect(missingConversation.botFindMany).not.toHaveBeenCalled();
    expect(missingConversation.createUpdate).not.toHaveBeenCalled();
  });

  it("does not invoke webhook delivery for bots configured for polling only", async () => {
    const state = setup();
    state.createUpdate.mockResolvedValue({ webhook: false });
    await createBotMessageDispatcher(state.db, true, state.createService)(input);
    expect(state.createUpdate).toHaveBeenCalledOnce();
    expect(state.deliverWebhook).not.toHaveBeenCalled();
  });

  it("ignores blank and oversized messages", async () => {
    const state = setup();
    const dispatch = createBotMessageDispatcher(state.db, true, state.createService);
    await dispatch({ ...input, text: "   " });
    await dispatch({ ...input, text: "x".repeat(4001) });
    expect(state.userFindFirst).not.toHaveBeenCalled();
  });

  it("runs opted-in auto replies in plaintext direct chats and keeps groups mention-only", async () => {
    const state = setup();
    const autoReply = vi.fn().mockResolvedValue(undefined);
    await createBotMessageDispatcher(state.db, true, state.createService, autoReply)(input);
    expect(autoReply).toHaveBeenCalledWith({
      id: "bot-id",
      runtimeUserId: "bot-runtime-id",
      username: "sallam_helper",
      autoReplyEnabled: true,
      instructions: "Be concise",
      welcomeMessage: "Hello",
    }, input);

    const group = setup({ conversationType: "GROUP" });
    const groupReply = vi.fn();
    await createBotMessageDispatcher(group.db, true, group.createService, groupReply)(input);
    expect(groupReply).not.toHaveBeenCalled();

    const encrypted = setup({ encryptionMode: "E2EE" });
    const encryptedReply = vi.fn();
    await createBotMessageDispatcher(encrypted.db, true, encrypted.createService, encryptedReply)(input);
    expect(encryptedReply).not.toHaveBeenCalled();
  });

  it("replies in a plaintext group only when the bot is explicitly mentioned", async () => {
    const state = setup({ conversationType: "GROUP" });
    const autoReply = vi.fn().mockResolvedValue(undefined);
    const mentioned = { ...input, text: "Hey @sallam_helper, can you summarize this?" };

    await createBotMessageDispatcher(state.db, true, state.createService, autoReply)(mentioned);

    expect(autoReply).toHaveBeenCalledWith(expect.objectContaining({
      id: "bot-id",
      username: "sallam_helper",
    }), { ...mentioned, text: "Hey , can you summarize this?" });
    expect(state.createUpdate).toHaveBeenCalledOnce();
  });

  it("does not reply to a partial username match or a mention-only group message", async () => {
    const partial = setup({ conversationType: "GROUP" });
    const partialReply = vi.fn();
    await createBotMessageDispatcher(partial.db, true, partial.createService, partialReply)({
      ...input, text: "Hello @sallam_helper2",
    });
    expect(partialReply).not.toHaveBeenCalled();

    const mentionOnly = setup({ conversationType: "GROUP" });
    const mentionOnlyReply = vi.fn();
    await createBotMessageDispatcher(mentionOnly.db, true, mentionOnly.createService, mentionOnlyReply)({
      ...input, text: "@sallam_helper",
    });
    expect(mentionOnlyReply).not.toHaveBeenCalled();
  });

  it("does not auto-reply when the bot owner has not enabled it", async () => {
    const state = setup({ bots: [{
      id: "bot-id", ownerUserId: "bot-owner-id", runtimeUserId: "bot-runtime-id",
      username: "sallam_helper", autoReplyEnabled: false, instructions: "", welcomeMessage: "",
    }] });
    const autoReply = vi.fn();
    await createBotMessageDispatcher(state.db, true, state.createService, autoReply)(input);
    expect(autoReply).not.toHaveBeenCalled();
  });

  it("does not process bot-authored messages, preventing auto-reply loops", async () => {
    const state = setup({ sender: false });
    await createBotMessageDispatcher(state.db, true, state.createService, vi.fn())({
      ...input,
      senderId: "bot-runtime-id",
    });
    expect(state.userFindFirst).toHaveBeenCalledWith({
      where: { id: "bot-runtime-id", isActive: true, isBot: false },
      select: { id: true },
    });
    expect(state.conversationFindFirst).not.toHaveBeenCalled();
    expect(state.botFindMany).not.toHaveBeenCalled();
    expect(state.createUpdate).not.toHaveBeenCalled();
  });

  it("continues the in-app AI reply when external webhook delivery fails", async () => {
    const state = setup();
    state.deliverWebhook.mockRejectedValue(new Error("webhook endpoint unavailable"));
    const autoReply = vi.fn().mockResolvedValue(undefined);

    await expect(
      createBotMessageDispatcher(state.db, true, state.createService, autoReply)(input),
    ).resolves.toBeUndefined();

    expect(state.deliverWebhook).toHaveBeenCalledWith("bot-id");
    expect(autoReply).toHaveBeenCalledOnce();
  });

  it("keeps bot update delivery when AI generation fails", async () => {
    const state = setup();
    const autoReply = vi.fn().mockRejectedValue(new Error("AI unavailable"));

    await expect(
      createBotMessageDispatcher(state.db, true, state.createService, autoReply)(input),
    ).resolves.toBeUndefined();

    expect(state.createUpdate).toHaveBeenCalledOnce();
    expect(state.deliverWebhook).toHaveBeenCalledWith("bot-id");
    expect(autoReply).toHaveBeenCalledOnce();
  });

  it("keeps bot update delivery when AI generation times out", async () => {
    const state = setup();
    const autoReply = vi.fn().mockImplementation(
      () => new Promise<void>((_, reject) => setTimeout(() => reject(new Error("timeout")), 5)),
    );

    await expect(
      createBotMessageDispatcher(state.db, true, state.createService, autoReply)(input),
    ).resolves.toBeUndefined();

    expect(state.createUpdate).toHaveBeenCalledOnce();
    expect(state.deliverWebhook).toHaveBeenCalledWith("bot-id");
  });

  it("keeps normal bot update delivery when AI generation fails", async () => {
    const state = setup();
    const autoReply = vi.fn().mockRejectedValue(new Error("AI unavailable"));

    await expect(
      createBotMessageDispatcher(state.db, true, state.createService, autoReply)(input),
    ).resolves.toBeUndefined();

    expect(state.createUpdate).toHaveBeenCalledOnce();
    expect(state.deliverWebhook).toHaveBeenCalledWith("bot-id");
    expect(autoReply).toHaveBeenCalledOnce();
  });

  it("keeps normal bot update delivery when AI generation times out", async () => {
    const state = setup();
    const autoReply = vi.fn().mockImplementation(
      () => new Promise<void>((_, reject) => setTimeout(() => reject(new Error("timeout")), 5)),
    );

    await expect(
      createBotMessageDispatcher(state.db, true, state.createService, autoReply)(input),
    ).resolves.toBeUndefined();

    expect(state.createUpdate).toHaveBeenCalledOnce();
    expect(state.deliverWebhook).toHaveBeenCalledWith("bot-id");
  });
});
