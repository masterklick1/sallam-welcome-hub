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

/** Creates a rolling request throttle; one shared instance protects all composer mounts. */
export function createBotInlineQueryThrottle(intervalMs = 3100): (now?: number) => number {
  let nextAllowedAt = 0
  return (now = Date.now()) => {
    const wait = Math.max(0, nextAllowedAt - now)
    nextAllowedAt = Math.max(now, nextAllowedAt) + intervalMs
    return wait
  }
}

export const reserveBotInlineQueryDelay = createBotInlineQueryThrottle()
