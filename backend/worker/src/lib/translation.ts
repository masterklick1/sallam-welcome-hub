import { ApiError } from "./api-error";

export type TranslationLanguage = "ru" | "en" | "uz" | "kk" | "ar" | "tr" | "zh" | "de" | "fr" | "es";
export interface TranslationAI {
  run(model: string, input: Record<string, unknown>): Promise<unknown>;
  toMarkdown?: (files: { name: string; blob: Blob } | Array<{ name: string; blob: Blob }>) => Promise<unknown>;
}
const LANGUAGES = new Set<TranslationLanguage>(["ru","en","uz","kk","ar","tr","zh","de","fr","es"]);
const MODEL = "@cf/meta/m2m100-1.2b";

export function isTranslationLanguage(value: unknown): value is TranslationLanguage {
  return typeof value === "string" && LANGUAGES.has(value as TranslationLanguage);
}

/* Remove dangling prepositions occasionally emitted by the seq2seq model on short phrases. */
function sanitizeTranslation(translated: string, original: string): string {
  let cleaned = translated.trim();
  if (original.trim().split(/\s+/).length <= 4) {
    cleaned = cleaned.replace(/\s+(to|for|at|with|from|of|in|on)[.!?]?$/i, '');
  }
  return cleaned.trim() || translated.trim();
}

export async function translateText(ai: TranslationAI | undefined, text: string, source: TranslationLanguage, target: TranslationLanguage): Promise<string> {
  if (!text.trim() || source === target) return text;
  if (!ai) throw new ApiError(503, "TRANSLATION_UNAVAILABLE", "Translation is temporarily unavailable.");
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 4500);
  try {
    const result = await Promise.race([
      ai.run(MODEL, { text: text.slice(0, 4000), source_lang: source, target_lang: target }),
      new Promise<never>((_, reject) => controller.signal.addEventListener("abort", () => reject(new Error("Translation timeout")), { once: true })),
    ]);
    const output = typeof result === "object" && result !== null && "translated_text" in result
      ? (result as { translated_text?: unknown }).translated_text : null;
    if (typeof output !== "string" || !output.trim()) throw new Error("Translation returned no text");
    return sanitizeTranslation(output.slice(0, 4000), text);
  } finally { clearTimeout(timeout); }
}
