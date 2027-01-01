import { Prisma, type PrismaClient } from "../generated/prisma/client";
import { ApiError } from "./api-error";

type Db = PrismaClient;
type PollOption = { text: string; voter_count: number };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function publicOptions(value: unknown): Array<{ text: string; voter_count: number }> {
  if (!Array.isArray(value)) return [];
  return value.map((entry) => ({
    text: isRecord(entry) && typeof entry.text === "string" ? entry.text : "",
    voter_count: 0,
  }));
}

async function enqueuePollUpdate(db: Db, botId: string, type: "poll" | "poll_answer", payload: Record<string, unknown>) {
  return db.$transaction(async (tx) => {
    const allocated = await tx.bot.update({
      where: { id: botId },
      data: { nextUpdateId: { increment: 1 } },
      select: { nextUpdateId: true },
    });
    const updateId = allocated.nextUpdateId - 1;
    await tx.botUpdate.create({
      data: { botId, updateId, type, payload: { update_id: updateId, type, ...payload } as Prisma.InputJsonValue },
    });
    return updateId;
  });
}

async function serializePoll(db: Db, pollId: string) {
  const poll = await db.botPoll.findUnique({
    where: { id: pollId },
    include: { votes: { select: { optionIds: true } } },
  });
  if (!poll) throw new ApiError(404, "NOT_FOUND", "Poll not found.");
  const options = publicOptions(poll.options);
  for (const vote of poll.votes) {
    if (Array.isArray(vote.optionIds)) {
      for (const optionId of vote.optionIds) {
        if (Number.isInteger(optionId) && options[optionId as number]) options[optionId as number]!.voter_count += 1;
      }
    }
  }
  return {
    id: poll.id,
    question: poll.question,
    options,
    is_closed: poll.isClosed,
    is_anonymous: poll.isAnonymous,
    allows_multiple_answers: poll.allowsMultipleAnswers,
    total_voter_count: poll.votes.length,
    created_at: poll.createdAt.toISOString(),
    ...(poll.closedAt ? { closed_at: poll.closedAt.toISOString() } : {}),
  };
}

export async function createBotPoll(
  db: Db,
  input: {
    botId: string;
    runtimeUserId: string;
    conversationId: string;
    messageId: string;
    question: unknown;
    options: unknown;
    isAnonymous?: unknown;
    allowsMultipleAnswers?: unknown;
  },
) {
  const question = typeof input.question === "string" ? input.question.trim() : "";
  if (!question || question.length > 300) throw new ApiError(422, "VALIDATION_FAILED", "question must contain 1–300 characters.");
  if (!Array.isArray(input.options) || input.options.length < 2 || input.options.length > 10) {
    throw new ApiError(422, "VALIDATION_FAILED", "options must contain 2–10 entries.");
  }
  const options = input.options.map((option) => {
    const text = typeof option === "string" ? option.trim() : "";
    if (!text || text.length > 100) throw new ApiError(422, "VALIDATION_FAILED", "Each option must contain 1–100 characters.");
    return { text };
  });
  if (new Set(options.map((option) => option.text.toLocaleLowerCase())).size !== options.length) {
    throw new ApiError(422, "VALIDATION_FAILED", "Poll options must be unique.");
  }
  if (input.isAnonymous !== undefined && typeof input.isAnonymous !== "boolean") {
    throw new ApiError(422, "VALIDATION_FAILED", "is_anonymous must be a boolean.");
  }
  if (input.allowsMultipleAnswers !== undefined && typeof input.allowsMultipleAnswers !== "boolean") {
    throw new ApiError(422, "VALIDATION_FAILED", "allows_multiple_answers must be a boolean.");
  }
  const conversation = await db.conversation.findFirst({
    where: {
      id: input.conversationId,
      encryptionMode: "PLAINTEXT",
      members: { some: { userId: input.runtimeUserId, leftAt: null } },
    },
    select: { id: true },
  });
  if (!conversation) throw new ApiError(404, "NOT_FOUND", "Chat not found or unavailable for polls.");
  const poll = await db.botPoll.create({
    data: {
      botId: input.botId,
      conversationId: input.conversationId,
      messageId: input.messageId,
      question,
      options: options as Prisma.InputJsonValue,
      isAnonymous: input.isAnonymous !== false,
      allowsMultipleAnswers: input.allowsMultipleAnswers === true,
    },
    select: { id: true },
  });
  const result = await serializePoll(db, poll.id);
  await enqueuePollUpdate(db, input.botId, "poll", { poll: result, chat_id: input.conversationId, message_id: input.messageId });
  return result;
}

export async function voteBotPoll(db: Db, pollIdValue: unknown, userId: string, optionIdsValue: unknown) {
  const pollId = typeof pollIdValue === "string" ? pollIdValue.trim() : "";
  if (!/^[0-9a-f-]{36}$/i.test(pollId)) throw new ApiError(422, "VALIDATION_FAILED", "A valid poll_id is required.");
  if (!Array.isArray(optionIdsValue) || optionIdsValue.length < 1 || optionIdsValue.length > 10 ||
      optionIdsValue.some((id) => !Number.isInteger(id) || (id as number) < 0)) {
    throw new ApiError(422, "VALIDATION_FAILED", "option_ids must be a non-empty array of option indexes.");
  }
  const poll = await db.botPoll.findFirst({
    where: { id: pollId, isClosed: false, conversation: { encryptionMode: "PLAINTEXT", members: { some: { userId, leftAt: null } } } },
    select: { id: true, botId: true, conversationId: true, options: true, allowsMultipleAnswers: true, isAnonymous: true },
  });
  if (!poll) throw new ApiError(404, "NOT_FOUND", "Poll not found or closed.");
  const options = publicOptions(poll.options);
  const optionIds = [...new Set(optionIdsValue as number[])].sort((a, b) => a - b);
  if (optionIds.some((id) => id >= options.length) || (!poll.allowsMultipleAnswers && optionIds.length !== 1)) {
    throw new ApiError(422, "VALIDATION_FAILED", "Select valid poll options.");
  }

  const existingVote = await db.botPollVote.findUnique({
    where: { pollId_voterUserId: { pollId, voterUserId: userId } },
    select: { optionIds: true },
  });
  const previousOptionIds = Array.isArray(existingVote?.optionIds)
    ? existingVote.optionIds.filter((id): id is number => Number.isInteger(id)).sort((a, b) => a - b)
    : [];
  const selectionUnchanged = previousOptionIds.length === optionIds.length &&
    previousOptionIds.every((id, index) => id === optionIds[index]);

  if (selectionUnchanged) return serializePoll(db, pollId);

  await db.botPollVote.upsert({
    where: { pollId_voterUserId: { pollId, voterUserId: userId } },
    create: { pollId, voterUserId: userId, optionIds: optionIds as Prisma.InputJsonValue },
    update: { optionIds: optionIds as Prisma.InputJsonValue },
  });
  const result = await serializePoll(db, pollId);
  await enqueuePollUpdate(db, poll.botId, "poll_answer", {
    poll_id: pollId,
    option_ids: optionIds,
    ...(poll.isAnonymous ? {} : { user_id: userId }),
    chat_id: poll.conversationId,
  });
  return result;
}

export async function stopBotPoll(db: Db, botId: string, messageIdValue: unknown) {
  const messageId = typeof messageIdValue === "string" ? messageIdValue.trim() : "";
  if (!/^[0-9a-f-]{36}$/i.test(messageId)) throw new ApiError(422, "VALIDATION_FAILED", "A valid message_id is required.");
  const poll = await db.botPoll.findFirst({ where: { botId, messageId }, select: { id: true, isClosed: true } });
  if (!poll) throw new ApiError(404, "NOT_FOUND", "Poll not found.");
  if (!poll.isClosed) {
    const closed = await db.botPoll.updateMany({ where: { id: poll.id, isClosed: false }, data: { isClosed: true, closedAt: new Date() } });
    const result = await serializePoll(db, poll.id);
    if (closed.count > 0) await enqueuePollUpdate(db, botId, "poll", { poll: result });
    return result;
  }
  return serializePoll(db, poll.id);
}
