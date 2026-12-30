export interface ParsedBotInlineQuery {
  username: string
  query: string
}

/** Parses the Telegram-style inline composer syntax: @bot_username query. */
export function parseBotInlineQueryDraft(value: string): ParsedBotInlineQuery | null {
  const match = value.trimStart().match(/^@([a-z][a-z0-9_]{4,31})(?:\s+([\s\S]*))?$/i)
  if (!match) return null
  return {
    username: match[1].toLowerCase(),
    query: match[2] ?? '',
  }
}

/**
 * Decides whether pressing Send should post a bot result instead of the typed text.
 * Returns the first result only when the panel shows results for this exact draft;
 * otherwise null, and the draft is sent as an ordinary message.
 */
export function pickInlineResultForSend<T>(
  draft: string,
  state: { username: string; query: string; results: T[] } | null | undefined,
): T | null {
  if (!state) return null
  const parsed = parseBotInlineQueryDraft(draft)
  if (!parsed || parsed.username !== state.username.toLowerCase()) return null
  if (parsed.query.trim() !== state.query.trim()) return null
  return state.results[0] ?? null
}

/** Creates a rolling request throttle shared by all composer mounts. */
export function createBotInlineQueryThrottle(intervalMs = 3100): {
  waitMs: (now?: number) => number
  markSent: (now?: number) => void
} {
  let lastRequestAt = 0
  return {
    waitMs: (now = Date.now()) => Math.max(0, intervalMs - (now - lastRequestAt)),
    markSent: (now = Date.now()) => { lastRequestAt = now },
  }
}

export const botInlineQueryThrottle = createBotInlineQueryThrottle()
