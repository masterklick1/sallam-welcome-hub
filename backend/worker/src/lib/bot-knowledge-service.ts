import type { PrismaClient } from "../generated/prisma/client";
import { ApiError } from "./api-error";
import { chunkBotKnowledgeText } from "./bot-knowledge-chunking";

const MAX_DOCUMENT_BYTES = 1024 * 1024;
const MAX_DOCUMENTS_PER_BOT = 50;
const ALLOWED_TEXT_TYPES = new Set(["text/plain"]);
const SAFE_NAME = /^[^\\x00-\\x1f\\x7f]{1,180}$/;

type Db = PrismaClient;

function safeFileName(value: string): string {
  const name = value.normalize("NFKC").replace(/[\\/\\\\\\x00-\\x1f\\x7f]/g, "_").trim().slice(0, 180);
  return name || "knowledge.txt";
}

export class BotKnowledgeService {
  constructor(
    private readonly db: Db,
    private readonly bucket: R2Bucket,
    private readonly ownerUserId: string,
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
      throw new ApiError(422, "VALIDATION_FAILED", "A non-empty text file is required.");
    }
    if (file.size > MAX_DOCUMENT_BYTES) {
      throw new ApiError(413, "PAYLOAD_TOO_LARGE", "Knowledge text files are limited to 1 MB.");
    }
    const mimeType = file.type.toLowerCase().split(";")[0] ?? "";
    if (!ALLOWED_TEXT_TYPES.has(mimeType) || !file.name.toLowerCase().endsWith(".txt")) {
      throw new ApiError(415, "UNSUPPORTED_MEDIA_TYPE", "Only UTF-8 .txt knowledge files are supported in this upload stage.");
    }
    const count = await this.db.botKnowledgeDocument.count({ where: { botId: bot.id } });
    if (count >= MAX_DOCUMENTS_PER_BOT) {
      throw new ApiError(409, "CONFLICT", "A bot can have at most 50 knowledge documents.");
    }

    const bytes = new Uint8Array(await file.arrayBuffer());
    let extractedText: string;
    try {
      extractedText = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      throw new ApiError(422, "VALIDATION_FAILED", "The text file must use valid UTF-8 encoding.");
    }
    const chunks = chunkBotKnowledgeText(extractedText);
    if (!chunks.length) throw new ApiError(422, "VALIDATION_FAILED", "The text file does not contain readable text.");

    const id = crypto.randomUUID();
    const fileName = safeFileName(file.name);
    const storageKey = `bot-knowledge/${bot.id}/${id}`;
    await this.bucket.put(storageKey, bytes, {
      httpMetadata: { contentType: "text/plain; charset=utf-8", cacheControl: "private, no-store" },
      customMetadata: { botId: bot.id, ownerUserId: this.ownerUserId, documentId: id, fileName },
    });

    try {
      const document = await this.db.botKnowledgeDocument.create({
        data: {
          id,
          botId: bot.id,
          storageKey,
          fileName,
          mimeType: "text/plain",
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
