import { describe, expect, it } from 'vitest'
import { parseBotInlineQueryDraft } from './bot-inline-mode'

describe('parseBotInlineQueryDraft', () => {
  it('parses a bot username and a multi-word query', () => {
    expect(parseBotInlineQueryDraft('@WeatherBot forecast for tomorrow')).toEqual({
      username: 'weatherbot',
      query: 'forecast for tomorrow',
    })
  })

  it('recognizes a bot mention before the user enters a query', () => {
    expect(parseBotInlineQueryDraft('@weatherbot')).toEqual({
      username: 'weatherbot',
      query: '',
    })
  })

  it('preserves spaces and punctuation inside the query', () => {
    expect(parseBotInlineQueryDraft('@weatherbot  Dushanbe, Tajikistan?')).toEqual({
      username: 'weatherbot',
      query: 'Dushanbe, Tajikistan?',
    })
  })

  it('does not treat ordinary text or invalid usernames as inline queries', () => {
    expect(parseBotInlineQueryDraft('hello @weatherbot forecast')).toBeNull()
    expect(parseBotInlineQueryDraft('@ab hi')).toBeNull()
    expect(parseBotInlineQueryDraft('@_weather hi')).toBeNull()
  })
})


describe('createBotInlineQueryThrottle', () => {
  it('spaces sent requests beyond the server rolling-minute limit', async () => {
    const { createBotInlineQueryThrottle } = await import('./bot-inline-mode')
    const throttle = createBotInlineQueryThrottle(3100)
    expect(throttle.waitMs(10000)).toBe(0)
    throttle.markSent(10000)
    expect(throttle.waitMs(10001)).toBe(3099)
    expect(throttle.waitMs(13100)).toBe(0)
  })

  it('does not reserve a slot when a pending query is cancelled', async () => {
    const { createBotInlineQueryThrottle } = await import('./bot-inline-mode')
    const throttle = createBotInlineQueryThrottle(3100)
    expect(throttle.waitMs(10000)).toBe(0)
    expect(throttle.waitMs(10001)).toBe(0)
  })
})
