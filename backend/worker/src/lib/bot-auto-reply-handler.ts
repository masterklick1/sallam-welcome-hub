import type { BotMessageDispatchInput } from "./bot-message-dispatch";

export type BotAutoReplyBot = {
  id: string;
  runtimeUserId: string;
  instructions: string;
  welcomeMessage: string;
};

type SentBotMessage = { duplicate?: boolean };

export type BotAutoReplyDependencies = {
  generate: (bot: BotAutoReplyBot, text: string) => Promise<string | null>;
  send: (bot: BotAutoReplyBot, input: {
    conversationId: string;
    clientMessageId: string;
    kind: "TEXT";
    text: string;
  }) => Promise<SentBotMessage>;
  publish: (bot: BotAutoReplyBot, conversationId: string, message: SentBotMessage) => Promise<void>;
};

/** Sends AI replies as the bot runtime identity with retry-safe idempotency. */
export function createBotAutoReplyHandler(dependencies: BotAutoReplyDependencies) {
  return async (bot: BotAutoReplyBot, incoming: BotMessageDispatchInput): Promise<void> => {
    const reply = await dependencies.generate(bot, incoming.text);
    if (!reply?.trim()) return;

    const sent = await dependencies.send(bot, {
      conversationId: incoming.conversationId,
      clientMessageId: `bot-reply:${bot.id}:${incoming.messageId}`,
      kind: "TEXT",
      text: reply.trim().slice(0, 2000),
    });
    if (sent.duplicate !== true) {
      await dependencies.publish(bot, incoming.conversationId, sent);
    }
  };
}
