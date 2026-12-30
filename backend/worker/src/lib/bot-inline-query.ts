import type { PrismaClient } from "../generated/prisma/client";
import { ApiError } from "./api-error";
type Db = PrismaClient;
type InlineArticle = { type: "article"; id: string; title: string; description?: string; url?: string; input_message_content: { message_text: string } };
const record = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

export function normalizeInlineQueryInput(value: unknown): { query: string; offset: string } {
  if (!record(value) || Object.keys(value).some((key) => !["query", "offset"].includes(key))) throw new ApiError(422, "VALIDATION_FAILED", "Inline query details are invalid.");
  if (typeof value.query !== "string" || value.query.length > 256) throw new ApiError(422, "VALIDATION_FAILED", "query must contain at most 256 characters.");
  if (value.offset !== undefined && (typeof value.offset !== "string" || value.offset.length > 64)) throw new ApiError(422, "VALIDATION_FAILED", "offset must contain at most 64 characters.");
  return { query: value.query, offset: typeof value.offset === "string" ? value.offset : "" };
}

export function normalizeInlineQueryAnswer(value: unknown): { results: InlineArticle[]; cache_time: number; is_personal: boolean; next_offset: string } {
  if (!record(value) || Object.keys(value).some((key) => !["inline_query_id", "results", "cache_time", "is_personal", "next_offset"].includes(key))) throw new ApiError(422, "VALIDATION_FAILED", "Inline query answer contains unsupported fields.");
  if (!Array.isArray(value.results) || value.results.length > 50) throw new ApiError(422, "VALIDATION_FAILED", "results must be an array with at most 50 entries.");
  const seen = new Set<string>();
  const results = value.results.map((entry): InlineArticle => {
    if (!record(entry) || Object.keys(entry).some((key) => !["type", "id", "title", "description", "url", "input_message_content"].includes(key))) throw new ApiError(422, "VALIDATION_FAILED", "Each inline result must be a supported article.");
    const id = typeof entry.id === "string" ? entry.id : "";
    const title = typeof entry.title === "string" ? entry.title.trim() : "";
    const content = entry.input_message_content;
    if (entry.type !== "article" || !/^[A-Za-z0-9._:-]{1,64}$/.test(id) || seen.has(id) || !title || title.length > 128 ||
        !record(content) || Object.keys(content).some((key) => key !== "message_text") ||
        typeof content.message_text !== "string" || !content.message_text.trim() || content.message_text.length > 4000) {
      throw new ApiError(422, "VALIDATION_FAILED", "Inline article requires a unique id, title and message_text (1–4000 characters).");
    }
    seen.add(id);
    if (entry.description !== undefined && (typeof entry.description !== "string" || entry.description.length > 256)) throw new ApiError(422, "VALIDATION_FAILED", "Inline result description must contain at most 256 characters.");
    let url: string | undefined;
    if (entry.url !== undefined) {
      if (typeof entry.url !== "string" || entry.url.length > 2048) throw new ApiError(422, "VALIDATION_FAILED", "Inline result URL is invalid.");
      try { const parsed = new URL(entry.url); if (parsed.protocol !== "https:" || parsed.username || parsed.password) throw new Error("invalid"); url = parsed.toString(); }
      catch { throw new ApiError(422, "VALIDATION_FAILED", "Inline result URL must use HTTPS."); }
    }
    return { type: "article", id, title, ...(typeof entry.description === "string" ? { description: entry.description } : {}), ...(url ? { url } : {}), input_message_content: { message_text: content.message_text } };
  });
  const cacheTime: unknown = value.cache_time === undefined ? 0 : value.cache_time;
  if (typeof cacheTime !== "number" || !Number.isInteger(cacheTime) || cacheTime < 0 || cacheTime > 300) throw new ApiError(422, "VALIDATION_FAILED", "cache_time must be an integer from 0 to 300.");
  if (value.is_personal !== undefined && typeof value.is_personal !== "boolean") throw new ApiError(422, "VALIDATION_FAILED", "is_personal must be a boolean.");
  if (value.next_offset !== undefined && (typeof value.next_offset !== "string" || value.next_offset.length > 64)) throw new ApiError(422, "VALIDATION_FAILED", "next_offset must contain at most 64 characters.");
  return { results, cache_time: cacheTime as number, is_personal: value.is_personal === true, next_offset: typeof value.next_offset === "string" ? value.next_offset : "" };
}

export async function createBotInlineQuery(db: Db, botId: string, requesterUserId: string, value: unknown) {
  const input = normalizeInlineQueryInput(value);
  const [bot, requester] = await Promise.all([
    db.bot.findFirst({ where: { id: botId, isActive: true, runtimeUser: { is: { isActive: true, isBot: true } }, owner: { is: { isActive: true, isBot: false } } }, select: { id: true, ownerUserId: true, username: true, webhookUrl: true, webhookSecretHash: true } }),
    db.user.findFirst({ where: { id: requesterUserId, isActive: true, isBot: false }, select: { id: true, username: true, displayName: true } }),
  ]);
  if (!bot) throw new ApiError(404, "NOT_FOUND", "Bot not found.");
  if (!requester) throw new ApiError(401, "UNAUTHORIZED", "A human SALLAM session is required.");
  const now = new Date();
  await db.botInlineQuery.deleteMany({ where: { expiresAt: { lt: now } } });
  const recentCount = await db.botInlineQuery.count({ where: { botId, requesterUserId, createdAt: { gte: new Date(now.getTime() - 60_000) } } });
  if (recentCount >= 20) throw new ApiError(429, "RATE_LIMITED", "Too many inline queries. Try again shortly.");
  const queryId = crypto.randomUUID();
  const expiresAt = new Date(now.getTime() + 15 * 60_000);
  const saved = await db.$transaction(async (tx) => {
    const allocated = await tx.bot.update({ where: { id: botId }, data: { nextUpdateId: { increment: 1 } }, select: { nextUpdateId: true } });
    const updateId = allocated.nextUpdateId - 1;
    const payload = { update_id: updateId, type: "inline_query", id: queryId, from: { id: requester.id, username: requester.username, first_name: requester.displayName }, query: input.query, offset: input.offset };
    await tx.botInlineQuery.create({ data: { botId, queryId, requesterUserId, query: input.query, offset: input.offset, expiresAt } });
    await tx.botUpdate.create({ data: { botId, updateId, type: "inline_query", payload } });
    return { updateId };
  });
  const webhookConfigured = Boolean(bot.webhookUrl && bot.webhookSecretHash);
  return { inline_query_id: queryId, update_id: saved.updateId, expires_at: expiresAt.toISOString(), delivery: webhookConfigured ? "webhook" : "polling", _webhookOwnerUserId: webhookConfigured ? bot.ownerUserId : null };
}
