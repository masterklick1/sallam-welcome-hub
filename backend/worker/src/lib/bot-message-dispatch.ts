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
type AutoReplyBot = { id: string; runtimeUserId: string; username: string; autoReplyEnabled: boolean; instructions: string; welcomeMessage: string };
type AutoReplyHandler = (bot: AutoReplyBot, input: BotMessageDispatchInput) => Promise<void>;

function removeBotMention(text: string, username: string): string {
  // Bot usernames are validated to [a-z0-9_], so they are safe in this pattern.
  const mention = new RegExp(`(^|\\s)@${username}(?=$|\\s|[.,!?;:])`, "i");
  return text.replace(mention, "$1").replace(/\\s+([,!?;:])/g, "$1").trim();
}

/**
 * Routes a newly persisted plaintext chat message to active bot members.
 * Group AI replies are opt-in per bot and only run when a member explicitly
 * mentions that bot. E2EE conversations never enter the AI reply path.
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
      select: { id: true, ownerUserId: true, runtimeUserId: true, username: true, autoReplyEnabled: true, instructions: true, welcomeMessage: true },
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
      else if (conversation.encryptionMode !== "PLAINTEXT") console.info("[SALLAM_BOT] AI reply skipped: conversation is encrypted");
      else if (!bot.autoReplyEnabled) console.info("[SALLAM_BOT] AI reply skipped: owner has disabled auto-reply");
      else if (conversation.type === "GROUP" && !new RegExp(`(^|\\s)@${bot.username}(?=$|\\s|[.,!?;:])`, "i").test(input.text)) {
        console.info("[SALLAM_BOT] AI reply skipped: bot was not mentioned in group");
      } else {
        const replyInput = conversation.type === "GROUP"
          ? { ...input, text: removeBotMention(input.text, bot.username) }
          : input;
        if (!replyInput.text) {
          console.info("[SALLAM_BOT] AI reply skipped: message contains only the bot mention");
          continue;
        }
        try {
          await autoReply({
            id: bot.id,
            runtimeUserId: bot.runtimeUserId,
            username: bot.username,
            autoReplyEnabled: bot.autoReplyEnabled,
            instructions: bot.instructions ?? "",
            welcomeMessage: bot.welcomeMessage ?? "",
          }, replyInput);
        } catch (error) {
          console.warn("[SALLAM_BOT] automatic reply failed", String(error));
        }
      }
    }
  };
}
