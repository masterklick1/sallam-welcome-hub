const STICKER_PREFIX = 'sallam-sticker:v1:'

export function encodeSallamStickerPayload(stickerId: string): string {
  const value = stickerId.trim()
  if (!value || value.length > 2048) throw new Error('Invalid sticker payload.')
  return STICKER_PREFIX + encodeURIComponent(value)
}

export function decodeSallamStickerPayload(text: string | null | undefined): string | null {
  if (typeof text !== 'string' || !text.startsWith(STICKER_PREFIX)) return null
  try {
    const value = decodeURIComponent(text.slice(STICKER_PREFIX.length))
    if (!value || value.length > 2048 || /[\u0000-\u001f]/.test(value)) return null
    return value
  } catch {
    return null
  }
}

export function isSallamStickerImage(value: string): boolean {
  return value.startsWith('/') && !value.startsWith('//')
    || /^https:\/\//i.test(value)
}
