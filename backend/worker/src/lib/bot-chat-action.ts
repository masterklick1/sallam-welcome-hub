import { ApiError } from "./api-error";

export type BotChatAction = {
  chat_id: string;
  action: "typing";
};

/**
 * The first Bot API chat action intentionally supports only "typing".
 * Other Telegram-style upload actions are not exposed until SALLAM has
 * corresponding user-visible states.
 */
export function normalizeBotChatAction(value: unknown): BotChatAction {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new ApiError(422, "VALIDATION_FAILED", "Chat action details are invalid.");
  }
  const input = value as Record<string, unknown>;
  if (Object.keys(input).some((key) => key !== "chat_id" && key !== "action")) {
    throw new ApiError(422, "VALIDATION_FAILED", "Chat action contains unsupported fields.");
  }
  const chatId = typeof input.chat_id === "string" ? input.chat_id.trim() : "";
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(chatId)) {
    throw new ApiError(422, "VALIDATION_FAILED", "A valid chat_id is required.");
  }
  if (input.action !== "typing") {
    throw new ApiError(422, "VALIDATION_FAILED", 'Only the "typing" chat action is currently supported.');
  }
  return { chat_id: chatId, action: "typing" };
}
