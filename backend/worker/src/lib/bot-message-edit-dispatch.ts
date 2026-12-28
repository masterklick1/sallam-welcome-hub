import type { PrismaClient } from "../generated/prisma/client";
import { BotService } from "./bot-service";

export type BotMessageEditDispatchInput = {
  senderId: string;
  conversationId: string;
  messageId: string;
  text: string;
  createdAt: string;
  editedAt: string;
};

type BotServiceFactory = (db: PrismaClient, ownerUserId: string) => Pick<BotService, "createUpdate" | "deliverWebhook">;

/** Queue edited plaintext messages for active bot members; encrypted chats are never exposed. */
export function createBotMessageEditDispatcher(
  db: PrismaClient,
  enabled: boolean,
  createService: BotServiceFactory = (client, ownerUserId) => new BotService(client, ownerUserId),
) {
  return async (input: BotMessageEditDispatchInput): Promise<void> => {
    if (!enabled) return;
    if (!input.text.trim() || input.text.length > 10000 || !input.messageId || !input.conversationId) return;

    const sender = await db.user.findFirst({
      where: { id: input.senderId, isActive: true, isBot: false },
      select: { id: true },
    });
    if (!sender) return;

    const conversation = await db.conversation.findFirst({
      where: {
        id: input.conversationId,
        type: { in: ["DIRECT", "GROUP"] },
        encryptionMode: "PLAINTEXT",
        members: { some: { userId: input.senderId, leftAt: null } },
      },
      select: { members: { where: { leftAt: null }, select: { userId: true } } },
    });
    const memberIds = conversation?.members.map((member) => member.userId) ?? [];
    if (!conversation || memberIds.length < 2) return;

    const bots = await db.bot.findMany({
      where: {
        runtimeUserId: { in: memberIds },
        isActive: true,
        runtimeUser: { is: { isActive: true, isBot: true } },
        owner: { is: { isActive: true, isBot: false } },
      },
      select: { id: true, ownerUserId: true, runtimeUserId: true },
    });

    for (const bot of bots) {
      if (!bot.runtimeUserId || bot.runtimeUserId === input.senderId) continue;
      try {
        const service = createService(db, bot.ownerUserId);
        const update = await service.createUpdate(bot.id, {
          chat_id: input.conversationId,
          text: input.text,
          message_id: input.messageId,
          from_user_id: input.senderId,
          created_at: input.createdAt,
          edited_at: input.editedAt,
        }, "edited_message");
        if (update.webhook) {
          try {
            await service.deliverWebhook(bot.id);
          } catch (error) {
            console.warn("[SALLAM_BOT] edited-message webhook delivery failed", String(error));
          }
        }
      } catch (error) {
        console.warn("[SALLAM_BOT] edited-message update enqueue failed", String(error));
      }
    }
  };
}
