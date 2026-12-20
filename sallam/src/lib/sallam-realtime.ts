import { API_BASE, markSallamConversationRead, readSallamSession, requestSallamRealtimeTicket } from '@/lib/sallam-api'
import type { SallamMessage } from '@/lib/sallam-api'
import { useChatStore } from '@/store/chatStore'

type ReceiptUpdate = {
  messageId: string
  senderId: string
  receipts: Array<{ userId: string; status: 'SENT' | 'DELIVERED' | 'READ' }>
}

type RealtimeFrame =
  | { event: 'message_created' | 'message_updated'; conversationId: string; message: SallamMessage }
  | { event: 'receipts_updated'; conversationId: string; userId: string; readAt: string; receiptUpdates: ReceiptUpdate[] }
  | { event: 'conversation_read'; conversationId: string; userId: string; readAt: string }
  | { event: 'message_failed'; conversationId: string; messageId: string }

let socket: WebSocket | null = null
let reconnectTimer: number | null = null
let reconnectAttempt = 0
let generation = 0
let stopped = true
let connected = false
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

export function sendSallamMessageRealtime(input: {
  conversationId: string; text: string; clientMessageId: string; replyToId?: string
}): Promise<SallamMessage & { duplicate: boolean }> {
  return sendRealtimeCommand({ type: 'send_message', ...input })
}

export function markSallamConversationReadRealtime(conversationId: string): Promise<{
  conversationId: string; readAt: string;
  receiptUpdates: Array<{ messageId: string; senderId: string; receipts: Array<{ userId: string; status: 'SENT' | 'DELIVERED' | 'READ'; deliveredAt?: string | null; readAt?: string | null }> }>;
}> {
  return sendRealtimeCommand({ type: 'mark_read', conversationId })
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
  if (stopped || currentGeneration !== generation || !readSallamSession()?.accessToken) return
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
      notifyConnectionChange(true)
    }
    nextSocket.onmessage = (event) => {
      if (currentGeneration !== generation || typeof event.data !== 'string') return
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
          const error = parsed.error as { message?: string } | undefined
          pending.reject(new Error(error?.message || 'SALLAM realtime command failed'))
        }
        return
      }
      const frame = parsed as unknown as RealtimeFrame
      const state = useChatStore.getState()
      if (frame.event === 'message_created' || frame.event === 'message_updated') {
        if (!frame.message || frame.message.conversationId !== frame.conversationId) return
        if (state.activeChatId === frame.conversationId && state.sallamConversationIds.includes(frame.conversationId)) {
          state.appendIncomingSallamMessage(frame.message)
          if (frame.message.senderId !== session.userId) {
            void flushReadReceipt(frame.conversationId)
          }
        } else {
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
      if (socket === nextSocket) socket = null
      notifyConnectionChange(false)
      rejectPendingCommands('SALLAM realtime connection closed')
      scheduleReconnect(currentGeneration)
    }
  } catch (error) {
    notifyConnectionChange(false)
    console.warn('SALLAM realtime connection failed; HTTP polling remains active:', error)
    scheduleReconnect(currentGeneration)
  }
}

export function startSallamRealtime(): void {
  if (!stopped) return
  stopped = false
  generation += 1
  void connect(generation)
}

export function stopSallamRealtime(): void {
  stopped = true
  generation += 1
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
