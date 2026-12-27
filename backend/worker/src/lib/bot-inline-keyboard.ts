import { ApiError } from "./api-error";

export type InlineKeyboardButton =
  | { text: string; callback_data: string }
  | { text: string; url: string };
export type InlineKeyboardMarkup = { inline_keyboard: InlineKeyboardButton[][] };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Validates the intentionally small, safe first version of Bot API inline keyboards. */
export function normalizeInlineKeyboard(value: unknown): InlineKeyboardMarkup {
  if (!isRecord(value) || Object.keys(value).length !== 1 || !Array.isArray(value.inline_keyboard)) {
    throw new ApiError(422, "VALIDATION_FAILED", "reply_markup must contain only an inline_keyboard array.");
  }
  const rows = value.inline_keyboard;
  if (rows.length < 1 || rows.length > 8) {
    throw new ApiError(422, "VALIDATION_FAILED", "inline_keyboard must contain 1–8 rows.");
  }
  let totalButtons = 0;
  const normalized = rows.map((row) => {
    if (!Array.isArray(row) || row.length < 1 || row.length > 8) {
      throw new ApiError(422, "VALIDATION_FAILED", "Each inline keyboard row must contain 1–8 buttons.");
    }
    totalButtons += row.length;
    return row.map((button): InlineKeyboardButton => {
      if (!isRecord(button)) throw new ApiError(422, "VALIDATION_FAILED", "Each inline keyboard button must be an object.");
      const keys = Object.keys(button);
      if (keys.some((key) => key !== "text" && key !== "callback_data" && key !== "url")) {
        throw new ApiError(422, "VALIDATION_FAILED", "Inline keyboard button contains unsupported fields.");
      }
      const text = typeof button.text === "string" ? button.text.trim() : "";
      const hasCallbackData = Object.prototype.hasOwnProperty.call(button, "callback_data");
      const hasUrl = Object.prototype.hasOwnProperty.call(button, "url");
      const callbackData = typeof button.callback_data === "string" ? button.callback_data : "";
      const rawUrl = typeof button.url === "string" ? button.url.trim() : "";
      if (!text || text.length > 64 || hasCallbackData === hasUrl || (hasCallbackData && !callbackData) || (hasUrl && !rawUrl)) {
        throw new ApiError(422, "VALIDATION_FAILED", "Each button needs text and exactly one callback_data or HTTPS url.");
      }
      if (callbackData) {
        if (new TextEncoder().encode(callbackData).byteLength > 64) {
          throw new ApiError(422, "VALIDATION_FAILED", "callback_data must be 1–64 UTF-8 bytes.");
        }
        return { text, callback_data: callbackData };
      }
      let parsed: URL;
      try { parsed = new URL(rawUrl); } catch { throw new ApiError(422, "VALIDATION_FAILED", "Inline keyboard URL is invalid."); }
      if (parsed.protocol !== "https:" || !parsed.hostname || parsed.username || parsed.password || rawUrl.length > 2048) {
        throw new ApiError(422, "VALIDATION_FAILED", "Inline keyboard URLs must be valid HTTPS links.");
      }
      return { text, url: parsed.toString() };
    });
  });
  if (totalButtons > 64) throw new ApiError(422, "VALIDATION_FAILED", "An inline keyboard may contain at most 64 buttons.");
  return { inline_keyboard: normalized };
}

export function hasInlineKeyboardCallback(markup: unknown, callbackData: string): boolean {
  if (!isRecord(markup) || !Array.isArray(markup.inline_keyboard)) return false;
  return markup.inline_keyboard.some((row) => Array.isArray(row) && row.some((button) =>
    isRecord(button) && button.callback_data === callbackData));
}
