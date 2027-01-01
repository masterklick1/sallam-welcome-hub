import { describe, expect, it, vi } from "vitest";
import { createBotPoll, stopBotPoll, voteBotPoll } from "./bot-poll-service";

const botId = "11111111-1111-4111-8111-111111111111";
const userId = "22222222-2222-4222-8222-222222222222";
const chatId = "33333333-3333-4333-8333-333333333333";
const messageId = "44444444-4444-4444-8444-444444444444";
const pollId = "55555555-5555-4555-8555-555555555555";
const pollRecord = {
  id: pollId, botId, conversationId: chatId, messageId, question: "Choose?",
  options: [{ text: "A" }, { text: "B" }], isAnonymous: true,
  allowsMultipleAnswers: false, isClosed: false, createdAt: new Date("2027-01-01T00:00:00Z"),
  closedAt: null, votes: [],
};

function makeDb() {
  const tx = {
    bot: { update: vi.fn().mockResolvedValue({ nextUpdateId: 2 }) },
    botUpdate: { create: vi.fn().mockResolvedValue({}) },
  };
  const db = {
    conversation: { findFirst: vi.fn().mockResolvedValue({ id: chatId }) },
    botPoll: {
      create: vi.fn().mockResolvedValue({ id: pollId }),
      findUnique: vi.fn().mockResolvedValue(pollRecord),
      findFirst: vi.fn().mockResolvedValue({ ...pollRecord, options: pollRecord.options }),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    botPollVote: {
      findUnique: vi.fn().mockResolvedValue(null),
      upsert: vi.fn().mockResolvedValue({}),
    },
    $transaction: vi.fn(async (callback: (value: typeof tx) => Promise<unknown>) => callback(tx)),
  };
  return { db, tx };
}

describe("Bot API polls", () => {
  it("validates poll question and option count", async () => {
    const { db } = makeDb();
    await expect(createBotPoll(db as never, {
      botId, runtimeUserId: userId, conversationId: chatId, messageId,
      question: "?", options: ["Only one"],
    })).rejects.toMatchObject({ status: 422 });
    expect(db.botPoll.create).not.toHaveBeenCalled();
  });

  it("creates an anonymous poll and queues a poll update", async () => {
    const { db, tx } = makeDb();
    const result = await createBotPoll(db as never, {
      botId, runtimeUserId: userId, conversationId: chatId, messageId,
      question: "Choose?", options: ["A", "B"],
    });
    expect(db.botPoll.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ botId, isAnonymous: true, allowsMultipleAnswers: false }),
    }));
    expect(tx.botUpdate.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ type: "poll" }),
    }));
    expect(result).toMatchObject({ question: "Choose?", is_anonymous: true });
    expect(result.options[0]).toEqual({ text: "A", voter_count: 0 });
  });

  it("records a vote and never exposes voter identity for anonymous polls", async () => {
    const { db, tx } = makeDb();
    const result = await voteBotPoll(db as never, pollId, userId, [1]);
    expect(db.botPollVote.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { pollId_voterUserId: { pollId, voterUserId: userId } },
    }));
    const updatePayload = tx.botUpdate.create.mock.calls[0]![0].data.payload as Record<string, unknown>;
    expect(updatePayload.type).toBe("poll_answer");
    expect(updatePayload).not.toHaveProperty("user_id");
    expect(result.is_closed).toBe(false);
  });

  it("does not enqueue poll_answer when the voter repeats the same selection", async () => {
    const { db, tx } = makeDb();
    db.botPollVote.findUnique.mockResolvedValue({ optionIds: [0] });

    const result = await voteBotPoll(db as never, pollId, userId, [0]);

    expect(result.question).toBe("Choose?");
    expect(db.botPollVote.upsert).not.toHaveBeenCalled();
    expect(tx.botUpdate.create).not.toHaveBeenCalled();
  });

  it("treats a multi-select vote with a different option order as unchanged", async () => {
    const { db, tx } = makeDb();
    db.botPoll.findFirst.mockResolvedValue({ ...pollRecord, allowsMultipleAnswers: true });
    db.botPollVote.findUnique.mockResolvedValue({ optionIds: [1, 0] });

    const result = await voteBotPoll(db as never, pollId, userId, [0, 1]);

    expect(result.question).toBe("Choose?");
    expect(db.botPollVote.upsert).not.toHaveBeenCalled();
    expect(tx.botUpdate.create).not.toHaveBeenCalled();
  });

  it("updates a changed vote and queues the new poll_answer selection", async () => {
    const { db, tx } = makeDb();
    db.botPollVote.findUnique.mockResolvedValue({ optionIds: [0] });

    await voteBotPoll(db as never, pollId, userId, [1]);

    expect(db.botPollVote.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { pollId_voterUserId: { pollId, voterUserId: userId } },
      update: { optionIds: [1] },
    }));
    const updatePayload = tx.botUpdate.create.mock.calls[0]![0].data.payload as Record<string, unknown>;
    expect(updatePayload).toMatchObject({ type: "poll_answer", poll_id: pollId, option_ids: [1] });
  });

  it("closes only a poll owned by the calling bot", async () => {
    const { db, tx } = makeDb();
    const result = await stopBotPoll(db as never, botId, messageId);
    expect(db.botPoll.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { botId, messageId } }));
    expect(db.botPoll.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: pollId, isClosed: false } }));
    expect(tx.botUpdate.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ type: "poll" }),
    }));
    expect(result.question).toBe("Choose?");
  });
});
