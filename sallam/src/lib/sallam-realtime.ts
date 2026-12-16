import { API_BASE, readSallamSession, requestSallamRealtimeTicket } from '@/lib/sallam-api'
import { useChatStore } from '@/store/chatStore'

type RealtimeFrame = {
  event?: 'new_message' | 'receipts_updated'
  conversationId?: string
}

let socket: WebSocket | null = null
let reconnectTimer: number | null = null
let reconnectAttempt = 0
let generation = 0
let stopped = true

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
    }
    nextSocket.onmessage = (event) => {
      if (currentGeneration !== generation || typeof event.data !== 'string') return
      let frame: RealtimeFrame
      try { frame = JSON.parse(event.data) as RealtimeFrame } catch { return }
      if (!frame.conversationId || !['new_message', 'receipts_updated'].includes(frame.event || '')) return
      const state = useChatStore.getState()
      if (state.activeChatId === frame.conversationId && state.sallamConversationIds.includes(frame.conversationId)) {
        void state.loadSallamMessages(frame.conversationId)
      } else {
        void state.initFromSallam().catch((error) => console.warn('SALLAM realtime inbox refresh failed:', error))
      }
    }
    nextSocket.onerror = () => {
      try { nextSocket.close() } catch { /* already closing */ }
    }
    nextSocket.onclose = () => {
      if (socket === nextSocket) socket = null
      scheduleReconnect(currentGeneration)
    }
  } catch (error) {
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
  if (reconnectTimer !== null) {
    window.clearTimeout(reconnectTimer)
    reconnectTimer = null
  }
  const current = socket
  socket = null
  if (current && current.readyState < WebSocket.CLOSING) current.close(1000, 'Session ended')
}
