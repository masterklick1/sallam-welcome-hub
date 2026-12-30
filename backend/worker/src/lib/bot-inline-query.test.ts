import { describe, expect, it, vi } from "vitest";
import { ApiError } from "./api-error";
import { normalizeInlineQueryAnswer, normalizeInlineQueryInput, createBotInlineQuery } from "./bot-inline-query";

describe("Bot inline query input", () => {
  it("accepts a bounded query and optional offset", () => {
    expect(normalizeInlineQueryInput({ query: "weather", offset: "page-2" })).toEqual({ query: "weather", offset: "page-2" });
    expect(normalizeInlineQueryInput({ query: "" })).toEqual({ query: "", offset: "" });
  });
  it("rejects unknown fields and oversized values", () => {
    expect(() => normalizeInlineQueryInput({ query: "x", chat_id: "no" })).toThrow(ApiError);
    expect(() => normalizeInlineQueryInput({ query: 42 })).toThrow(ApiError);
    expect(() => normalizeInlineQueryInput({ query: "x".repeat(257) })).toThrow(ApiError);
    expect(() => normalizeInlineQueryInput({ query: "x", offset: "x".repeat(65) })).toThrow(ApiError);
  });
});

describe("Bot inline query answer validation", () => {
  const article = { type: "article", id: "result-1", title: "Forecast", description: "Current weather", input_message_content: { message_text: "It is sunny." } };
  it("accepts article results and pagination metadata", () => {
    expect(normalizeInlineQueryAnswer({ inline_query_id: "query-id", results: [article], cache_time: 30, is_personal: true, next_offset: "next" })).toMatchObject({ results: [article], cache_time: 30, is_personal: true, next_offset: "next" });
  });
  it("allows empty results and defaults caching off", () => {
    expect(normalizeInlineQueryAnswer({ inline_query_id: "query-id", results: [] })).toMatchObject({ results: [], cache_time: 0, is_personal: false, next_offset: "" });
  });
  it("rejects duplicate IDs, unsupported types and unsafe URLs", () => {
    expect(() => normalizeInlineQueryAnswer({ results: [article, article] })).toThrow(ApiError);
    expect(() => normalizeInlineQueryAnswer({ results: [{ ...article, type: "photo" }] })).toThrow(ApiError);
    expect(() => normalizeInlineQueryAnswer({ results: [{ ...article, url: "http://example.com" }] })).toThrow(ApiError);
  });
  it("rejects malformed message content and more than 50 results", () => {
    expect(() => normalizeInlineQueryAnswer({ results: [{ ...article, input_message_content: {} }] })).toThrow(ApiError);
    expect(() => normalizeInlineQueryAnswer({ results: Array.from({ length: 51 }, (_, i) => ({ ...article, id: String(i) })) })).toThrow(ApiError);
  });
});

describe("Bot inline query creation", () => {
  it("stores a short-lived query and queues its ordered update atomically", async () => {
    const botId = "7e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f4", requesterUserId = "7e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f5";
    const createReceipt = vi.fn().mockResolvedValue({}), createUpdate = vi.fn().mockResolvedValue({});
    const transaction = vi.fn(async (callback: (tx: unknown) => unknown) => callback({
      bot: { update: vi.fn().mockResolvedValue({ nextUpdateId: 8 }) },
      botInlineQuery: { create: createReceipt }, botUpdate: { create: createUpdate },
    }));
    const db = {
      bot: { findFirst: vi.fn().mockResolvedValue({ id: botId, username: "helper_bot", webhookUrl: null, webhookSecretHash: null }) },
      user: { findFirst: vi.fn().mockResolvedValue({ id: requesterUserId, username: "person", displayName: "Person" }) },
      botInlineQuery: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }), count: vi.fn().mockResolvedValue(0) }, $transaction: transaction,
    } as never;
    const result = await createBotInlineQuery(db, botId, requesterUserId, { query: "hello" });
    expect(result).toMatchObject({ update_id: 7, delivery: "polling" });
    expect(createReceipt).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ botId, requesterUserId, query: "hello", offset: "", expiresAt: expect.any(Date) }) }));
    expect(createUpdate).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ botId, updateId: 7, type: "inline_query", payload: expect.objectContaining({ update_id: 7, type: "inline_query", query: "hello", from: { id: requesterUserId, username: "person", first_name: "Person" } }) }) }));
  });
  it("rate limits before allocating an update", async () => {
    const transaction = vi.fn();
    const db = {
      bot: { findFirst: vi.fn().mockResolvedValue({ id: "bot", username: "helper_bot" }) },
      user: { findFirst: vi.fn().mockResolvedValue({ id: "user", username: "person", displayName: "Person" }) },
      botInlineQuery: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }), count: vi.fn().mockResolvedValue(20) }, $transaction: transaction,
    } as never;
    await expect(createBotInlineQuery(db, "bot", "user", { query: "hello" })).rejects.toMatchObject({ status: 429 });
    expect(transaction).not.toHaveBeenCalled();
  });
});

describe("Bot inline query webhook signal", () => {
  async function create(webhook: boolean) {
    const tx = vi.fn(async (callback: (tx: unknown) => unknown) => callback({
      bot: { update: vi.fn().mockResolvedValue({ nextUpdateId: 12 }) },
      botInlineQuery: { create: vi.fn().mockResolvedValue({}) },
      botUpdate: { create: vi.fn().mockResolvedValue({}) },
    }));
    const rawDb = {
      bot: { findFirst: vi.fn().mockResolvedValue({
        id: "bot-id", ownerUserId: "owner-id", username: "helper_bot",
        webhookUrl: webhook ? "https://hooks.example.test/bot" : null,
        webhookSecretHash: webhook ? "a".repeat(64) : null,
      }) },
      user: { findFirst: vi.fn().mockResolvedValue({ id: "requester-id", username: "person", displayName: "Person" }) },
      botInlineQuery: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }), count: vi.fn().mockResolvedValue(0) },
      $transaction: tx,
    };
    return { db: rawDb as never, findBot: rawDb.bot.findFirst };
  }

  it("returns the owner as an internal signal for a configured webhook", async () => {
    const state = await create(true);
    const result = await createBotInlineQuery(state.db, "bot-id", "requester-id", { query: "hello" });
    expect(result).toMatchObject({ delivery: "webhook", _webhookOwnerUserId: "owner-id" });
    expect(state.findBot).toHaveBeenCalledWith(expect.objectContaining({
      select: expect.objectContaining({ ownerUserId: true }),
    }));
  });

  it("does not return a webhook owner for polling delivery", async () => {
    const state = await create(false);
    const result = await createBotInlineQuery(state.db, "bot-id", "requester-id", { query: "hello" });
    expect(result).toMatchObject({ delivery: "polling", _webhookOwnerUserId: null });
  });
});
