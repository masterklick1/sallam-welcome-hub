export type PollMessagePayload = {
  id: string
  question: string
  options: Array<{ text: string; voter_count?: number }>
  isAnonymous: boolean
  allowsMultipleAnswers: boolean
  isClosed: boolean
  votes?: Array<{ optionIds: number[] }>
  total_voter_count?: number
}

export type ChatPoll = {
  id: string
  question: string
  options: Array<{ text: string; voter_count: number }>
  isAnonymous: boolean
  allowsMultipleAnswers: boolean
  isClosed: boolean
  totalVoterCount: number
}

export function mapPollMessage(poll: PollMessagePayload): ChatPoll {
  const votes = Array.isArray(poll.votes) ? poll.votes : []
  return {
    id: poll.id,
    question: poll.question,
    options: Array.isArray(poll.options) ? poll.options.map((option, index) => ({
      text: typeof option.text === 'string' ? option.text : '',
      voter_count: Array.isArray(poll.votes)
        ? votes.filter((vote) => Array.isArray(vote.optionIds) && vote.optionIds.includes(index)).length
        : Number(option.voter_count) || 0,
    })) : [],
    isAnonymous: poll.isAnonymous,
    allowsMultipleAnswers: poll.allowsMultipleAnswers,
    isClosed: poll.isClosed,
    totalVoterCount: Array.isArray(poll.votes) ? votes.length : (Number(poll.total_voter_count) || 0),
  }
}

export type PollRealtimePayload = {
  id: string
  question: string
  options: Array<{ text: string; voter_count: number }>
  is_closed: boolean
  is_anonymous: boolean
  allows_multiple_answers: boolean
  total_voter_count: number
}

export function applyPollRealtimeUpdate<T extends { poll?: ChatPoll }>(
  messages: T[],
  pollId: string,
  update: PollRealtimePayload,
): T[] {
  if (update.id !== pollId || !messages.some((message) => message.poll?.id === pollId)) return messages
  return messages.map((message) => message.poll?.id === pollId
    ? {
        ...message,
        poll: {
          ...message.poll,
          question: update.question,
          options: update.options,
          isClosed: update.is_closed,
          isAnonymous: update.is_anonymous,
          allowsMultipleAnswers: update.allows_multiple_answers,
          totalVoterCount: update.total_voter_count,
        },
      }
    : message)
}
