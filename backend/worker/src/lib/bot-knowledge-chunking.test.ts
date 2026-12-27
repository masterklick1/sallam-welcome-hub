import { describe, expect, it } from "vitest";
import { chunkBotKnowledgeText } from "./bot-knowledge-chunking";

describe("chunkBotKnowledgeText", () => {
  it("normalizes whitespace and returns no chunks for empty content", () => {
    expect(chunkBotKnowledgeText(" \r\n\t ")).toEqual([]);
    expect(chunkBotKnowledgeText("  First\r\n\r\nSecond\tparagraph  ")).toEqual([
      "First",
      "Second paragraph",
    ]);
  });

  it("keeps every chunk within the configured size", () => {
    const text = Array.from({ length: 80 }, (_, index) => `paragraph ${index} with useful content`).join("\n\n");
    const chunks = chunkBotKnowledgeText(text, { chunkSize: 240, overlap: 30 });
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((chunk) => chunk.length <= 240)).toBe(true);
    expect(chunks.join("\n\n")).toContain("paragraph 79");
  });

  it("overlaps long text so boundaries do not discard context", () => {
    const text = Array.from({ length: 120 }, (_, index) => `word${index}`).join(" ");
    const chunks = chunkBotKnowledgeText(text, { chunkSize: 160, overlap: 30 });
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((chunk) => chunk.length <= 160)).toBe(true);
    expect(chunks[0]).toContain("word0");
    expect(chunks[1]).toContain("word");
    expect(chunks.join(" ")).toContain("word119");
  });

  it("rejects invalid chunk and overlap settings", () => {
    expect(() => chunkBotKnowledgeText("text", { chunkSize: 20 })).toThrow(RangeError);
    expect(() => chunkBotKnowledgeText("text", { overlap: 1800 })).toThrow(RangeError);
  });
});
