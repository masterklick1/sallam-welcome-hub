const DEFAULT_CHUNK_SIZE = 1800;
const DEFAULT_OVERLAP = 200;

/**
 * Splits extracted document text into bounded, overlapping chunks.
 * Extraction and persistence are deliberately handled by separate services.
 */
export function chunkBotKnowledgeText(
  input: string,
  options: { chunkSize?: number; overlap?: number } = {},
): string[] {
  const chunkSize = options.chunkSize ?? DEFAULT_CHUNK_SIZE;
  const overlap = options.overlap ?? DEFAULT_OVERLAP;
  if (!Number.isInteger(chunkSize) || chunkSize < 100) {
    throw new RangeError("chunkSize must be an integer of at least 100 characters");
  }
  if (!Number.isInteger(overlap) || overlap < 0 || overlap >= chunkSize) {
    throw new RangeError("overlap must be a non-negative integer smaller than chunkSize");
  }

  const normalized = input.replace(/\r\n?/g, "\n").replace(/[\t ]+/g, " ").trim();
  if (!normalized) return [];

  const paragraphs = normalized.split(/\n{2,}/).map((part) => part.trim()).filter(Boolean);
  const pieces: string[] = [];
  for (const paragraph of paragraphs) {
    if (paragraph.length <= chunkSize) {
      pieces.push(paragraph);
      continue;
    }
    let remaining = paragraph;
    while (remaining.length > chunkSize) {
      let boundary = remaining.lastIndexOf(" ", chunkSize);
      if (boundary < Math.floor(chunkSize * 0.5)) boundary = chunkSize;
      pieces.push(remaining.slice(0, boundary).trim());
      remaining = remaining.slice(Math.max(1, boundary - overlap)).trim();
    }
    if (remaining) pieces.push(remaining);
  }

  const chunks: string[] = [];
  let current = "";
  for (const piece of pieces) {
    const candidate = current ? current + "\n\n" + piece : piece;
    if (candidate.length <= chunkSize) {
      current = candidate;
      continue;
    }
    if (current) chunks.push(current);
    current = piece;
  }
  if (current) chunks.push(current);
  return chunks;
}
