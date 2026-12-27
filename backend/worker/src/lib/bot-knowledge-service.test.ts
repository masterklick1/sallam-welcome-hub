import { describe, expect, it } from "vitest";
import { rankBotKnowledgeChunks, tokenizeBotKnowledgeQuery } from "./bot-knowledge-service";

describe("rankBotKnowledgeChunks", () => {
  const rows = [
    { content: "General company overview", document: { fileName: "general.txt" } },
    { content: "SALLAM bot API supports webhook and polling", document: { fileName: "api.txt" } },
    { content: "Webhook retries use exponential backoff", document: { fileName: "retries.txt" } },
  ];

  it("ranks chunks by matching query terms and respects the result limit", () => {
    expect(rankBotKnowledgeChunks(rows, "SALLAM webhook API", 2).map((row) => row.document.fileName))
      .toEqual(["api.txt", "retries.txt"]);
  });

  it("returns no chunks for stopword-only or empty queries", () => {
    expect(rankBotKnowledgeChunks(rows, "что это для")).toEqual([]);
    expect(rankBotKnowledgeChunks(rows, "")).toEqual([]);
  });

  it("tokenizes Cyrillic, Arabic, Persian, and CJK queries without ASCII assumptions", () => {
    expect(tokenizeBotKnowledgeQuery("Маълумоти Тоҷикистон")).toContain("тоҷикистон");
    expect(tokenizeBotKnowledgeQuery("معلومات تاجیکستان").some((term) => term.includes("تاجیکستان"))).toBe(true);
    expect(tokenizeBotKnowledgeQuery("你好世界")).toEqual(["你好", "好世", "世界"]);
    expect(tokenizeBotKnowledgeQuery("こんにちは")).toContain("こん");
    expect(tokenizeBotKnowledgeQuery("안녕하세요")).toContain("안녕");
  });

  it("does not return unrelated chunks", () => {
    expect(rankBotKnowledgeChunks(rows, "payments invoices")).toEqual([]);
  });
});
