import { describe, expect, it } from "vitest";
import { ApiError } from "./api-error";
import { normalizeBotChatAction } from "./bot-chat-action";

const chatId = "123e4567-e89b-42d3-a456-426614174000";

describe("Bot API chat actions", () => {
  it("accepts the typing action and normalizes the chat ID", () => {
    expect(normalizeBotChatAction({ chat_id: ` ${chatId} `, action: "typing" }))
      .toEqual({ chat_id: chatId, action: "typing" });
  });

  it("rejects non-object payloads", () => {
    for (const value of [null, [], "typing", 42]) {
      expect(() => normalizeBotChatAction(value)).toThrow(ApiError);
    }
  });

  it("requires a valid UUID chat_id", () => {
    for (const value of ["", "not-a-chat", 42, null]) {
      expect(() => normalizeBotChatAction({ chat_id: value, action: "typing" })).toThrow(ApiError);
    }
  });

  it("rejects unsupported action names", () => {
    for (const action of ["upload_photo", "record_video", "cancel", ""]) {
      expect(() => normalizeBotChatAction({ chat_id: chatId, action })).toThrow(/Only the "typing"/);
    }
  });

  it("rejects unknown fields rather than silently accepting them", () => {
    expect(() => normalizeBotChatAction({ chat_id: chatId, action: "typing", user_id: chatId }))
      .toThrow(/unsupported fields/);
  });
});
