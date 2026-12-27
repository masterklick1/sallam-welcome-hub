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
