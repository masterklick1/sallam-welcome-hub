import { API_BASE, readSallamSession, refreshSallamSession } from '@/lib/sallam-api'

export interface BotInlineArticle {
  type: 'article'
  id: string
  title: string
  description?: string
  url?: string
  input_message_content: { message_text: string }
}

export interface BotInlineQueryReceipt {
  inline_query_id: string
  update_id: number
  expires_at: string
  delivery: 'webhook' | 'polling'
}

export interface BotRecord {
  id: string
  owner_user_id: string
  username: string
  display_name: string
  about: string
  welcome_message: string
  instructions: string
  auto_reply_enabled: boolean
  is_active: boolean
  created_at: string
  updated_at: string
  webhook_url?: string
  webhook_last_status?: number
  webhook_last_error?: string
  webhook_last_delivery_at?: string
  provision_status?: 'pending' | 'ready' | 'failed'
  provision_error?: string
}

interface ApiResponse<T> { success: boolean; data: T | null; error: { message?: string } | null }

async function call<T>(path: string, method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', body?: unknown): Promise<T> {
  const session = readSallamSession()
  if (!session?.accessToken) throw new Error('Сессия SALLAM недоступна. Войдите снова.')
  const send = (token: string) => fetch(`${API_BASE}${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  let response = await send(session.accessToken)
  if (response.status === 401 && session.refreshToken) {
    const refreshed = await refreshSallamSession(session.refreshToken)
    response = await send(refreshed.accessToken)
  }
  const payload = await response.json().catch(() => null) as ApiResponse<T> | null
  if (!response.ok || !payload?.success || payload.data === null) {
    throw new Error(payload?.error?.message || `SALLAM Bot API: HTTP ${response.status}`)
  }
  return payload.data
}

export function listBots(_ownerUserId?: string): Promise<BotRecord[]> {
  return call('/api/v1/bots', 'GET')
}
export function createBot(_ownerUserId: string, input: { display_name: string; username: string; about?: string }): Promise<{ bot: BotRecord; api_token: string }> {
  return call('/api/v1/bots', 'POST', input)
}
export interface BotUpdateQueueStatus {
  mode: 'webhook' | 'polling'
  webhook_url: string | null
  pending_update_count: number
  oldest_pending: null | { update_id: number; created_at: string; delivery_attempts: number; next_attempt_at: string | null; last_error: string | null }
  last_webhook_http_status: number | null
  last_webhook_error: string | null
  last_webhook_delivery_at: string | null
}
export function getBotUpdateQueueStatus(botId: string): Promise<BotUpdateQueueStatus> {
  return call(`/api/v1/bots/${encodeURIComponent(botId)}/updates/status`, 'GET')
}
export interface BotAnalytics {
  days: 7 | 30
  messages: { outgoing: number; ai_replies: number; active_chats: number; active_users: number }
  webhook: {
    delivered: number; failed: number; avg_latency_ms: number; pending_updates: number
    last_status: number | null; last_error: string | null; last_delivery_at: string | null
  }
  series: Array<{ day: string; webhook_delivered: number; webhook_failed: number }>
}
export function getBotAnalytics(botId: string, days: 7 | 30 = 7): Promise<BotAnalytics> {
  return call(`/api/v1/bots/${encodeURIComponent(botId)}/analytics?days=${days}`, 'GET')
}
export interface BotCommand {
  command: string
  description: string
}
export function listBotCommands(botId: string): Promise<BotCommand[]> {
  return call(`/api/v1/bots/${encodeURIComponent(botId)}/commands`, 'GET')
}
export function saveBotCommands(botId: string, commands: BotCommand[]): Promise<BotCommand[]> {
  return call(`/api/v1/bots/${encodeURIComponent(botId)}/commands`, 'PUT', { commands })
}
export function updateBot(_ownerUserId: string, botId: string, input: { display_name?: string; username?: string; about?: string; welcome_message?: string; instructions?: string; auto_reply_enabled?: boolean }): Promise<BotRecord> {
  return call(`/api/v1/bots/${encodeURIComponent(botId)}`, 'PATCH', input)
}
export function deleteBot(_ownerUserId: string, botId: string): Promise<BotRecord> {
  return call(`/api/v1/bots/${encodeURIComponent(botId)}`, 'DELETE')
}
export function regenerateBotToken(_ownerUserId: string, botId: string): Promise<{ bot: BotRecord; api_token: string }> {
  return call(`/api/v1/bots/${encodeURIComponent(botId)}/tokens/regenerate`, 'POST', {})
}
export function revokeBotToken(_ownerUserId: string, botId: string): Promise<BotRecord> {
  return call(`/api/v1/bots/${encodeURIComponent(botId)}/tokens/revoke`, 'POST', {})
}
export function setBotWebhook(_ownerUserId: string, botId: string, input: { url: string; secret: string }): Promise<BotRecord> {
  return call(`/api/v1/bots/${encodeURIComponent(botId)}/webhook`, 'POST', input)
}
export function deleteBotWebhook(_ownerUserId: string, botId: string): Promise<BotRecord> {
  return call(`/api/v1/bots/${encodeURIComponent(botId)}/webhook`, 'DELETE')
}
type BotUpdate = { update_id: number; type: string; payload: unknown; created_at: string }
export function createTestUpdate(_ownerUserId: string, botId: string, input: { chat_id: string; text: string }): Promise<BotUpdate> {
  return call(`/api/v1/bots/${encodeURIComponent(botId)}/updates/test`, 'POST', input)
}
export function createIncomingUpdate(_ownerUserId: string, botId: string, input: { chat_id: string; text: string }): Promise<BotUpdate> {
  return call(`/api/v1/bots/${encodeURIComponent(botId)}/updates/incoming`, 'POST', input)
}

export function createBotInlineQuery(botId: string, query: string, offset = ''): Promise<BotInlineQueryReceipt> {
  return call(`/api/v1/bots/${encodeURIComponent(botId)}/inline-query`, 'POST', { query, offset })
}

export function openBotChat(_ownerUserId: string, botId: string): Promise<{ conversationId: string; created: boolean }> {
  return call(`/api/v1/bots/${encodeURIComponent(botId)}/chat`, 'POST', {})
}

export interface BotKnowledgeDocument {
  id: string
  file_name: string
  mime_type: string
  size_bytes: number
  status: string
  error: string | null
  chunks: number
  created_at: string
}

async function uploadKnowledgeFile(botId: string, file: File): Promise<BotKnowledgeDocument> {
  const session = readSallamSession()
  if (!session?.accessToken) throw new Error('Сессия SALLAM недоступна. Войдите снова.')
  const send = (token: string) => {
    const form = new FormData()
    form.append('file', file)
    return fetch(`${API_BASE}/api/v1/bots/${encodeURIComponent(botId)}/knowledge`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
      body: form,
    })
  }
  let response = await send(session.accessToken)
  if (response.status === 401 && session.refreshToken) {
    const refreshed = await refreshSallamSession(session.refreshToken)
    response = await send(refreshed.accessToken)
  }
  const payload = await response.json().catch(() => null) as ApiResponse<BotKnowledgeDocument> | null
  if (!response.ok || !payload?.success || payload.data === null) {
    throw new Error(payload?.error?.message || `SALLAM Bot API: HTTP ${response.status}`)
  }
  return payload.data
}

export function listBotKnowledge(botId: string): Promise<BotKnowledgeDocument[]> {
  return call(`/api/v1/bots/${encodeURIComponent(botId)}/knowledge`, 'GET')
}
export function uploadBotKnowledge(botId: string, file: File): Promise<BotKnowledgeDocument> {
  return uploadKnowledgeFile(botId, file)
}
export interface BotKnowledgeBackfillResult { bot_id: string; scanned: number; indexed: number; remainingUnknown: boolean }
export function backfillBotKnowledge(botId: string, limit = 50): Promise<BotKnowledgeBackfillResult> {
  return call(`/api/v1/bots/${encodeURIComponent(botId)}/knowledge/backfill`, "POST", { limit })
}
export function deleteBotKnowledge(botId: string, documentId: string): Promise<{ deleted: boolean; id: string }> {
  return call(`/api/v1/bots/${encodeURIComponent(botId)}/knowledge/${encodeURIComponent(documentId)}`, 'DELETE')
}
