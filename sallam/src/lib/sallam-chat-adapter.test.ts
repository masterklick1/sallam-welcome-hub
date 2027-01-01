import { describe, expect, it } from 'vitest'
import type { SallamMessage } from './sallam-api'
import { mapSallamMessageToMessage } from './sallam-chat-adapter'

function messageWithPoll(overrides: Partial<NonNullable<SallamMessage['poll']>> = {}): SallamMessage {
  return {
    id: 'message-1',
    conversationId: 'conversation-1',
    senderId: 'user-1',
    kind: 'TEXT',
    text: null,
    createdAt: '2027-01-01T00:00:00.000Z',
    sender: {
      id: 'user-1',
      username: 'pollbot',
      displayName: 'Poll Bot',
      sallamGoNumber: '+999000000001',
    },
    poll: {
      id: 'poll-1',
      question: 'Which option?',
      options: [{ text: 'First', voter_count: 0 }, { text: 'Second', voter_count: 0 }, { text: 'Third', voter_count: 0 }],
      isAnonymous: true,
      allowsMultipleAnswers: false,
      isClosed: false,
      votes: [
        { optionIds: [0] },
        { optionIds: [1] },
        { optionIds: [0] },
      ],
      ...overrides,
    },
  }
}

describe('poll message mapping', () => {
  it('maps persisted votes into per-option counts and total voters', () => {
    const mapped = mapSallamMessageToMessage(messageWithPoll(), 'current-user')

    expect(mapped.poll).toMatchObject({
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
    const mapped = mapSallamMessageToMessage(messageWithPoll({
      options: [{ text: 'First', voter_count: 4 }, { text: 'Second', voter_count: 2 }],
      votes: undefined,
    }), 'current-user')

    expect(mapped.poll?.options).toEqual([
      { text: 'First', voter_count: 4 },
      { text: 'Second', voter_count: 2 },
    ])
    expect(mapped.poll?.totalVoterCount).toBe(0)
  })

  it('preserves poll mode and closed state', () => {
    const mapped = mapSallamMessageToMessage(messageWithPoll({
      isAnonymous: false,
      allowsMultipleAnswers: true,
      isClosed: true,
    }), 'current-user')

    expect(mapped.poll).toMatchObject({
      isAnonymous: false,
      allowsMultipleAnswers: true,
      isClosed: true,
    })
  })
})
