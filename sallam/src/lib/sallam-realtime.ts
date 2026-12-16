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

let socket: WebSocket | null = null
let reconnectTimer: number | null = null
let reconnectAttempt = 0
let generation = 0
let stopped = true
let connected = false
const readReceiptInFlight = new Set<string>()
const readReceiptPending = new Set<string>()

async function flushReadReceipt(conversationId: string) {
  if (readReceiptInFlight.has(conversationId)) {
    readReceiptPending.add(conversationId)
    return
  }
  readReceiptInFlight.add(conversationId)
  try {
    await markSallamConversationRead(conversationId)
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
      let frame: RealtimeFrame
      try { frame = JSON.parse(event.data) as RealtimeFrame } catch { return }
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
      }
    }
    nextSocket.onerror = () => {
      try { nextSocket.close() } catch { /* already closing */ }
    }
    nextSocket.onclose = () => {
      if (socket === nextSocket) socket = null
      notifyConnectionChange(false)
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
  if (reconnectTimer !== null) {
    window.clearTimeout(reconnectTimer)
    reconnectTimer = null
  }
  const current = socket
  socket = null
  if (current && current.readyState < WebSocket.CLOSING) current.close(1000, 'Session ended')
}
