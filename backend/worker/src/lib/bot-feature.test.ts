import { describe, expect, it } from "vitest";
import { isBotRuntimeEnabled } from "./bot-feature";

describe("isBotRuntimeEnabled", () => {
  it("enables bot routes only for the exact true value", () => {
    expect(isBotRuntimeEnabled("true")).toBe(true);
    expect(isBotRuntimeEnabled(undefined)).toBe(false);
    expect(isBotRuntimeEnabled("false")).toBe(false);
    expect(isBotRuntimeEnabled("TRUE")).toBe(false);
    expect(isBotRuntimeEnabled("1")).toBe(false);
  });
});
