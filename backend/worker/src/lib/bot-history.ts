import type { PrismaClient } from "../generated/prisma/client";
import type { BotMessageDispatchInput } from "./bot-message-dispatch";
import type { BotConversationTurn } from "./bot-ai-reply";

type BotHistoryDatabase = Pick<PrismaClient, "message" | "conversationMember">;

/**
 * Loads recent plaintext context visible to a bot in its current chat.
 * Group context is limited to messages sent after the bot joined the chat
 * and no later than the message that triggered this reply.
 * Encrypted conversations are deliberately excluded.
 */
export async function loadBotConversationHistory(
  db: BotHistoryDatabase,
  botRuntimeUserId: string,
  incoming: BotMessageDispatchInput,
): Promise<BotConversationTurn[]> {
  const membership = await db.conversationMember.findFirst({
    where: {
      conversationId: incoming.conversationId,
      userId: botRuntimeUserId,
      leftAt: null,
    },
    select: { joinedAt: true },
  });
  if (!membership) return [];

  const rows = await db.message.findMany({
    where: {
      conversationId: incoming.conversationId,
      id: { not: incoming.messageId },
      createdAt: {
        gte: membership.joinedAt,
        lte: new Date(incoming.createdAt),
      },
      deletedAt: null,
      text: { not: null },
      conversation: {
        encryptionMode: "PLAINTEXT",
        type: { in: ["DIRECT", "GROUP"] },
      },
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: 10,
    select: { senderId: true, text: true },
  });

  return rows.reverse().flatMap((row) => {
    const content = row.text?.trim();
    if (!content) return [];
    return [{
      role: row.senderId === botRuntimeUserId ? "assistant" as const : "user" as const,
      content: content.slice(0, 2000),
    }];
  });
}
