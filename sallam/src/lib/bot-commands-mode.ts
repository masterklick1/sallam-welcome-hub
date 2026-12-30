export interface BotCommandItem {
  command: string
  description: string
}

/** Returns the command query only when the slash starts the current line. */
export function parseBotCommandDraft(value: string): string | null {
  const match = value.match(/(?:^|\n)\/([a-z0-9_]{0,32})$/i)
  return match ? match[1] ?? '' : null
}

export function filterBotCommands<T extends BotCommandItem>(commands: T[], query: string): T[] {
  const normalized = query.trim().toLowerCase()
  if (!normalized) return commands
  return commands.filter((item) =>
    item.command.toLowerCase().includes(normalized) ||
    item.description.toLowerCase().includes(normalized),
  )
}

/** Command drafts are normal outgoing messages; never intercept their send. */
export function shouldSendBotCommandAsText(value: string): boolean {
  return /^\/[a-z0-9_]+(?:\s|$)/i.test(value.trimStart())
}
