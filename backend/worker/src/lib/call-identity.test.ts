import { describe, expect, it } from "vitest";
import { isHumanCallPair } from "./call-identity";

describe("call participant identity isolation", () => {
  const humanA = "00000000-0000-4000-8000-000000000001";
  const humanB = "00000000-0000-4000-8000-000000000002";
  const bot = "00000000-0000-4000-8000-000000000003";

  it("allows exactly two human members", () => {
    expect(isHumanCallPair([
      { userId: humanA, user: { isBot: false } },
      { userId: humanB, user: { isBot: false } },
    ], humanA, humanB)).toBe(true);
  });

  it("rejects a bot as either call participant", () => {
    expect(isHumanCallPair([
      { userId: humanA, user: { isBot: false } },
      { userId: bot, user: { isBot: true } },
    ], humanA, bot)).toBe(false);
  });

  it("rejects extra, duplicate, or mismatched participants", () => {
    expect(isHumanCallPair([
      { userId: humanA, user: { isBot: false } },
      { userId: humanB, user: { isBot: false } },
      { userId: bot, user: { isBot: true } },
    ], humanA, humanB)).toBe(false);
    expect(isHumanCallPair([
      { userId: humanA, user: { isBot: false } },
      { userId: humanA, user: { isBot: false } },
    ], humanA, humanB)).toBe(false);
  });
});
