import { describe, expect, it, vi } from "vitest";
import { rankBotKnowledgeChunks, searchBotKnowledge, tokenizeBotKnowledgeQuery } from "./bot-knowledge-service";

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

describe("searchBotKnowledge", () => {
  it("keeps rare-term matches even when common-term matches fill their own candidate window", async () => {
    const commonRows = Array.from({ length: 40 }, (_, index) => ({
      id: `common-${index}`,
      content: `common term filler ${index}`,
      document: { fileName: "early.txt" },
    }));
    const rareRow = {
      id: "late-rare-match",
      content: "common needle-specific answer from a later document",
      document: { fileName: "later.txt" },
    };
    const findMany = vi.fn(async (args: { where: { content: { contains: string } } }) =>
      args.where.content.contains === "common" ? commonRows : [rareRow],
    );
    const db = {
      botKnowledgeChunk: { findMany },
    } as unknown as Parameters<typeof searchBotKnowledge>[0];

    const result = await searchBotKnowledge(db, "bot-1", "common needle");

    expect(findMany).toHaveBeenCalledTimes(2);
    expect(result).toContain("[Source 1: later.txt]");
    expect(result).toContain("needle-specific answer");
  });
});
