import { extractText, getDocumentProxy } from "unpdf";

const MAX_DOCX_UNCOMPRESSED_BYTES = 5 * 1024 * 1024;
const MAX_DOCX_ENTRIES = 2048;
const DOCX_DOCUMENT_PATH = "word/document.xml";

function readU16(view: DataView, offset: number): number {
  if (offset < 0 || offset + 2 > view.byteLength) throw new Error("Invalid DOCX archive.");
  return view.getUint16(offset, true);
}
function readU32(view: DataView, offset: number): number {
  if (offset < 0 || offset + 4 > view.byteLength) throw new Error("Invalid DOCX archive.");
  return view.getUint32(offset, true);
}

async function inflateRaw(bytes: Uint8Array): Promise<Uint8Array> {
  const safeBytes = new Uint8Array(bytes.byteLength);
  safeBytes.set(bytes);
  const stream = new Blob([safeBytes.buffer]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_DOCX_UNCOMPRESSED_BYTES) {
        await reader.cancel();
        throw new Error("DOCX document content exceeds the 5 MB extraction limit.");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const output = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { output.set(chunk, offset); offset += chunk.byteLength; }
  return output;
}

function decodeXmlText(xml: string): string {
  return xml
    .replace(/<w:tab\b[^>]*\/>/g, "\t")
    .replace(/<w:br\b[^>]*\/>/g, "\n")
    .replace(/<\/w:p\s*>/g, "\n\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/&#(\d+);/g, (_, value: string) => String.fromCodePoint(Number(value)))
    .replace(/&#x([0-9a-f]+);/gi, (_, value: string) => String.fromCodePoint(parseInt(value, 16)));
}

/** Extracts text from a DOCX package using Worker-native ZIP decompression. */
export async function extractDocxText(bytes: Uint8Array): Promise<string> {
  if (bytes.byteLength < 22 || bytes.byteLength > 1024 * 1024) {
    throw new Error("DOCX file size is outside the supported range.");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  const searchStart = Math.max(0, bytes.byteLength - 22 - 0xffff);
  for (let offset = bytes.byteLength - 22; offset >= searchStart; offset--) {
    if (readU32(view, offset) === 0x06054b50) { eocd = offset; break; }
  }
  if (eocd < 0) throw new Error("Invalid DOCX archive.");
  const entryCount = readU16(view, eocd + 10);
  const centralSize = readU32(view, eocd + 12);
  const centralOffset = readU32(view, eocd + 16);
  if (entryCount > MAX_DOCX_ENTRIES || centralOffset + centralSize > eocd) {
    throw new Error("DOCX archive structure is invalid or too large.");
  }

  let offset = centralOffset;
  let documentBytes: Uint8Array | null = null;
  for (let index = 0; index < entryCount; index++) {
    if (readU32(view, offset) !== 0x02014b50) throw new Error("Invalid DOCX directory entry.");
    const flags = readU16(view, offset + 8);
    const method = readU16(view, offset + 10);
    const compressedSize = readU32(view, offset + 20);
    const uncompressedSize = readU32(view, offset + 24);
    const nameLength = readU16(view, offset + 28);
    const extraLength = readU16(view, offset + 30);
    const commentLength = readU16(view, offset + 32);
    const localOffset = readU32(view, offset + 42);
    const nameStart = offset + 46;
    if (nameStart + nameLength + extraLength + commentLength > bytes.byteLength) throw new Error("Invalid DOCX entry bounds.");
    const name = new TextDecoder().decode(bytes.subarray(nameStart, nameStart + nameLength));
    offset = nameStart + nameLength + extraLength + commentLength;
    if (name !== DOCX_DOCUMENT_PATH) continue;
    if ((flags & 1) !== 0 || uncompressedSize > MAX_DOCX_UNCOMPRESSED_BYTES) {
      throw new Error("Encrypted or oversized DOCX content is not supported.");
    }
    if (readU32(view, localOffset) !== 0x04034b50) throw new Error("Invalid DOCX file entry.");
    const localNameLength = readU16(view, localOffset + 26);
    const localExtraLength = readU16(view, localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    if (dataStart + compressedSize > bytes.byteLength) throw new Error("Invalid DOCX compressed data bounds.");
    const compressed = bytes.subarray(dataStart, dataStart + compressedSize);
    if (method === 0) documentBytes = compressed.slice();
    else if (method === 8) documentBytes = await inflateRaw(compressed);
    else throw new Error("Unsupported DOCX compression method.");
    if (documentBytes.byteLength !== uncompressedSize) throw new Error("DOCX content length mismatch.");
    break;
  }
  if (!documentBytes) throw new Error("DOCX document.xml was not found.");
  const xml = new TextDecoder("utf-8", { fatal: true }).decode(documentBytes);
  return decodeXmlText(xml).replace(/[\\t ]+\\n/g, "\\n").replace(/\\n{3,}/g, "\\n\\n").trim();
}


const MAX_PDF_PAGES = 100;
const MAX_PDF_TEXT_BYTES = 5 * 1024 * 1024;

/**
 * Extracts the Unicode text layer from a PDF in Cloudflare Workers.
 * CMaps are fetched only when a PDF needs external character maps (commonly CJK PDFs).
 * Scanned/image-only PDFs intentionally return no text and require a separate OCR stage.
 */
export interface PdfOcrConverter {
  toMarkdown?: (files: { name: string; blob: Blob }) => Promise<unknown>;
}

export async function extractScannedPdfText(bytes: Uint8Array, converter?: PdfOcrConverter): Promise<string> {
  if (!converter?.toMarkdown) {
    throw new Error("This PDF has no selectable text. Scanned PDF OCR is not configured.");
  }
  const safeBytes = new Uint8Array(bytes.byteLength);
  safeBytes.set(bytes);
  const converted = await converter.toMarkdown({
    name: "knowledge.pdf",
    blob: new Blob([safeBytes.buffer], { type: "application/pdf" }),
  });
  const result = Array.isArray(converted) ? converted[0] : converted;
  if (!result || typeof result !== "object") throw new Error("PDF OCR returned an invalid result.");
  const item = result as { format?: unknown; data?: unknown; error?: unknown };
  if (item.format === "error") throw new Error(typeof item.error === "string" ? item.error : "PDF OCR failed.");
  if (typeof item.data !== "string" || !item.data.trim()) {
    throw new Error("PDF OCR could not recognize readable text in this document.");
  }
  const text = item.data.normalize("NFC");
  if (new TextEncoder().encode(text).byteLength > MAX_PDF_TEXT_BYTES) {
    throw new Error("OCR text exceeds the 5 MB extraction limit.");
  }
  return text;
}

/** Extracts selectable text first; falls back to Workers AI multilingual OCR for scanned PDFs. */
export async function extractPdfText(bytes: Uint8Array, converter?: PdfOcrConverter): Promise<string> {
  if (bytes.byteLength < 8 || bytes.byteLength > 1024 * 1024) {
    throw new Error("PDF file size is outside the supported range.");
  }
  if (new TextDecoder("ascii").decode(bytes.subarray(0, 5)) !== "%PDF-") {
    throw new Error("The uploaded file is not a valid PDF.");
  }

  let selectableText = "";
  let parserError: unknown;
  const input = new Uint8Array(bytes.byteLength);
  input.set(bytes);
  try {
    const pdf = await getDocumentProxy(input, {
      useWorkerFetch: true,
      cMapUrl: "https://unpkg.com/pdfjs-dist@6.5.438/cmaps/",
      cMapPacked: true,
    });
    try {
      if (pdf.numPages < 1 || pdf.numPages > MAX_PDF_PAGES) {
        throw new Error("PDF documents are limited to 100 pages.");
      }
      const result = await extractText(pdf, { mergePages: true });
      selectableText = result.text.normalize("NFC").trim();
    } finally {
      await pdf.loadingTask.destroy();
    }
  } catch (error) {
    parserError = error;
  }

  if (selectableText) {
    if (new TextEncoder().encode(selectableText).byteLength > MAX_PDF_TEXT_BYTES) {
      throw new Error("Extracted PDF text exceeds the 5 MB limit.");
    }
    return selectableText;
  }
  try {
    return await extractScannedPdfText(bytes, converter);
  } catch (ocrError) {
    if (parserError && !converter?.toMarkdown) throw parserError;
    throw ocrError;
  }
}
