import { describe, expect, it, vi } from "vitest";
import { decodeSallamStickerPayload, encodeSallamStickerPayload, isSallamStickerImage } from "../../sallam/src/lib/sallam-sticker";

vi.mock("../../sallam/src/lib/i18n", () => ({ t: (key: string) => key }));

type Mapped = { stickerId?: string; text: string; deleted?: boolean };
import { mapSallamMessageToMessage } from "../../sallam/src/lib/sallam-chat-adapter";

const base = {
  id: "sticker-message", conversationId: "chat-1", senderId: "peer", kind: "TEXT" as const,
  createdAt: "2026-12-25T10:00:00.000Z",
  sender: { id: "peer", username: "peer", displayName: "Peer", sallamGoNumber: "+999000000001" },
};

describe("SALLAM sticker message contract", () => {
  it("round-trips sticker identifiers without changing ordinary message text", () => {
    const payload = encodeSallamStickerPayload("/stickers/laugh-tears.svg");
    expect(decodeSallamStickerPayload(payload)).toBe("/stickers/laugh-tears.svg");
    expect(decodeSallamStickerPayload("hello")).toBeNull();
    expect(decodeSallamStickerPayload(null)).toBeNull();
  });

  it("maps a sticker payload to a sticker message instead of exposing its transport text", () => {
    const payload = encodeSallamStickerPayload("/stickers/laugh-tears.svg");
    const mapped = mapSallamMessageToMessage({ ...base, text: payload }, "me");
    expect(mapped.stickerId).toBe("/stickers/laugh-tears.svg");
    expect(mapped.text).toBe("");
  });

  it("does not restore sticker content after a message is deleted", () => {
    const payload = encodeSallamStickerPayload("/stickers/laugh-tears.svg");
    const mapped = mapSallamMessageToMessage({ ...base, text: payload, deletedAt: "2026-12-25T10:01:00.000Z" }, "me");
    expect(mapped.stickerId).toBeUndefined();
    expect(mapped.deleted).toBe(true);
    expect(mapped.text).toBe("msg.deleted");
  });

  it("accepts safe local and HTTPS sticker artwork paths only", () => {
    expect(isSallamStickerImage("/stickers/laugh-tears.svg")).toBe(true);
    expect(isSallamStickerImage("/stickers/fox/02_laugh.png")).toBe(true);
    expect(isSallamStickerImage("/stickers/fox/subfolder/02_laugh.png")).toBe(true);
    expect(isSallamStickerImage("https://cdn.example.com/sticker.webp")).toBe(true);
    expect(isSallamStickerImage("//evil.example/sticker.svg")).toBe(false);
    expect(isSallamStickerImage("javascript:alert(1)")).toBe(false);
    expect(isSallamStickerImage("https://user:pass@cdn.example.com/sticker.webp")).toBe(false);
    expect(isSallamStickerImage("/private/sticker.svg")).toBe(false);
    expect(isSallamStickerImage("/stickers/../private.svg")).toBe(false);
  });

  it("rejects malformed and oversized sticker payloads", () => {
    expect(decodeSallamStickerPayload("sallam-sticker:v1:%E0%A4%A")).toBeNull();
    expect(() => encodeSallamStickerPayload("x".repeat(2049))).toThrow();
  });
});
