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
type AutoReplyBot = { id: string; runtimeUserId: string; autoReplyEnabled: boolean; instructions: string; welcomeMessage: string };
type AutoReplyHandler = (bot: AutoReplyBot, input: BotMessageDispatchInput) => Promise<void>;

/**
 * Routes a newly persisted plaintext chat message to active bot members.
 * The caller schedules this work in the Durable Object background context.
 */
export function createBotMessageDispatcher(
  db: PrismaClient,
  enabled: boolean,
  createService: BotServiceFactory = (client, ownerUserId) => new BotService(client, ownerUserId),
  autoReply?: AutoReplyHandler,
) {
  return async (input: BotMessageDispatchInput): Promise<void> => {
    if (!enabled) { console.error("[SALLAM_BOT] dispatch skipped: BOT_RUNTIME_ENABLED is not true"); return; }
    if (!input.text.trim() || input.text.length > 4000) { console.warn("[SALLAM_BOT] dispatch skipped: invalid message length"); return; }

    const sender = await db.user.findFirst({
      where: { id: input.senderId, isActive: true, isBot: false },
      select: { id: true },
    });
    if (!sender) { console.warn("[SALLAM_BOT] dispatch skipped: sender is not an active human user"); return; }

    const conversation = await db.conversation.findFirst({
      where: {
        id: input.conversationId,
        type: { in: ["DIRECT", "GROUP"] },
        members: { some: { userId: input.senderId, leftAt: null } },
      },
      select: { type: true, encryptionMode: true, members: { where: { leftAt: null }, select: { userId: true } } },
    });
    const memberIds = conversation?.members.map((member) => member.userId) ?? [];
    if (!conversation || memberIds.length < 2) { console.warn("[SALLAM_BOT] dispatch skipped: conversation or membership not found"); return; }

    const bots = await db.bot.findMany({
      where: { runtimeUserId: { in: memberIds }, isActive: true },
      select: { id: true, ownerUserId: true, runtimeUserId: true, autoReplyEnabled: true, instructions: true, welcomeMessage: true },
    });

    if (bots.length === 0) console.info("[SALLAM_BOT] dispatch found no active bot members");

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
      if (update.webhook) {
        try {
          await service.deliverWebhook(bot.id);
        } catch (error) {
          // External webhook failures must not suppress the in-app AI reply.
          console.warn("[SALLAM_BOT] webhook delivery failed", String(error));
        }
      }
      if (!autoReply) console.error("[SALLAM_BOT] AI handler is not configured");
      else if (conversation.type !== "DIRECT") console.info("[SALLAM_BOT] AI reply skipped: conversation is not DIRECT");
      else if (conversation.encryptionMode !== "PLAINTEXT") console.info("[SALLAM_BOT] AI reply skipped: conversation is encrypted");
      else if (!bot.autoReplyEnabled) console.info("[SALLAM_BOT] AI reply skipped: owner has disabled auto-reply");
      else if (autoReply && conversation.type === "DIRECT" && conversation.encryptionMode === "PLAINTEXT"
        && bot.autoReplyEnabled && bot.runtimeUserId && bot.runtimeUserId !== input.senderId) {
        try {
          await autoReply({
            id: bot.id,
            runtimeUserId: bot.runtimeUserId,
            autoReplyEnabled: bot.autoReplyEnabled,
            instructions: bot.instructions ?? "",
            welcomeMessage: bot.welcomeMessage ?? "",
          }, input);
        } catch (error) {
          console.warn("[SALLAM_BOT] automatic reply failed", String(error));
        }
      }
    }
  };
}
