const STORAGE_KEY = 'sallam-app-lock-v1'
export type AutoLockMode = 'immediate' | '1m' | '5m' | 'off'
type LockConfig = { salt: string; hash: string; autoLock: AutoLockMode }
const bytesToHex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
const hexToBytes = (hex: string) => new Uint8Array((hex.match(/.{1,2}/g) || []).map((part) => parseInt(part, 16)))
const read = (): LockConfig | null => {
  try { const raw = localStorage.getItem(STORAGE_KEY); return raw ? JSON.parse(raw) as LockConfig : null } catch { return null }
}
async function derive(pin: string, salt: Uint8Array): Promise<string> {
  const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveBits'])
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: salt as unknown as BufferSource, iterations: 210000, hash: 'SHA-256' }, material, 256)
  return bytesToHex(new Uint8Array(bits))
}
export const appLock = {
  isEnabled: () => !!read(),
  getAutoLock: (): AutoLockMode => read()?.autoLock || 'off',
  async setPin(pin: string, autoLock: AutoLockMode = 'immediate') {
    if (!/^\d{4}$/.test(pin)) throw new Error('PIN must contain four digits')
    const salt = crypto.getRandomValues(new Uint8Array(16))
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ salt: bytesToHex(salt), hash: await derive(pin, salt), autoLock } satisfies LockConfig))
  },
  setAutoLock(autoLock: AutoLockMode) {
    const config = read()
    if (config) localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...config, autoLock }))
  },
  async verify(pin: string) {
    const config = read()
    if (!config) return true
    const actual = await derive(pin, hexToBytes(config.salt))
    if (actual.length !== config.hash.length) return false
    let diff = 0
    for (let i = 0; i < actual.length; i++) diff |= actual.charCodeAt(i) ^ config.hash.charCodeAt(i)
    return diff === 0
  },
  disable() { localStorage.removeItem(STORAGE_KEY) },
}
