import { describe, expect, it } from "vitest";
import { ApiError } from "./api-error";
import { hasInlineKeyboardCallback, normalizeInlineKeyboard } from "./bot-inline-keyboard";

describe("Bot inline keyboard validation", () => {
  it("normalizes callback and HTTPS URL buttons", () => {
    expect(normalizeInlineKeyboard({ inline_keyboard: [[
      { text: "Confirm", callback_data: "confirm:yes" },
      { text: "Help", url: "https://example.com/help" },
    ]] })).toEqual({ inline_keyboard: [[
      { text: "Confirm", callback_data: "confirm:yes" },
      { text: "Help", url: "https://example.com/help" },
    ]] });
  });

  it("rejects non-HTTPS links, credentials, and unsupported button fields", () => {
    for (const button of [
      { text: "bad", url: "http://example.com" },
      { text: "bad", url: "https://user:pass@example.com" },
      { text: "bad", callback_data: "x", extra: true },
      { text: "bad", callback_data: "", url: "https://example.com" },
    ]) expect(() => normalizeInlineKeyboard({ inline_keyboard: [[button]] })).toThrow(ApiError);
  });

  it("enforces row, button, text and callback byte limits", () => {
    expect(() => normalizeInlineKeyboard({ inline_keyboard: [] })).toThrow(ApiError);
    expect(() => normalizeInlineKeyboard({ inline_keyboard: Array.from({ length: 9 }, () => [{ text: "x", callback_data: "x" }]) })).toThrow(ApiError);
    expect(() => normalizeInlineKeyboard({ inline_keyboard: [[{ text: "x".repeat(65), callback_data: "x" }]] })).toThrow(ApiError);
    expect(() => normalizeInlineKeyboard({ inline_keyboard: [[{ text: "x", callback_data: "я".repeat(33) }]] })).toThrow(ApiError);
  });

  it("matches only callback_data values present in the stored keyboard", () => {
    const markup = normalizeInlineKeyboard({ inline_keyboard: [[{ text: "Yes", callback_data: "yes" }, { text: "Docs", url: "https://example.com" }]] });
    expect(hasInlineKeyboardCallback(markup, "yes")).toBe(true);
    expect(hasInlineKeyboardCallback(markup, "no")).toBe(false);
  });
});
