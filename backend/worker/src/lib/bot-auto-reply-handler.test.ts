import { describe, expect, it, vi } from "vitest";
import { createBotAutoReplyHandler, type BotAutoReplyBot } from "./bot-auto-reply-handler";

const bot: BotAutoReplyBot = {
  id: "bot-123",
  runtimeUserId: "runtime-user-123",
  instructions: "Be helpful",
  welcomeMessage: "Hello",
};
const incoming = {
  senderId: "human-123",
  conversationId: "direct-123",
  messageId: "message-123",
  text: "Hi",
  createdAt: "2026-12-26T09:00:00.000Z",
};

describe("createBotAutoReplyHandler", () => {
  it("sends a generated reply with a stable idempotency key and publishes it", async () => {
    const generate = vi.fn().mockResolvedValue("  Hello there!  ");
    const send = vi.fn().mockResolvedValue({ id: "sent-1" });
    const publish = vi.fn().mockResolvedValue(undefined);
    await createBotAutoReplyHandler({ generate, send, publish })(bot, incoming);

    expect(generate).toHaveBeenCalledWith(bot, "Hi", [], "");
    expect(send).toHaveBeenCalledWith(bot, {
      conversationId: "direct-123",
      clientMessageId: "bot-reply:bot-123:message-123",
      kind: "TEXT",
      text: "Hello there!",
    });
    expect(publish).toHaveBeenCalledWith(bot, "direct-123", { id: "sent-1" });
  });

  it("loads recent conversation history and passes it to generation", async () => {
    const history = [{ role: "user" as const, content: "Earlier question" }];
    const loadHistory = vi.fn().mockResolvedValue(history);
    const generate = vi.fn().mockResolvedValue("Context-aware reply");
    const send = vi.fn().mockResolvedValue({ id: "sent-2" });
    await createBotAutoReplyHandler({ loadHistory, generate, send, publish: vi.fn() })(bot, incoming);
    expect(loadHistory).toHaveBeenCalledWith(bot, incoming);
    expect(generate).toHaveBeenCalledWith(bot, "Hi", history, "");
  });

  it("loads bot knowledge and passes it to generation", async () => {
    const loadKnowledge = vi.fn().mockResolvedValue("Relevant bot knowledge");
    const generate = vi.fn().mockResolvedValue("Answer");
    await createBotAutoReplyHandler({
      loadKnowledge, generate, send: vi.fn().mockResolvedValue({ duplicate: true }), publish: vi.fn(),
    })(bot, incoming);
    expect(loadKnowledge).toHaveBeenCalledWith(bot, incoming);
    expect(generate).toHaveBeenCalledWith(bot, "Hi", [], "Relevant bot knowledge");
  });

  it("does not send or publish an empty model response", async () => {
    const generate = vi.fn().mockResolvedValue("  ");
    const send = vi.fn();
    const publish = vi.fn();
    await createBotAutoReplyHandler({ generate, send, publish })(bot, incoming);
    expect(send).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
  });

  it("does not publish a duplicate retry", async () => {
    const generate = vi.fn().mockResolvedValue("Reply");
    const send = vi.fn().mockResolvedValue({ duplicate: true });
    const publish = vi.fn();
    await createBotAutoReplyHandler({ generate, send, publish })(bot, incoming);
    expect(send).toHaveBeenCalledOnce();
    expect(publish).not.toHaveBeenCalled();
  });

  it("bounds the outgoing reply length", async () => {
    const generate = vi.fn().mockResolvedValue("x".repeat(3000));
    const send = vi.fn().mockResolvedValue({ duplicate: true });
    await createBotAutoReplyHandler({ generate, send, publish: vi.fn() })(bot, incoming);
    expect(send.mock.calls[0]?.[1]?.text).toHaveLength(2000);
  });
});
