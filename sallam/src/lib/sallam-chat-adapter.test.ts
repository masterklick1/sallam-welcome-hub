import { describe, expect, it, vi } from 'vitest'
import { applyPollRealtimeUpdate, mapPollMessage } from './poll-message'
import { mapSallamConversationToChat } from './sallam-chat-adapter'
import type { SallamConversation } from './sallam-api'

vi.mock('./i18n', () => ({ t: (key: string) => key }))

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
      total_voter_count: 6,
    })
    expect(mapped.options).toEqual([
      { text: 'First', voter_count: 4 },
      { text: 'Second', voter_count: 2 },
    ])
    expect(mapped.totalVoterCount).toBe(6)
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


describe('poll realtime updates', () => {
  it('updates matching poll messages with fresh results and closed state', () => {
    const mapped = mapPollMessage(poll)
    const messages = [{ id: 'message-1', poll: mapped }, { id: 'message-2' }]
    const updated = applyPollRealtimeUpdate(messages, 'poll-1', {
      id: 'poll-1',
      question: 'Which option?',
      options: [{ text: 'First', voter_count: 5 }, { text: 'Second', voter_count: 2 }],
      is_closed: true,
      is_anonymous: true,
      allows_multiple_answers: false,
      total_voter_count: 7,
    })
    expect(updated[0]?.poll).toMatchObject({
      totalVoterCount: 7,
      isClosed: true,
      options: [{ text: 'First', voter_count: 5 }, { text: 'Second', voter_count: 2 }],
    })
    expect(updated[1]).toEqual(messages[1])
  })

  it('does not mutate messages when the realtime poll id does not match', () => {
    const messages = [{ id: 'message-1', poll: mapPollMessage(poll) }]
    expect(applyPollRealtimeUpdate(messages, 'poll-other', {
      id: 'poll-other',
      question: 'Another poll',
      options: [],
      is_closed: false,
      is_anonymous: true,
      allows_multiple_answers: false,
      total_voter_count: 0,
    })).toBe(messages)
  })
})


describe('SALLAM conversation bot identity mapping', () => {
  const makeDirectConversation = (peer: SallamConversation['members'][number]): SallamConversation => ({
    id: 'direct-conversation',
    type: 'DIRECT',
    createdAt: '2027-01-01T10:00:00.000Z',
    members: [{
      id: 'current-user',
      username: 'current_user',
      displayName: 'Current User',
      sallamGoNumber: '+999123456789',
      isBot: false,
    }, peer],
    lastMessage: null,
  })

  it('marks bot peers as bots', () => {
    const conversation = makeDirectConversation({
      id: 'bot-user',
      username: 'test_bot',
      displayName: 'Test Bot',
      sallamGoNumber: '+999000000001',
      isBot: true,
    })
    expect(mapSallamConversationToChat(conversation, 'current-user'))
      .toMatchObject({ isBot: true, login: 'test_bot', peerId: 'bot-user' })
  })

  it('marks human peers as non-bots', () => {
    const conversation = makeDirectConversation({
      id: 'human-user',
      username: 'alice',
      displayName: 'Alice',
      sallamGoNumber: '+999123456780',
      isBot: false,
    })
    expect(mapSallamConversationToChat(conversation, 'current-user'))
      .toMatchObject({ isBot: false, login: 'alice', peerId: 'human-user' })
  })
})
