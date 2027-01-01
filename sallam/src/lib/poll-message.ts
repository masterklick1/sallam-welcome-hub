export type PollMessagePayload = {
  id: string
  question: string
  options: Array<{ text: string; voter_count?: number }>
  isAnonymous: boolean
  allowsMultipleAnswers: boolean
  isClosed: boolean
  votes?: Array<{ optionIds: number[] }>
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
    totalVoterCount: votes.length,
  }
}
