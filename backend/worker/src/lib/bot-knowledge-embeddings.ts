import type { TranslationAI } from "./translation";

export const BOT_KNOWLEDGE_EMBEDDING_MODEL = "@cf/baai/bge-m3";
export const BOT_KNOWLEDGE_EMBEDDING_DIMENSIONS = 1024;
export const BOT_KNOWLEDGE_EMBEDDING_TIMEOUT_MS = 4500;
export const BOT_KNOWLEDGE_MAX_EMBEDDING_CHUNKS = 200;
export const BOT_KNOWLEDGE_SEMANTIC_THRESHOLD = 0.35;
export const BOT_KNOWLEDGE_RRF_K = 60;

export type EmbeddingAI = Pick<TranslationAI, "run">;

function timeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Embedding request timed out")), timeoutMs);
    promise.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

/** Returns one Float32 vector per input, or throws so callers can safely fall back. */
export async function embedTexts(ai: EmbeddingAI, texts: string[]): Promise<Float32Array[]> {
  if (!texts.length) return [];
  const vectors: Float32Array[] = [];
  // BGE-M3 accepts an array of independent text inputs in a single binding call.
  for (let offset = 0; offset < texts.length; offset += 16) {
    const batch = texts.slice(offset, offset + 16);
    const result = await timeout(
      ai.run(BOT_KNOWLEDGE_EMBEDDING_MODEL, { text: batch }),
      BOT_KNOWLEDGE_EMBEDDING_TIMEOUT_MS,
    );
    if (!result || typeof result !== "object" || !("data" in result)) {
      throw new Error("Embedding response has no data");
    }
    const data = (result as { data?: unknown }).data;
    if (!Array.isArray(data) || data.length !== batch.length) {
      throw new Error("Embedding response count mismatch");
    }
    for (const item of data) {
      if (!Array.isArray(item) || item.length !== BOT_KNOWLEDGE_EMBEDDING_DIMENSIONS) {
        throw new Error("Embedding dimensions mismatch");
      }
      const values = item.map(Number);
      if (values.some((value) => !Number.isFinite(value))) throw new Error("Embedding contains invalid values");
      vectors.push(Float32Array.from(values));
    }
  }
  return vectors;
}

/** Encodes Float32 values as little-endian bytes for PostgreSQL BYTEA. */
export function encodeVector(values: number[]): Uint8Array<ArrayBuffer> {
  const buffer = new ArrayBuffer(values.length * 4);
  const bytes = new Uint8Array(buffer);
  const view = new DataView(bytes.buffer);
  values.forEach((value, index) => {
    if (!Number.isFinite(value)) throw new Error("Vector values must be finite");
    view.setFloat32(index * 4, value, true);
  });
  return bytes;
}

export function decodeVector(bytes: Uint8Array): Float32Array {
  if (bytes.byteLength % 4 !== 0) throw new Error("Encoded vector byte length must be divisible by four");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const values = new Float32Array(bytes.byteLength / 4);
  for (let index = 0; index < values.length; index++) values[index] = view.getFloat32(index * 4, true);
  return values;
}

export function cosineSimilarity(a: ArrayLike<number>, b: ArrayLike<number>): number {
  if (!a.length || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let index = 0; index < a.length; index++) {
    const left = Number(a[index]);
    const right = Number(b[index]);
    if (!Number.isFinite(left) || !Number.isFinite(right)) return 0;
    dot += left * right;
    normA += left * left;
    normB += right * right;
  }
  if (normA <= 0 || normB <= 0) return 0;
  const score = dot / Math.sqrt(normA * normB);
  return Number.isFinite(score) ? score : 0;
}

export type RankedEmbeddingRow = { id: string };

/** Reciprocal Rank Fusion; duplicate chunk IDs keep their best row and combined rank score. */
export function fuseHybridRanks<T extends RankedEmbeddingRow>(
  lexicalRows: T[],
  semanticRows: T[],
  limit = 4,
): T[] {
  if (!Number.isInteger(limit) || limit < 1) return [];
  const scores = new Map<string, { row: T; score: number; firstSeen: number }>();
  let sequence = 0;
  const add = (rows: T[]) => rows.forEach((row, index) => {
    const score = 1 / (BOT_KNOWLEDGE_RRF_K + index + 1);
    const current = scores.get(row.id);
    if (current) current.score += score;
    else scores.set(row.id, { row, score, firstSeen: sequence++ });
  });
  add(lexicalRows);
  add(semanticRows);
  return [...scores.values()]
    .sort((a, b) => b.score - a.score || a.firstSeen - b.firstSeen)
    .slice(0, limit)
    .map((entry) => entry.row);
}
