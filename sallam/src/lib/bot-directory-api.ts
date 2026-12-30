import { API_BASE, readSallamSession, refreshSallamSession } from '@/lib/sallam-api'

export interface PublicBot { id: string; username: string; display_name: string; about: string }

export async function discoverBots(query = ''): Promise<PublicBot[]> {
  const session = readSallamSession()
  if (!session?.accessToken) throw new Error('Сессия SALLAM недоступна. Войдите снова.')
  const send = (token: string) => fetch(`${API_BASE}/api/v1/bots/discover?q=${encodeURIComponent(query)}`, { headers: { authorization: `Bearer ${token}` } })
  let response = await send(session.accessToken)
  if (response.status === 401 && session.refreshToken) {
    const refreshed = await refreshSallamSession(session.refreshToken)
    response = await send(refreshed.accessToken)
  }
  const payload = await response.json().catch(() => null) as { success?: boolean; data?: PublicBot[]; error?: { message?: string } } | null
  if (!response.ok || !payload?.success || !Array.isArray(payload.data)) throw new Error(payload?.error?.message || 'Не удалось загрузить каталог ботов')
  return payload.data
}

export interface BotCommand { command: string; description: string }

export async function fetchBotPublicCommands(botId: string): Promise<BotCommand[]> {
  const session = readSallamSession()
  if (!session?.accessToken) throw new Error('SALLAM session unavailable')
  const send = (token: string) => fetch(`${API_BASE}/api/v1/bots/${encodeURIComponent(botId)}/public-commands`, {
    headers: { authorization: `Bearer ${token}` },
  })
  let response = await send(session.accessToken)
  if (response.status === 401 && session.refreshToken) {
    const refreshed = await refreshSallamSession(session.refreshToken)
    response = await send(refreshed.accessToken)
  }
  const payload = await response.json().catch(() => null) as { success?: boolean; data?: BotCommand[] } | null
  if (!response.ok || !payload?.success || !Array.isArray(payload.data)) throw new Error('Could not load bot commands')
  return payload.data
}
