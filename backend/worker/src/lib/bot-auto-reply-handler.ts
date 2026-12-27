import type { BotMessageDispatchInput } from "./bot-message-dispatch";
import type { BotConversationTurn } from "./bot-ai-reply";

export type BotAutoReplyBot = {
  id: string;
  runtimeUserId: string;
  instructions: string;
  welcomeMessage: string;
};

type SentBotMessage = { duplicate?: boolean };

export type BotAutoReplyDependencies = {
  generate: (bot: BotAutoReplyBot, text: string, history?: BotConversationTurn[], knowledgeContext?: string) => Promise<string | null>;
  loadKnowledge?: (bot: BotAutoReplyBot, incoming: BotMessageDispatchInput) => Promise<string>;
  loadHistory?: (bot: BotAutoReplyBot, incoming: BotMessageDispatchInput) => Promise<BotConversationTurn[]>;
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
    const history = dependencies.loadHistory ? await dependencies.loadHistory(bot, incoming) : [];
    const knowledge = dependencies.loadKnowledge ? await dependencies.loadKnowledge(bot, incoming) : "";
    const reply = await dependencies.generate(bot, incoming.text, history.slice(-10), knowledge);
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
