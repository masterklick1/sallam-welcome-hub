import { useEffect, useState } from 'react'

const PIN_KEY = 'sgo_hidden_pin_v1'
const IDS_KEY = 'sgo_hidden_chat_ids_v1'
const ITERATIONS = 210_000

type PinConfig = { salt: string; hash: string }
type Listener = () => void

const listeners = new Set<Listener>()
let unlocked = false

const emit = () => listeners.forEach((listener) => listener())
const bytesToHex = (bytes: Uint8Array) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
const hexToBytes = (hex: string) => new Uint8Array((hex.match(/.{1,2}/g) || []).map((part) => Number.parseInt(part, 16)))

function readPin(): PinConfig | null {
  try {
    const raw = localStorage.getItem(PIN_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<PinConfig>
    return typeof parsed.salt === 'string' && typeof parsed.hash === 'string' ? { salt: parsed.salt, hash: parsed.hash } : null
  } catch {
    return null
  }
}

function readIds(): string[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(IDS_KEY) || '[]')
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : []
  } catch {
    return []
  }
}

async function derive(pin: string, salt: Uint8Array): Promise<string> {
  const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveBits'])
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: salt as unknown as BufferSource, iterations: ITERATIONS, hash: 'SHA-256' },
    material,
    256,
  )
  return bytesToHex(new Uint8Array(bits))
}

function constantTimeEqual(left: string, right: string): boolean {
  let diff = left.length ^ right.length
  const length = Math.max(left.length, right.length)
  for (let index = 0; index < length; index += 1) {
    diff |= (left.charCodeAt(index) || 0) ^ (right.charCodeAt(index) || 0)
  }
  return diff === 0
}

export const hiddenChats = {
  hasPin: () => !!readPin(),

  async setPin(pin: string): Promise<void> {
    if (!/^\d{4}$/.test(pin)) throw new Error('PIN must contain four digits')
    const salt = crypto.getRandomValues(new Uint8Array(16))
    const hash = await derive(pin, salt)
    localStorage.setItem(PIN_KEY, JSON.stringify({ salt: bytesToHex(salt), hash } satisfies PinConfig))
    emit()
  },

  async verifyPin(pin: string): Promise<boolean> {
    if (!/^\d{4}$/.test(pin)) return false
    const config = readPin()
    if (!config) return false
    try {
      return constantTimeEqual(await derive(pin, hexToBytes(config.salt)), config.hash)
    } catch {
      return false
    }
  },

  isChatHidden(chatId: string): boolean {
    return readIds().includes(chatId)
  },

  hideChat(chatId: string): void {
    const ids = readIds()
    if (!ids.includes(chatId)) localStorage.setItem(IDS_KEY, JSON.stringify([...ids, chatId]))
    emit()
  },

  unhideChat(chatId: string): void {
    localStorage.setItem(IDS_KEY, JSON.stringify(readIds().filter((id) => id !== chatId)))
    emit()
  },

  getHiddenIds: readIds,
  isUnlocked: () => unlocked,

  unlock(): void {
    unlocked = true
    emit()
  },

  lock(): void {
    if (!unlocked) return
    unlocked = false
    emit()
  },

  subscribe(listener: Listener): () => void {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  },
}

if (typeof window !== 'undefined') {
  const autoLock = () => hiddenChats.lock()
  window.addEventListener('blur', autoLock)
  window.addEventListener('pagehide', autoLock)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') autoLock()
  })
  window.addEventListener('storage', (event) => {
    if (event.key === IDS_KEY || event.key === PIN_KEY) emit()
  })
}

export function useHiddenChatsState() {
  const [state, setState] = useState(() => ({ unlocked, ids: readIds(), hasPin: !!readPin() }))
  useEffect(() => hiddenChats.subscribe(() => setState({ unlocked, ids: readIds(), hasPin: !!readPin() })), [])
  return state
}
