const STICKER_PREFIX = 'sallam-sticker:v1:'
const MAX_STICKER_PAYLOAD_LENGTH = 2048

export function encodeSallamStickerPayload(stickerId: string): string {
  const value = stickerId.trim()
  if (!value || value.length > MAX_STICKER_PAYLOAD_LENGTH || /[\u0000-\u001f]/.test(value)) {
    throw new Error('Invalid sticker payload.')
  }
  return STICKER_PREFIX + encodeURIComponent(value)
}

export function decodeSallamStickerPayload(text: string | null | undefined): string | null {
  if (typeof text !== 'string' || !text.startsWith(STICKER_PREFIX)) return null
  try {
    const value = decodeURIComponent(text.slice(STICKER_PREFIX.length))
    if (!value || value.length > MAX_STICKER_PAYLOAD_LENGTH || /[\u0000-\u001f]/.test(value)) return null
    return value
  } catch {
    return null
  }
}

export function isSallamStickerImage(value: string): boolean {
  if (typeof value !== 'string' || !value || value.length > MAX_STICKER_PAYLOAD_LENGTH) return false
  if (/[\u0000-\u0020\u007f]/.test(value)) return false

  // Sticker assets shipped with the app must stay inside the public stickers directory.
  if (value.startsWith('/stickers/')) {
    return !value.startsWith('//') && !value.includes('\\') &&
      !value.split('/').some((segment) => segment === '.' || segment === '..') &&
      /^\/stickers\/(?:[a-z0-9_-]+\/)*[a-z0-9_-]+\.(?:svg|png|webp|gif)$/i.test(value)
  }

  // Remote artwork is allowed only over HTTPS and without URL credentials.
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && !!url.hostname && !url.username && !url.password
  } catch {
    return false
  }
}
