import type { PrismaClient } from "../generated/prisma/client";
import { ApiError } from "./api-error";
import { chunkBotKnowledgeText } from "./bot-knowledge-chunking";
import { extractDocxText, extractPdfText } from "./bot-knowledge-extract";
import type { TranslationAI } from "./translation";

const MAX_DOCUMENT_BYTES = 1024 * 1024;
const MAX_DOCUMENTS_PER_BOT = 50;
const TXT_MIME = "text/plain";
const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const PDF_MIME = "application/pdf";
type Db = PrismaClient;

function safeFileName(value: string): string {
  const name = value.normalize("NFKC").replace(/[\\/\\\\\\x00-\\x1f\\x7f]/g, "_").trim().slice(0, 180);
  return name || "knowledge.txt";
}

const STOP_WORDS = new Set(["это", "как", "что", "для", "или", "при", "про", "the", "and", "for", "with", "that", "this", "from", "are", "was"]);

const CJK_RUN = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+/gu;

/** Unicode-aware query terms; CJK text is split into overlapping bigrams. */
export function tokenizeBotKnowledgeQuery(query: string): string[] {
  const normalized = query.normalize("NFKC").toLocaleLowerCase();
  const terms = new Set<string>();
  for (const match of normalized.matchAll(CJK_RUN)) {
    const chars = Array.from(match[0]);
    if (chars.length === 1) terms.add(chars[0]!);
    for (let index = 0; index < chars.length - 1; index++) {
      terms.add(chars.slice(index, index + 2).join(""));
    }
  }
  const withoutCjk = normalized.replace(CJK_RUN, " ");
  for (const term of withoutCjk.match(/[\p{L}\p{N}]{2,}/gu) ?? []) {
    if (!STOP_WORDS.has(term)) terms.add(term);
  }
  return [...terms].slice(0, 8);
}

export type BotKnowledgeSearchRow = { content: string; document: { fileName: string } };

/** Selects a small set of relevant, ready chunks without ever crossing bot boundaries. */
export function rankBotKnowledgeChunks<T extends BotKnowledgeSearchRow>(
  rows: T[],
  query: string,
  limit = 4,
): T[] {
  const terms = tokenizeBotKnowledgeQuery(query);
  if (!terms.length || !Number.isInteger(limit) || limit < 1) return [];
  return rows.map((row, index) => {
    const haystack = row.content.normalize("NFKC").toLocaleLowerCase();
    const score = terms.reduce((total, term) => total + (haystack.includes(term) ? 1 : 0), 0);
    return { row, index, score };
  }).filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, limit)
    .map((item) => item.row);
}

export async function searchBotKnowledge(
  db: Db,
  botId: string,
  query: string,
): Promise<string> {
  const terms = tokenizeBotKnowledgeQuery(query);
  if (!terms.length) return "";
  // Query each term independently so a common term cannot fill the entire
  // candidate window before rarer, more discriminative terms are considered.
  // At most eight terms are produced by tokenizeBotKnowledgeQuery, with a
  // hard cap of 40 rows per term (320 candidates total).
  const candidateGroups = await Promise.all(terms.map((term) =>
    db.botKnowledgeChunk.findMany({
      where: {
        botId,
        document: { status: "READY" },
        content: { contains: term, mode: "insensitive" as const },
      },
      orderBy: [{ documentId: "asc" }, { chunkIndex: "asc" }],
      take: 40,
      select: { id: true, content: true, document: { select: { fileName: true } } },
    }),
  ));
  const uniqueRows = new Map<string, (typeof candidateGroups)[number][number]>();
  for (const group of candidateGroups) {
    for (const row of group) uniqueRows.set(row.id, row);
  }
  const selected = rankBotKnowledgeChunks([...uniqueRows.values()], query, 4);
  if (!selected.length) return "";
  return selected.map((row, index) =>
    `[Source ${index + 1}: ${row.document.fileName}]\n${row.content.slice(0, 1800)}`,
  ).join("\n\n").slice(0, 8000);
}

export class BotKnowledgeService {
  constructor(
    private readonly db: Db,
    private readonly bucket: R2Bucket,
    private readonly ownerUserId: string,
    private readonly ai?: TranslationAI,
  ) {}

  private async ownedBot(botId: string) {
    const bot = await this.db.bot.findFirst({
      where: { id: botId, ownerUserId: this.ownerUserId, isActive: true },
      select: { id: true },
    });
    if (!bot) throw new ApiError(404, "NOT_FOUND", "Bot not found.");
    return bot;
  }

  async list(botId: string) {
    await this.ownedBot(botId);
    const documents = await this.db.botKnowledgeDocument.findMany({
      where: { botId },
      orderBy: { createdAt: "desc" },
      select: { id: true, fileName: true, mimeType: true, sizeBytes: true, status: true, errorMessage: true, createdAt: true, _count: { select: { chunks: true } } },
    });
    return documents.map((document) => ({
      id: document.id,
      file_name: document.fileName,
      mime_type: document.mimeType,
      size_bytes: document.sizeBytes,
      status: document.status,
      error: document.errorMessage,
      chunks: document._count.chunks,
      created_at: document.createdAt.toISOString(),
    }));
  }

  async upload(botId: string, file: File) {
    const bot = await this.ownedBot(botId);
    if (!(file instanceof File) || file.size <= 0) {
      throw new ApiError(422, "VALIDATION_FAILED", "A non-empty TXT, DOCX, or PDF file is required.");
    }
    if (file.size > MAX_DOCUMENT_BYTES) {
      throw new ApiError(413, "PAYLOAD_TOO_LARGE", "Knowledge text files are limited to 1 MB.");
    }
    const mimeType = file.type.toLowerCase().split(";")[0] ?? "";
    const extension = file.name.toLowerCase().split(".").pop();
    const isTxt = extension === "txt" && (!mimeType || mimeType === TXT_MIME);
    const isDocx = extension === "docx" && (!mimeType || mimeType === DOCX_MIME);
    const isPdf = extension === "pdf" && (!mimeType || mimeType === PDF_MIME);
    if (!isTxt && !isDocx && !isPdf) {
      throw new ApiError(415, "UNSUPPORTED_MEDIA_TYPE", "Only UTF-8 .txt, .docx, and text-based .pdf knowledge files are supported.");
    }
    const count = await this.db.botKnowledgeDocument.count({ where: { botId: bot.id } });
    if (count >= MAX_DOCUMENTS_PER_BOT) {
      throw new ApiError(409, "CONFLICT", "A bot can have at most 50 knowledge documents.");
    }

    const bytes = new Uint8Array(await file.arrayBuffer());
    let extractedText: string;
    try {
      extractedText = isPdf
        ? await extractPdfText(bytes, this.ai)
        : isDocx
          ? await extractDocxText(bytes)
          : new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch (error) {
      throw new ApiError(422, "VALIDATION_FAILED", error instanceof Error ? error.message : "The document could not be read.");
    }
    const chunks = chunkBotKnowledgeText(extractedText);
    if (!chunks.length) throw new ApiError(422, "VALIDATION_FAILED", "The text file does not contain readable text.");

    const id = crypto.randomUUID();
    const fileName = safeFileName(file.name);
    const storageKey = `bot-knowledge/${bot.id}/${id}`;
    await this.bucket.put(storageKey, bytes, {
      httpMetadata: { contentType: isPdf ? PDF_MIME : isDocx ? DOCX_MIME : "text/plain; charset=utf-8", cacheControl: "private, no-store" },
      customMetadata: { botId: bot.id, ownerUserId: this.ownerUserId, documentId: id, fileName },
    });

    try {
      const document = await this.db.botKnowledgeDocument.create({
        data: {
          id,
          botId: bot.id,
          storageKey,
          fileName,
          mimeType: isPdf ? PDF_MIME : isDocx ? DOCX_MIME : TXT_MIME,
          sizeBytes: bytes.byteLength,
          status: "READY",
          chunks: { create: chunks.map((content, chunkIndex) => ({ botId: bot.id, chunkIndex, content })) },
        },
        select: { id: true, fileName: true, mimeType: true, sizeBytes: true, status: true, createdAt: true },
      });
      return {
        id: document.id,
        file_name: document.fileName,
        mime_type: document.mimeType,
        size_bytes: document.sizeBytes,
        status: document.status,
        chunks: chunks.length,
        created_at: document.createdAt.toISOString(),
      };
    } catch (error) {
      await this.bucket.delete(storageKey).catch(() => undefined);
      throw error;
    }
  }

  async delete(botId: string, documentId: string) {
    const bot = await this.ownedBot(botId);
    const document = await this.db.botKnowledgeDocument.findFirst({
      where: { id: documentId, botId: bot.id },
      select: { id: true, storageKey: true },
    });
    if (!document) throw new ApiError(404, "NOT_FOUND", "Knowledge document not found.");
    await this.db.botKnowledgeDocument.delete({ where: { id: document.id } });
    await this.bucket.delete(document.storageKey).catch((error) => {
      console.warn("[SALLAM_BOT_KNOWLEDGE] R2 cleanup failed", String(error));
    });
    return { deleted: true, id: document.id };
  }
}
