import { describe, expect, it } from 'vitest'
import { filterBotCommands, parseBotCommandDraft, shouldSendBotCommandAsText } from './bot-commands-mode'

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
    expect(filterBotCommands(commands, 'he').map((item) => item.command)).toEqual(['help'])
    expect(filterBotCommands(commands, 'change').map((item) => item.command)).toEqual(['settings'])
  })

  it('keeps slash commands and ordinary @mentions on the normal send path', () => {
    expect(shouldSendBotCommandAsText('/start hello')).toBe(true)
    expect(shouldSendBotCommandAsText('@farrukh привет')).toBe(false)
  })
})
