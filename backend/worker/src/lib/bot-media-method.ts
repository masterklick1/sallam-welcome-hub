import { ApiError } from "./api-error";

export type BotMediaKind = "IMAGE" | "VIDEO" | "FILE" | "AUDIO" | "VOICE";

const MEDIA_METHODS: Record<string, BotMediaKind> = {
  "/api/v1/bot-api/sendPhoto": "IMAGE",
  "/api/v1/bot-api/sendVideo": "VIDEO",
  "/api/v1/bot-api/sendDocument": "FILE",
  "/api/v1/bot-api/sendAudio": "AUDIO",
  "/api/v1/bot-api/sendVoice": "VOICE",
};

export function resolveBotMediaKind(pathname: string): BotMediaKind | null {
  return MEDIA_METHODS[pathname] ?? null;
}

export function validateBotMediaContentType(kind: BotMediaKind, contentType: string): void {
  const valid = kind === "IMAGE" ? contentType.startsWith("image/")
    : kind === "VIDEO" ? contentType.startsWith("video/")
      : kind === "AUDIO" ? contentType.startsWith("audio/")
        : kind === "VOICE" ? ["audio/ogg", "audio/webm"].includes(contentType)
          : true;
  if (valid) return;
  const method = kind === "IMAGE" ? "sendPhoto"
    : kind === "VIDEO" ? "sendVideo"
      : kind === "AUDIO" ? "sendAudio"
        : kind === "VOICE" ? "sendVoice" : "sendDocument";
  const expected = kind === "IMAGE" ? "an image file"
    : kind === "VIDEO" ? "a video file"
      : kind === "AUDIO" ? "an audio file"
        : kind === "VOICE" ? "an OGG or WebM voice recording"
          : "a supported document";
  throw new ApiError(415, "UNSUPPORTED_MEDIA_TYPE", `${method} requires ${expected}.`);
}
