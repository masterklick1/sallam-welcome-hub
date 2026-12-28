import type { PrismaClient } from "../generated/prisma/client";
import type { BotMessageDispatchInput } from "./bot-message-dispatch";
import type { BotConversationTurn } from "./bot-ai-reply";

type BotHistoryDatabase = Pick<PrismaClient, "message">;

/**
 * Loads the latest plaintext context visible to a bot in its current chat.
 * Direct chats naturally contain the two participants; group chats include
 * messages from all current and former participants still present in history.
 * Encrypted conversations are deliberately excluded.
 */
export async function loadBotConversationHistory(
  db: BotHistoryDatabase,
  botRuntimeUserId: string,
  incoming: BotMessageDispatchInput,
): Promise<BotConversationTurn[]> {
  const rows = await db.message.findMany({
    where: {
      conversationId: incoming.conversationId,
      id: { not: incoming.messageId },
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
