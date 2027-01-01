import { describe, expect, it } from 'vitest'
import { mapPollMessage } from './poll-message'

const poll = {
  id: 'poll-1',
  question: 'Which option?',
  options: [
    { text: 'First', voter_count: 0 },
    { text: 'Second', voter_count: 0 },
    { text: 'Third', voter_count: 0 },
  ],
  isAnonymous: true,
  allowsMultipleAnswers: false,
  isClosed: false,
  votes: [
    { optionIds: [0] },
    { optionIds: [1] },
    { optionIds: [0] },
  ],
}

describe('poll message mapping', () => {
  it('maps persisted votes into per-option counts and total voters', () => {
    expect(mapPollMessage(poll)).toMatchObject({
      id: 'poll-1',
      question: 'Which option?',
      totalVoterCount: 3,
      options: [
        { text: 'First', voter_count: 2 },
        { text: 'Second', voter_count: 1 },
        { text: 'Third', voter_count: 0 },
      ],
    })
  })

  it('uses server-provided option counts when vote details are omitted', () => {
    const mapped = mapPollMessage({
      ...poll,
      options: [{ text: 'First', voter_count: 4 }, { text: 'Second', voter_count: 2 }],
      votes: undefined,
    })
    expect(mapped.options).toEqual([
      { text: 'First', voter_count: 4 },
      { text: 'Second', voter_count: 2 },
    ])
    expect(mapped.totalVoterCount).toBe(0)
  })

  it('preserves poll mode and closed state', () => {
    expect(mapPollMessage({
      ...poll,
      isAnonymous: false,
      allowsMultipleAnswers: true,
      isClosed: true,
    })).toMatchObject({
      isAnonymous: false,
      allowsMultipleAnswers: true,
      isClosed: true,
    })
  })
})
