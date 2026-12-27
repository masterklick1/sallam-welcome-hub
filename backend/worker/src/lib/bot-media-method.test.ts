import { describe, expect, it } from "vitest";
import { resolveBotMediaKind, validateBotMediaContentType } from "./bot-media-method";

describe("Bot API media methods", () => {
  it.each([
    ["/api/v1/bot-api/sendPhoto", "IMAGE"],
    ["/api/v1/bot-api/sendVideo", "VIDEO"],
    ["/api/v1/bot-api/sendDocument", "FILE"],
    ["/api/v1/bot-api/sendAudio", "AUDIO"],
    ["/api/v1/bot-api/sendVoice", "VOICE"],
  ] as const)("resolves %s to %s", (path, kind) => {
    expect(resolveBotMediaKind(path)).toBe(kind);
  });

  it("does not resolve unknown or lookalike routes", () => {
    expect(resolveBotMediaKind("/api/v1/bot-api/sendAudio/")).toBeNull();
    expect(resolveBotMediaKind("/api/v1/bot-api/sendAnimation")).toBeNull();
  });

  it("accepts supported audio formats for sendAudio", () => {
    for (const type of ["audio/ogg", "audio/webm", "audio/mp4", "audio/mpeg", "audio/wav", "audio/flac"]) {
      expect(() => validateBotMediaContentType("AUDIO", type)).not.toThrow();
    }
  });

  it("limits sendVoice to OGG and WebM voice formats", () => {
    expect(() => validateBotMediaContentType("VOICE", "audio/ogg")).not.toThrow();
    expect(() => validateBotMediaContentType("VOICE", "audio/webm")).not.toThrow();
    expect(() => validateBotMediaContentType("VOICE", "audio/mpeg")).toThrow(/sendVoice requires/);
    expect(() => validateBotMediaContentType("VOICE", "video/webm")).toThrow(/sendVoice requires/);
  });

  it("rejects media type mismatches", () => {
    expect(() => validateBotMediaContentType("IMAGE", "application/pdf")).toThrow(/sendPhoto requires/);
    expect(() => validateBotMediaContentType("VIDEO", "audio/mp4")).toThrow(/sendVideo requires/);
    expect(() => validateBotMediaContentType("AUDIO", "application/pdf")).toThrow(/sendAudio requires/);
  });

  it("keeps document uploads governed by the existing media validator", () => {
    expect(() => validateBotMediaContentType("FILE", "application/pdf")).not.toThrow();
    expect(() => validateBotMediaContentType("FILE", "application/octet-stream")).not.toThrow();
  });
});
