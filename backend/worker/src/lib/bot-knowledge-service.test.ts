import { describe, expect, it } from "vitest";
import { rankBotKnowledgeChunks } from "./bot-knowledge-service";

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

  it("does not return unrelated chunks", () => {
    expect(rankBotKnowledgeChunks(rows, "payments invoices")).toEqual([]);
  });
});
