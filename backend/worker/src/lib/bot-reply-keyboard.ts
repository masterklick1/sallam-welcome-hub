import { ApiError } from "./api-error";
import { normalizeInlineKeyboard, type InlineKeyboardMarkup } from "./bot-inline-keyboard";

export type ReplyKeyboardMarkup = {
  keyboard: string[][];
  resize_keyboard?: boolean;
  one_time_keyboard?: boolean;
};
export type BotReplyMarkup = InlineKeyboardMarkup | ReplyKeyboardMarkup | { remove_keyboard: true };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Validates the small text-only reply-keyboard MVP without changing inline keyboards. */
export function normalizeBotReplyMarkup(value: unknown): BotReplyMarkup {
  if (!isRecord(value)) {
    throw new ApiError(422, "VALIDATION_FAILED", "reply_markup must be a keyboard object.");
  }
  if (Object.prototype.hasOwnProperty.call(value, "inline_keyboard")) {
    return normalizeInlineKeyboard(value);
  }
  if (value.remove_keyboard === true) {
    if (Object.keys(value).some((key) => key !== "remove_keyboard")) {
      throw new ApiError(422, "VALIDATION_FAILED", "remove_keyboard cannot be combined with other fields.");
    }
    return { remove_keyboard: true };
  }
  if (!Array.isArray(value.keyboard) ||
      Object.keys(value).some((key) => !["keyboard", "resize_keyboard", "one_time_keyboard"].includes(key)) ||
      (value.resize_keyboard !== undefined && typeof value.resize_keyboard !== "boolean") ||
      (value.one_time_keyboard !== undefined && typeof value.one_time_keyboard !== "boolean")) {
    throw new ApiError(422, "VALIDATION_FAILED", "reply_markup must contain a keyboard array and optional boolean display settings.");
  }
  const rows = value.keyboard;
  if (rows.length < 1 || rows.length > 8) {
    throw new ApiError(422, "VALIDATION_FAILED", "keyboard must contain 1–8 rows.");
  }
  let totalButtons = 0;
  const keyboard = rows.map((row) => {
    if (!Array.isArray(row) || row.length < 1 || row.length > 8) {
      throw new ApiError(422, "VALIDATION_FAILED", "Each keyboard row must contain 1–8 text buttons.");
    }
    totalButtons += row.length;
    return row.map((button) => {
      const text = typeof button === "string"
        ? button.trim()
        : isRecord(button) && Object.keys(button).length === 1 && typeof button.text === "string"
          ? button.text.trim()
          : "";
      if (!text || text.length > 64) {
        throw new ApiError(422, "VALIDATION_FAILED", "Reply keyboard buttons must contain 1–64 characters of text only.");
      }
      return text;
    });
  });
  if (totalButtons > 64) {
    throw new ApiError(422, "VALIDATION_FAILED", "A reply keyboard may contain at most 64 buttons.");
  }
  return {
    keyboard,
    ...(value.resize_keyboard === true ? { resize_keyboard: true } : {}),
    ...(value.one_time_keyboard === true ? { one_time_keyboard: true } : {}),
  };
}
