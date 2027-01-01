import { API_BASE, downloadSallamGroupAvatar, markSallamConversationRead, readSallamSession, requestSallamRealtimeTicket, setSallamTyping } from '@/lib/sallam-api'
import type { SallamMessage, TranslationLanguage } from '@/lib/sallam-api'
import { useChatStore } from '@/store/chatStore'
import { mapSallamMessageToMessage } from '@/lib/sallam-chat-adapter'
import { getSallamE2EEClient } from '@/lib/e2ee'

type ReceiptUpdate = {
  messageId: string
  senderId: string
  receipts: Array<{ userId: string; status: 'SENT' | 'DELIVERED' | 'READ' }>
}

type RealtimeFrame =
  | { event: 'poll_updated'; conversationId: string; pollId: string; poll: { id: string; question: string; options: Array<{ text: string; voter_count: number }>; is_closed: boolean; is_anonymous: boolean; allows_multiple_answers: boolean; total_voter_count: number } }
  | { event: 'message_created' | 'message_updated'; conversationId: string; message: SallamMessage }
  | { event: 'receipts_updated'; conversationId: string; userId: string; readAt: string; receiptUpdates: ReceiptUpdate[] }
  | { event: 'conversation_read'; conversationId: string; userId: string; readAt: string }
  | { event: 'message_failed'; conversationId: string; messageId: string }
  | { event: 'typing'; conversationId: string; userId: string; typing: boolean }
  | { event: 'presence'; userId: string; online: boolean; lastSeenAt: string | null; presenceHidden?: boolean }
  | { event: 'conversation_created'; conversationId: string }
  | { event: 'conversation_updated'; conversationId: string; encryptionMode?: 'PLAINTEXT' | 'E2EE'; disappearAfterSeconds?: number | null; pinnedMessageId?: string | null; title?: string | null; description?: string | null; avatarKey?: string | null; removedUserId?: string; deleted?: boolean }
  | { event: 'e2ee_consent_requested'; conversationId: string; requesterUserId: string }
  | { event: 'e2ee_consent_declined'; conversationId: string; userId: string }
  | { event: 'bot_callback_answered'; messageId: string; text: string | null; showAlert: boolean }
  | { event: 'bot_inline_results'; botId: string; inlineQueryId: string; results: unknown; cacheTime: number; isPersonal: boolean; nextOffset: string }
  | { event: 'e2ee_envelope'; id: string; messageId: string; conversationId: string; senderUserId: string; senderDeviceId: string; senderProtocolDeviceId: number; protocolVersion: 1; ciphertext: string; createdAt: string; targetDeviceId?: string }
  | { event: 'call_invite'; callId: string; conversationId: string; callerId: string; calleeId: string; callerDeviceId: string; mediaType: 'audio' | 'video'; createdAt: number; expiresAt: number }
  | { event: 'call_accepted' | 'call_rejected' | 'call_canceled' | 'call_ended' | 'call_missed' | 'call_answered_elsewhere'; callId: string; conversationId: string; userId: string; mediaType: 'audio' | 'video' }
  | { event: 'call_offer' | 'call_answer'; callId: string; conversationId: string; userId: string; sdp: string }
  | { event: 'call_ice_candidate'; callId: string; conversationId: string; userId: string; candidate: string; sdpMid?: string | null; sdpMLineIndex?: number | null }

let socket: WebSocket | null = null
let reconnectTimer: number | null = null
let reconnectAttempt = 0
let generation = 0
let stopped = true
let connected = false
let connecting = false
let pingTimer: number | null = null
let pongTimer: number | null = null
const PING_INTERVAL_MS = 25000
const PONG_TIMEOUT_MS = 6000

function clearHeartbeat() {
  if (pingTimer !== null) window.clearInterval(pingTimer)
  if (pongTimer !== null) window.clearTimeout(pongTimer)
  pingTimer = null
  pongTimer = null
}

// A socket can look open long after the network dropped it. Without this check
// a send waits for its timeout and incoming messages are silently missed.
function probeSocket() {
  const current = socket
  if (!current || current.readyState !== WebSocket.OPEN || pongTimer !== null) return
  try { current.send('ping') } catch { try { current.close() } catch { /* already closing */ } return }
  pongTimer = window.setTimeout(() => {
    pongTimer = null
    try { current.close(4000, 'Heartbeat timed out') } catch { /* already closing */ }
    if (socket === current) {
      // Browsers can take a long time to report a dead socket as closed.
      socket = null
      clearHeartbeat()
      notifyConnectionChange(false)
      rejectPendingCommands('SALLAM realtime connection lost')
      scheduleReconnect(generation)
    }
  }, PONG_TIMEOUT_MS)
}

// Returning to the tab or regaining the network reconnects at once instead of
// waiting out the retry delay.
function reviveConnection() {
  if (stopped || document.visibilityState !== 'visible') return
  if (isRealtimeConnected()) { probeSocket(); return }
  if (connecting) return
  if (reconnectTimer !== null) { window.clearTimeout(reconnectTimer); reconnectTimer = null }
  reconnectAttempt = 0
  void connect(generation)
}
const readReceiptInFlight = new Set<string>()
const readReceiptPending = new Set<string>()
type PendingCommand = { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: number }
const pendingCommands = new Map<string, PendingCommand>()

function rejectPendingCommands(message: string) {
  for (const [requestId, pending] of pendingCommands) {
    window.clearTimeout(pending.timer)
    pending.reject(new Error(message))
    pendingCommands.delete(requestId)
  }
}

function sendRealtimeCommand<T>(command: Record<string, unknown>): Promise<T> {
  if (!isRealtimeConnected() || !socket) return Promise.reject(new Error('SALLAM realtime is not connected'))
  const requestId = crypto.randomUUID()
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      pendingCommands.delete(requestId)
      reject(new Error('SALLAM realtime acknowledgement timed out'))
    }, 7000)
    pendingCommands.set(requestId, { resolve: resolve as (value: unknown) => void, reject, timer })
    try {
      socket!.send(JSON.stringify({ ...command, requestId }))
    } catch {
      window.clearTimeout(timer)
      pendingCommands.delete(requestId)
      reject(new Error('Could not send SALLAM realtime command'))
    }
  })
}

export type SallamCallMediaType = 'audio' | 'video';

export function startSallamCallRealtime(input: {
  conversationId: string; callId: string; mediaType: SallamCallMediaType;
}): Promise<{ callId: string; status: 'ringing'; expiresAt: number; calleeId: string }> {
  return sendRealtimeCommand({ type: 'call_start', ...input });
}

export function acceptSallamCallRealtime(conversationId: string, callId: string): Promise<{ callId: string; status: 'accepted' }> {
  return sendRealtimeCommand({ type: 'call_accept', conversationId, callId });
}

export function rejectSallamCallRealtime(conversationId: string, callId: string): Promise<{ callId: string; status: 'rejected' }> {
  return sendRealtimeCommand({ type: 'call_reject', conversationId, callId });
}

export function cancelSallamCallRealtime(conversationId: string, callId: string): Promise<{ callId: string; status: 'cancelled' }> {
  return sendRealtimeCommand({ type: 'call_cancel', conversationId, callId });
}

export function endSallamCallRealtime(conversationId: string, callId: string): Promise<{ callId: string; status: 'ended' }> {
  return sendRealtimeCommand({ type: 'call_end', conversationId, callId });
}

export function sendSallamCallOfferRealtime(conversationId: string, callId: string, sdp: string): Promise<{ accepted: boolean }> {
  return sendRealtimeCommand({ type: 'call_offer', conversationId, callId, sdp });
}

export function sendSallamCallAnswerRealtime(conversationId: string, callId: string, sdp: string): Promise<{ accepted: boolean }> {
  return sendRealtimeCommand({ type: 'call_answer', conversationId, callId, sdp });
}

export function sendSallamCallIceCandidateRealtime(input: {
  conversationId: string; callId: string; candidate: string; sdpMid?: string | null; sdpMLineIndex?: number | null;
}): Promise<{ accepted: boolean }> {
  return sendRealtimeCommand({ type: 'call_ice_candidate', ...input });
}

export function sendSallamMessageRealtime(input: {
  conversationId: string; text: string; clientMessageId: string; replyToId?: string; translateFrom?: TranslationLanguage; translateTo?: TranslationLanguage; isForwarded?: boolean
}): Promise<SallamMessage & { duplicate: boolean }> {
  return sendRealtimeCommand({ type: 'send_message', ...input })
}

export function sendSallamE2EEEnvelopesRealtime(input: {
  conversationId: string;
  clientEnvelopeId: string;
  protocolVersion: 1;
  envelopes: Array<{ recipientDeviceId: string; ciphertext: string }>;
  isForwarded?: boolean;
  uploadId?: string;
  kind?: 'TEXT' | 'IMAGE' | 'VIDEO' | 'AUDIO' | 'VOICE' | 'FILE';
}): Promise<{ messageId: string; accepted: number; envelopeIds: string[] }> {
  return sendRealtimeCommand({ type: "send_e2ee_envelopes", ...input })
}

export function markSallamConversationReadRealtime(conversationId: string): Promise<{
  conversationId: string; readAt: string;
  receiptUpdates: Array<{ messageId: string; senderId: string; receipts: Array<{ userId: string; status: 'SENT' | 'DELIVERED' | 'READ'; deliveredAt?: string | null; readAt?: string | null }> }>;
}> {
  return sendRealtimeCommand({ type: 'mark_read', conversationId })
}

// "Typing..." disappears by itself if the stop notice never arrives.
const TYPING_VISIBLE_MS = 6000
// A page reload closes and reopens the socket; don't flash "offline" for that.
const OFFLINE_GRACE_MS = 2000
const typingTimers = new Map<string, number>()
const offlineTimers = new Map<string, number>()

function applyTyping(conversationId: string, typing: boolean) {
  const timer = typingTimers.get(conversationId)
  if (timer !== undefined) { window.clearTimeout(timer); typingTimers.delete(conversationId) }
  useChatStore.setState((current) => ({
    chats: current.chats.map((chat) => chat.id === conversationId && !!chat.typing !== typing ? { ...chat, typing } : chat),
  }))
  if (typing) typingTimers.set(conversationId, window.setTimeout(() => applyTyping(conversationId, false), TYPING_VISIBLE_MS))
}

function applyPresence(userId: string, online: boolean, lastSeenAt: string | null, immediate = false, presenceHidden?: boolean) {
  const pending = offlineTimers.get(userId)
  if (pending !== undefined) { window.clearTimeout(pending); offlineTimers.delete(userId) }
  const apply = () => {
    offlineTimers.delete(userId)
    useChatStore.setState((current) => ({
      chats: current.chats.map((chat) => chat.peerId === userId
        ? { ...chat, online: presenceHidden ? false : online, ...(lastSeenAt ? { lastSeenAt } : {}), ...(presenceHidden !== undefined ? { presenceHidden } : {}) }
        : chat),
    }))
  }
  if (online || immediate) apply()
  else offlineTimers.set(userId, window.setTimeout(apply, OFFLINE_GRACE_MS))
}

const isAccessNotReady = (error: unknown) => (error as { code?: string } | null)?.code === 'ACCESS_NOT_READY'

/** The server allows live signals only in a chat it has confirmed; marking it read confirms it. */
async function sendLiveCommand<T>(command: { type: 'typing' | 'watch_presence'; conversationId: string; typing?: boolean }): Promise<T> {
  try {
    return await sendRealtimeCommand<T>(command)
  } catch (error) {
    if (!isAccessNotReady(error)) throw error
    await markSallamConversationReadRealtime(command.conversationId)
    return sendRealtimeCommand<T>(command)
  }
}

/** Tells the other person "typing..." at once; falls back to the slow path without a live connection. */
export function publishSallamTyping(conversationId: string, typing: boolean): void {
  void sendLiveCommand({ type: 'typing', conversationId, typing })
    .catch(() => setSallamTyping(conversationId, typing))
    .catch(() => undefined)
}

/** Asks for the other person's online state now and for a notice whenever it changes. */
export async function watchSallamPresence(conversationId: string): Promise<void> {
  try {
    const result = await sendLiveCommand<{ userId: string; online: boolean; lastSeenAt: string | null; presenceHidden?: boolean } | null>({
      type: 'watch_presence', conversationId,
    })
    if (result?.userId) applyPresence(result.userId, result.online === true, result.lastSeenAt ?? null, true, result.presenceHidden)
  } catch {
    // The chat list still carries the last known state.
  }
}

async function flushReadReceipt(conversationId: string) {
  if (readReceiptInFlight.has(conversationId)) {
    readReceiptPending.add(conversationId)
    return
  }
  readReceiptInFlight.add(conversationId)
  try {
    try { await markSallamConversationReadRealtime(conversationId) }
    catch { await markSallamConversationRead(conversationId) }
  } catch (error) {
    console.warn('SALLAM realtime read receipt failed; HTTP sync will recover it:', error)
  } finally {
    readReceiptInFlight.delete(conversationId)
    if (readReceiptPending.delete(conversationId)) void flushReadReceipt(conversationId)
  }
}

function notifyConnectionChange(next: boolean) {
  if (connected === next) return
  connected = next
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('sallam-realtime-status'))
}

export function isRealtimeConnected(): boolean {
  return connected && socket?.readyState === WebSocket.OPEN
}

function scheduleReconnect(currentGeneration: number) {
  if (stopped || currentGeneration !== generation || reconnectTimer !== null) return
  const delay = Math.min(30000, 750 * 2 ** Math.min(reconnectAttempt, 6))
  reconnectAttempt += 1
  reconnectTimer = window.setTimeout(() => {
    reconnectTimer = null
    void connect(currentGeneration)
  }, delay)
}

async function connect(currentGeneration: number): Promise<void> {
  if (stopped || connecting || currentGeneration !== generation || !readSallamSession()?.accessToken) return
  connecting = true
  try {
    const session = readSallamSession()
    if (!session) return
    const { ticket } = await requestSallamRealtimeTicket()
    if (stopped || currentGeneration !== generation || readSallamSession()?.userId !== session.userId) return

    const wsUrl = API_BASE.replace(/^https:/, 'wss:').replace(/^http:/, 'ws:') + '/api/v1/realtime?ticket=' + encodeURIComponent(ticket)
    const nextSocket = new WebSocket(wsUrl)
    socket = nextSocket

    nextSocket.onopen = () => {
      if (currentGeneration !== generation) { nextSocket.close(); return }
      reconnectAttempt = 0
      clearHeartbeat()
      pingTimer = window.setInterval(probeSocket, PING_INTERVAL_MS)
      notifyConnectionChange(true)
      // WebSocket delivery is best-effort while disconnected. Immediately drain
      // persisted envelopes after every successful (re)connection.
      void getSallamE2EEClient()
        .then((client) => client.receivePending())
        .then((pending) => {
          for (const message of pending) {
            useChatStore.getState().applyDecryptedSallamE2EEMessage({
              conversationId: message.conversationId,
              messageId: message.messageId,
              senderUserId: message.senderUserId,
              createdAt: message.createdAt,
              plaintext: message.plaintext,
            })
          }
        })
        .catch((error) => console.warn('SALLAM pending encrypted messages could not be restored after realtime reconnect:', error))
    }
    nextSocket.onmessage = (event) => {
      if (currentGeneration !== generation || typeof event.data !== 'string') return
      if (event.data === 'pong') {
        if (pongTimer !== null) window.clearTimeout(pongTimer)
        pongTimer = null
        return
      }
      let parsed: Record<string, unknown>
      try { parsed = JSON.parse(event.data) as Record<string, unknown> } catch { return }
      if (parsed.type === 'command_ack' || parsed.type === 'command_error') {
        const requestId = typeof parsed.requestId === 'string' ? parsed.requestId : ''
        const pending = pendingCommands.get(requestId)
        if (!pending) return
        pendingCommands.delete(requestId)
        window.clearTimeout(pending.timer)
        if (parsed.type === 'command_ack') pending.resolve(parsed.result)
        else {
          const error = parsed.error as { message?: string; code?: string } | undefined
          pending.reject(Object.assign(new Error(error?.message || 'SALLAM realtime command failed'), { code: error?.code }))
        }
        return
      }
      const frame = parsed as unknown as RealtimeFrame
      if (frame.event === 'bot_inline_results') {
        window.dispatchEvent(new CustomEvent('sallam-bot-inline-results', { detail: frame }))
        return
      }
      if (frame.event === 'bot_callback_answered') {
        window.dispatchEvent(new CustomEvent('sallam-bot-callback-answer', { detail: frame }))
        return
      }
      if (typeof frame.event === 'string' && frame.event.startsWith('call_')) {
        window.dispatchEvent(new CustomEvent('sallam-call', { detail: frame }))
        return
      }
      if (frame.event === 'poll_updated') {
        if (typeof frame.conversationId !== 'string' || !frame.poll || frame.poll.id !== frame.pollId) return
        useChatStore.setState((current) => ({
          messages: {
            ...current.messages,
            [frame.conversationId]: (current.messages[frame.conversationId] || []).map((message) =>
              message.poll?.id === frame.pollId
                ? { ...message, poll: {
                    ...message.poll,
                    question: frame.poll.question,
                    options: frame.poll.options,
                    isClosed: frame.poll.is_closed,
                    isAnonymous: frame.poll.is_anonymous,
                    allowsMultipleAnswers: frame.poll.allows_multiple_answers,
                    totalVoterCount: frame.poll.total_voter_count,
                  } }
                : message),
          },
        }))
        return
      }
      const state = useChatStore.getState()
      if (frame.event === 'typing') {
        if (typeof frame.conversationId === 'string' && frame.userId !== session.userId) applyTyping(frame.conversationId, frame.typing === true)
        return
      }
      if (frame.event === 'presence') {
        if (typeof frame.userId === 'string') applyPresence(frame.userId, frame.online === true, frame.lastSeenAt ?? null, false, frame.presenceHidden)
        return
      }
      if (frame.event === 'conversation_created') {
        void useChatStore.getState().initFromSallam().catch((error) => console.warn('SALLAM group inbox refresh failed:', error));
        return;
      }
      if (frame.event === 'conversation_updated') {
        if (typeof frame.conversationId === 'string') {
          if (frame.deleted === true || frame.removedUserId === session.userId) {
            useChatStore.setState((current) => ({
              chats: current.chats.filter((chat) => chat.id !== frame.conversationId),
              sallamConversationIds: current.sallamConversationIds.filter((id) => id !== frame.conversationId),
              messages: Object.fromEntries(Object.entries(current.messages).filter(([id]) => id !== frame.conversationId)),
              activeChatId: current.activeChatId === frame.conversationId ? null : current.activeChatId,
              showGroupSettingsModal: current.activeGroupSettingsId === frame.conversationId ? false : current.showGroupSettingsModal,
              activeGroupSettingsId: current.activeGroupSettingsId === frame.conversationId ? null : current.activeGroupSettingsId,
            }));
            return;
          }
          useChatStore.setState((current) => ({
            chats: current.chats.map((chat) => chat.id === frame.conversationId
              ? {
                  ...chat,
                  ...(frame.encryptionMode ? { encryptionMode: frame.encryptionMode } : {}),
                  ...(frame.pinnedMessageId !== undefined ? { pinnedMessageId: frame.pinnedMessageId } : {}),
                  ...(frame.disappearAfterSeconds !== undefined ? { disappearAfterSeconds: frame.disappearAfterSeconds } : {}),
                  ...(frame.title !== undefined && frame.title !== null ? { name: frame.title } : {}),
                  ...(frame.description !== undefined ? { description: frame.description || undefined } : {}),
                  ...(frame.encryptionMode === 'PLAINTEXT'
                    ? { e2eeAcceptedByMe: false, e2eeConsentRequestedBy: undefined }
                    : frame.encryptionMode === 'E2EE'
                      ? { e2eeAcceptedByMe: true, e2eeConsentRequestedBy: undefined }
                      : {}),
                }
              : chat),
          }));
          if (frame.avatarKey) {
            void downloadSallamGroupAvatar(frame.conversationId).then((blob) => {
              const avatarUrl = URL.createObjectURL(blob);
              useChatStore.setState((current) => ({
                chats: current.chats.map((chat) => chat.id === frame.conversationId ? { ...chat, avatar: avatarUrl } : chat),
                groupSettings: current.groupSettings[frame.conversationId] ? {
                  ...current.groupSettings,
                  [frame.conversationId]: { ...current.groupSettings[frame.conversationId], avatarUrl },
                } : current.groupSettings,
              }));
            }).catch((error) => console.warn('SALLAM group avatar refresh failed:', error));
          }
          void useChatStore.getState().initFromSallam().catch((error) => console.warn('SALLAM conversation refresh failed:', error));
          if (useChatStore.getState().activeChatId === frame.conversationId) {
            void useChatStore.getState().loadSallamMessages(frame.conversationId);
          }
          if (useChatStore.getState().activeGroupSettingsId === frame.conversationId) {
            void useChatStore.getState().openGroupSettingsModal(frame.conversationId);
          }
        }
        return;
      }
      if (frame.event === 'e2ee_consent_requested') {
        if (typeof frame.conversationId === 'string' && frame.requesterUserId !== session.userId) {
          useChatStore.setState((current) => ({
            chats: current.chats.map((chat) => chat.id === frame.conversationId
              ? { ...chat, e2eeConsentRequestedBy: frame.requesterUserId }
              : chat),
          }))
        }
        return
      }
      if (frame.event === 'e2ee_consent_declined') {
        if (typeof frame.conversationId === 'string') {
          useChatStore.setState((current) => ({
            chats: current.chats.map((chat) => chat.id === frame.conversationId
              ? { ...chat, e2eeConsentRequestedBy: undefined }
              : chat),
          }))
        }
        return
      }
      if (frame.event === 'e2ee_envelope') {
        if (!frame.messageId || !frame.conversationId || !frame.ciphertext || !Number.isInteger(frame.senderProtocolDeviceId)) return
        void getSallamE2EEClient()
          .then((client) => client.decryptEnvelope(frame))
          .then((plaintext) => {
            useChatStore.getState().applyDecryptedSallamE2EEMessage({
              conversationId: frame.conversationId,
              messageId: frame.messageId,
              senderUserId: frame.senderUserId,
              createdAt: frame.createdAt,
              plaintext,
            })
          })
          .catch((error) => {
            console.warn('SALLAM encrypted message could not be decrypted yet:', error)
          })
        return
      }
      if (frame.event === 'message_created' || frame.event === 'message_updated') {
        if (!frame.message || frame.message.conversationId !== frame.conversationId) return
        // A message from someone means they stopped typing it.
        if (frame.message.senderId !== session.userId) applyTyping(frame.conversationId, false)
        if (state.activeChatId === frame.conversationId && state.sallamConversationIds.includes(frame.conversationId)) {
          state.appendIncomingSallamMessage(frame.message)
          if (frame.message.senderId !== session.userId) {
            void flushReadReceipt(frame.conversationId)
          }
        } else {
          if (frame.event === 'message_created') {
            // Show the new message in the chat list now; the refresh below confirms it.
            const preview = mapSallamMessageToMessage(frame.message, session.userId)
            const fromOther = frame.message.senderId !== session.userId
            useChatStore.setState((current) => ({
              chats: current.chats.map((chat) => chat.id === frame.conversationId &&
                (!chat.lastMessageTs || new Date(chat.lastMessageTs).getTime() < preview.ts.getTime())
                ? {
                    ...chat,
                    lastMessage: preview.text || chat.lastMessage,
                    lastMessageTs: preview.ts,
                    unread: fromOther ? (chat.unread || 0) + 1 : chat.unread,
                  }
                : chat),
            }))
          }
          void state.initFromSallam().catch((error) => console.warn('SALLAM realtime inbox refresh failed:', error))
        }
        return
      }
      if (frame.event === 'receipts_updated' && frame.conversationId && Array.isArray(frame.receiptUpdates)) {
        state.applySallamReceiptUpdates(frame.conversationId, frame.receiptUpdates)
        return
      }
      if (frame.event === 'conversation_read' && frame.conversationId && frame.userId !== session.userId) {
        // The other person opened the chat: everything sent up to that moment is read.
        const cutoff = new Date(frame.readAt).getTime() + 250
        if (!Number.isFinite(cutoff)) return
        useChatStore.setState((current) => ({
          messages: {
            ...current.messages,
            [frame.conversationId]: (current.messages[frame.conversationId] || []).map((message) =>
              message.senderId === 'usr_me' && !message.id.startsWith('pending:') &&
              message.deliveryStatus !== 'READ' && message.ts.getTime() <= cutoff
                ? { ...message, deliveryStatus: 'READ' as const, read: true }
                : message),
          },
        }))
        return
      }
      if (frame.event === 'message_failed' && frame.conversationId && typeof frame.messageId === 'string') {
        // The server relayed this message and then refused to store it.
        useChatStore.setState((current) => ({
          messages: {
            ...current.messages,
            [frame.conversationId]: (current.messages[frame.conversationId] || []).filter((message) => message.id !== frame.messageId),
          },
        }))
      }
    }
    nextSocket.onerror = () => {
      try { nextSocket.close() } catch { /* already closing */ }
    }
    nextSocket.onclose = () => {
      if (socket !== nextSocket) return
      socket = null
      clearHeartbeat()
      notifyConnectionChange(false)
      rejectPendingCommands('SALLAM realtime connection closed')
      scheduleReconnect(currentGeneration)
    }
  } catch (error) {
    notifyConnectionChange(false)
    console.warn('SALLAM realtime connection failed; HTTP polling remains active:', error)
    scheduleReconnect(currentGeneration)
  } finally {
    connecting = false
  }
}

export function startSallamRealtime(): void {
  if (!stopped) return
  stopped = false
  generation += 1
  window.addEventListener('online', reviveConnection)
  document.addEventListener('visibilitychange', reviveConnection)
  void connect(generation)
}

export function stopSallamRealtime(): void {
  stopped = true
  generation += 1
  window.removeEventListener('online', reviveConnection)
  document.removeEventListener('visibilitychange', reviveConnection)
  clearHeartbeat()
  notifyConnectionChange(false)
  rejectPendingCommands('SALLAM realtime stopped')
  if (reconnectTimer !== null) {
    window.clearTimeout(reconnectTimer)
    reconnectTimer = null
  }
  const current = socket
  socket = null
  if (current && current.readyState < WebSocket.CLOSING) current.close(1000, 'Session ended')
}
