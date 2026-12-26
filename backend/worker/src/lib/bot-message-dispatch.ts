import type { PrismaClient } from "../generated/prisma/client";
import { BotService } from "./bot-service";

export type BotMessageDispatchInput = {
  senderId: string;
  conversationId: string;
  messageId: string;
  text: string;
  createdAt: string;
};

type BotServiceFactory = (db: PrismaClient, ownerUserId: string) => Pick<BotService, "createUpdate" | "deliverWebhook">;

/**
 * Routes a newly persisted plaintext chat message to active bot members.
 * The caller schedules this work in the Durable Object background context.
 */
export type BotWebhookTarget = { botId: string; ownerUserId: string };

export function createBotMessageDispatcher(
  db: PrismaClient,
  enabled: boolean,
  createService: BotServiceFactory = (client, ownerUserId) => new BotService(client, ownerUserId),
) {
  return async (input: BotMessageDispatchInput): Promise<BotWebhookTarget[]> => {
    if (!enabled || !input.text.trim() || input.text.length > 4000) return [];

    const sender = await db.user.findFirst({
      where: { id: input.senderId, isActive: true, isBot: false },
      select: { id: true },
    });
    if (!sender) return [];

    const conversation = await db.conversation.findFirst({
      where: {
        id: input.conversationId,
        type: { in: ["DIRECT", "GROUP"] },
        members: { some: { userId: input.senderId, leftAt: null } },
      },
      select: { members: { where: { leftAt: null }, select: { userId: true } } },
    });
    const memberIds = conversation?.members.map((member) => member.userId) ?? [];
    if (!conversation || memberIds.length < 2) return [];

    const bots = await db.bot.findMany({
      where: { runtimeUserId: { in: memberIds }, isActive: true },
      select: { id: true, ownerUserId: true, runtimeUserId: true },
    });

    const webhookTargets: BotWebhookTarget[] = [];
    for (const bot of bots) {
      if (!bot.runtimeUserId || bot.runtimeUserId === input.senderId) continue;
      const service = createService(db, bot.ownerUserId);
      const update = await service.createUpdate(bot.id, {
        chat_id: input.conversationId,
        text: input.text,
        message_id: input.messageId,
        from_user_id: input.senderId,
        created_at: input.createdAt,
      }, "message");
      if (update.webhook) webhookTargets.push({ botId: bot.id, ownerUserId: bot.ownerUserId });
    }
    return webhookTargets;
  };
}
