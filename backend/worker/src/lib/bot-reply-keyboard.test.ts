import { describe, expect, it } from "vitest";
import { normalizeBotReplyMarkup } from "./bot-reply-keyboard";

describe("Bot API reply keyboard markup", () => {
  it("normalizes string and text-object buttons with display options", () => {
    expect(normalizeBotReplyMarkup({
      keyboard: [["Yes", { text: "No" }], ["Maybe"]],
      resize_keyboard: true,
      one_time_keyboard: true,
    })).toEqual({
      keyboard: [["Yes", "No"], ["Maybe"]],
      resize_keyboard: true,
      one_time_keyboard: true,
    });
  });

  it("preserves the existing inline keyboard contract", () => {
    expect(normalizeBotReplyMarkup({
      inline_keyboard: [[{ text: "Open", url: "https://example.com" }]],
    })).toEqual({
      inline_keyboard: [[{ text: "Open", url: "https://example.com/" }]],
    });
  });

  it("supports explicit keyboard removal", () => {
    expect(normalizeBotReplyMarkup({ remove_keyboard: true })).toEqual({ remove_keyboard: true });
  });

  it("rejects malformed, oversized and non-text reply buttons", () => {
    expect(() => normalizeBotReplyMarkup({ keyboard: [] })).toThrow();
    expect(() => normalizeBotReplyMarkup({ keyboard: [["x".repeat(65)]] })).toThrow();
    expect(() => normalizeBotReplyMarkup({ keyboard: [[{ text: "Share", request_contact: true }]] })).toThrow();
    expect(() => normalizeBotReplyMarkup({ keyboard: [["OK"]], resize_keyboard: "yes" })).toThrow();
    expect(() => normalizeBotReplyMarkup({ keyboard: [["OK"]], unexpected: true })).toThrow();
  });
});
