export type CallParticipantIdentity = {
  userId: string;
  user: { isBot: boolean };
};

/**
 * Calls are supported only between two active human participants.
 * Bot principals have no registered device or WebRTC identity.
 */
export function isHumanCallPair(
  participants: CallParticipantIdentity[],
  callerId: string,
  calleeId: string,
): boolean {
  if (!callerId || !calleeId || callerId === calleeId || participants.length !== 2) return false;
  const ids = new Set(participants.map((participant) => participant.userId));
  return ids.size === 2 &&
    ids.has(callerId) &&
    ids.has(calleeId) &&
    participants.every((participant) => participant.user.isBot === false);
}
