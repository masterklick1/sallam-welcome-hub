import { describe, expect, it, vi } from "vitest";
import { BotKnowledgeService, rankBotKnowledgeChunks, searchBotKnowledge, tokenizeBotKnowledgeQuery } from "./bot-knowledge-service";
import { BOT_KNOWLEDGE_EMBEDDING_DIMENSIONS, encodeVector } from "./bot-knowledge-embeddings";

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

describe("BotKnowledgeService.backfill", () => {
  it("uses the default limit and indexes only the owned bot's READY missing chunks", async () => {
    const chunk = { id: "chunk-1", content: "Backfill content" };
    const db = {
      bot: { findFirst: vi.fn(async () => ({ id: "bot-1" })) },
      botKnowledgeChunk: { findMany: vi.fn(async () => [chunk]) },
      botKnowledgeEmbedding: { createMany: vi.fn(async () => ({ count: 1 })) },
    };
    const ai = { run: vi.fn(async () => ({ data: [Array.from({ length: BOT_KNOWLEDGE_EMBEDDING_DIMENSIONS }, (_, i) => i === 0 ? 1 : 0)] })) };
    const service = new BotKnowledgeService(db as never, {} as R2Bucket, "owner-1", ai);
    const result = await service.backfill("bot-1");
    expect(db.botKnowledgeChunk.findMany).toHaveBeenCalledWith(expect.objectContaining({ take: 50, where: { botId: "bot-1", document: { status: "READY" }, embedding: { is: null } } }));
    expect(result).toEqual({ bot_id: "bot-1", scanned: 1, indexed: 1, remainingUnknown: false });
  });

  it("rejects limits outside 1..200 and does not access another owner's bot", async () => {
    const db = { bot: { findFirst: vi.fn(async () => null) }, botKnowledgeChunk: { findMany: vi.fn() }, botKnowledgeEmbedding: { createMany: vi.fn() } };
    const service = new BotKnowledgeService(db as never, {} as R2Bucket, "owner-1", { run: vi.fn() });
    await expect(service.backfill("foreign-bot", 1)).rejects.toMatchObject({ status: 404, code: "NOT_FOUND" });
    expect(db.botKnowledgeChunk.findMany).not.toHaveBeenCalled();
    db.bot.findFirst.mockResolvedValue({ id: "bot-1" } as never);
    await expect(service.backfill("bot-1", 201)).rejects.toMatchObject({ status: 422, code: "VALIDATION_FAILED" });
    await expect(service.backfill("bot-1", 0)).rejects.toMatchObject({ status: 422, code: "VALIDATION_FAILED" });
    expect(db.botKnowledgeChunk.findMany).not.toHaveBeenCalled();
  });
});

describe("searchBotKnowledge", () => {

  it("falls back to lexical results when query embeddings fail", async () => {
    const lexicalRow = { id: "lexical-1", content: "quantum fox facts", document: { fileName: "facts.txt" } };
    const db = {
      botKnowledgeChunk: { findMany: vi.fn(async () => [lexicalRow]) },
      botKnowledgeEmbedding: { findMany: vi.fn() },
    } as unknown as Parameters<typeof searchBotKnowledge>[0];
    const ai = { run: vi.fn(async () => { throw new Error("AI unavailable"); }) };
    const result = await searchBotKnowledge(db, "bot-1", "quantum fox", ai);
    expect(result).toContain("quantum fox facts");
    expect(db.botKnowledgeEmbedding.findMany).not.toHaveBeenCalled();
  });

  it("finds semantic-only matches and scopes candidates to READY chunks of the requested bot", async () => {
    const semanticChunk = {
      id: "semantic-1", botId: "bot-1", content: "A vulpine animal navigates by scent and landmarks.",
      document: { fileName: "animals.txt" },
    };
    const foreignChunk = {
      id: "foreign-1", botId: "bot-2", content: "A foreign bot secret.",
      document: { fileName: "foreign.txt" },
    };
    const embeddingFindMany = vi.fn(async (_args: { where: unknown }) => [
      { chunkId: semanticChunk.id, vector: encodeVector(Array.from({ length: BOT_KNOWLEDGE_EMBEDDING_DIMENSIONS }, (_, i) => i === 0 ? 1 : 0)), chunk: semanticChunk },
      { chunkId: foreignChunk.id, vector: encodeVector(Array.from({ length: BOT_KNOWLEDGE_EMBEDDING_DIMENSIONS }, (_, i) => i === 0 ? 1 : 0)), chunk: foreignChunk },
    ]);
    const db = {
      botKnowledgeChunk: { findMany: vi.fn(async () => []) },
      botKnowledgeEmbedding: { findMany: embeddingFindMany },
    } as unknown as Parameters<typeof searchBotKnowledge>[0];
    const ai = { run: vi.fn(async () => ({
      data: [Array.from({ length: BOT_KNOWLEDGE_EMBEDDING_DIMENSIONS }, (_, i) => i === 0 ? 1 : 0)],
    })) };

    const result = await searchBotKnowledge(db, "bot-1", "where does it find its way?", ai);
    expect(result).toContain("vulpine animal");
    expect(result).not.toContain("foreign bot secret");
    const where = embeddingFindMany.mock.calls[0]?.[0].where;
    expect(where).toMatchObject({
      botId: "bot-1",
      model: expect.any(String),
      chunk: { botId: "bot-1", document: { status: "READY" } },
    });
  });

  it("keeps an uploaded document READY when embedding generation fails", async () => {
    const chunk = { id: "chunk-1", content: "knowledge content" };
    const db = {
      bot: { findFirst: vi.fn(async () => ({ id: "bot-1" })) },
      botKnowledgeDocument: {
        count: vi.fn(async () => 0),
        create: vi.fn(async () => ({
          id: "doc-1", fileName: "facts.txt", mimeType: "text/plain", sizeBytes: 17,
          status: "READY", createdAt: new Date("2027-01-01T00:00:00Z"), chunks: [chunk],
        })),
      },
      botKnowledgeEmbedding: { createMany: vi.fn() },
    };
    const bucket = { put: vi.fn(async () => undefined), delete: vi.fn(async () => undefined) };
    const ai = { run: vi.fn(async () => { throw new Error("AI quota exhausted"); }) };
    const service = new BotKnowledgeService(
      db as unknown as ConstructorParameters<typeof BotKnowledgeService>[0],
      bucket as unknown as R2Bucket,
      "owner-1",
      ai,
    );
    const file = new File(["knowledge content"], "facts.txt", { type: "text/plain" });
    const result = await service.upload("bot-1", file);
    expect(result.status).toBe("READY");
    expect(result.chunks).toBe(1);
    expect(db.botKnowledgeDocument.create).toHaveBeenCalled();
  });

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
