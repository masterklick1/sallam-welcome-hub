import { describe, expect, it } from 'vitest'
import { filterBotCommands, parseBotCommandDraft } from './bot-commands-mode'
import { pickInlineResultForSend } from './bot-inline-mode'

const commands = [
  { command: 'start', description: 'Start the bot' },
  { command: 'help', description: 'Show help and tips' },
  { command: 'settings', description: 'Change preferences' },
]

describe('bot command composer helpers', () => {
  it('parses slash commands only at the start of the current line', () => {
    expect(parseBotCommandDraft('/')).toBe('')
    expect(parseBotCommandDraft('/he')).toBe('he')
    expect(parseBotCommandDraft('hello /he')).toBeNull()
    expect(parseBotCommandDraft('hello\n/he')).toBe('he')
  })

  it('filters by command name and description', () => {
    expect(filterBotCommands(commands, 'hel').map((item) => item.command)).toEqual(['help'])
    expect(filterBotCommands(commands, 'change').map((item) => item.command)).toEqual(['settings'])
  })

  it('does not intercept slash commands or ordinary @mentions as inline results', () => {
    expect(pickInlineResultForSend('/start hello', null)).toBeNull()
    expect(pickInlineResultForSend('@farrukh привет', null)).toBeNull()
  })
})
