import type { TranslationLanguage } from './sallam-api'

/** Best-effort script and language-marker detection for one-tap message translation. */
export function detectLanguage(text: string, defaultFallback: TranslationLanguage = 'en'): TranslationLanguage {
  const trimmed = text.trim()
  if (!trimmed) return defaultFallback

  if (/[\\u0600-\\u06FF]/.test(trimmed)) return 'ar'
  if (/[\\u4E00-\\u9FFF]/.test(trimmed)) return 'zh'
  if (/[әғқңөұүһіӘҒҚҢӨҰҮҺІ]/.test(trimmed)) return 'kk'
  if (/[ўқғҳЎҚҒҲ]/.test(trimmed) || /[oO][ʻ'’`][a-zA-Z]|[gG][ʻ'’`]/.test(trimmed)) return 'uz'
  if (/[а-яА-ЯёЁ]/.test(trimmed)) return 'ru'
  if (/[ğşıİĞŞI]/.test(trimmed)) return 'tr'
  if (/[äöüßÄÖÜ]/.test(trimmed)) return 'de'
  if (/[éèêëàâçîïôûùÉÈÊËÀÂÇÎÏÔÛÙ]/.test(trimmed)) return 'fr'
  if (/[ñ¿¡áéíóúÁÉÍÓÚ]/.test(trimmed)) return 'es'
  if (/[a-zA-Z]/.test(trimmed)) return 'en'
  return defaultFallback
}
