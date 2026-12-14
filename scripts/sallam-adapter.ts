import path from 'node:path'
import type { Plugin } from 'vite'

export function protectLegacySource(code: string, id: string): string {
  if (id.endsWith('/sallam/src/store/auth.ts')) {
    return code
      .replace('login: async (login, password) => {', "login: async (login, password) => {\n    set({ isLoading: false, error: 'Сервис SALLAM ещё не подключён. Старый сервер отключён.' }); return;")
      .replace('tryAutoLogin: async () => {', 'tryAutoLogin: async () => {\n    return;')
      .replace('checkLogin: async (login) => {', 'checkLogin: async (login) => {\n    return false;')
      .replace('sendRegistrationEmail: async (login, password, email, phone, displayName) => {', "sendRegistrationEmail: async (login, password, email, phone, displayName) => {\n    set({ isLoading: false, error: 'Сервис регистрации SALLAM ещё не подключён.' }); return;")
  }
  if (id.endsWith('/sallam/src/lib/tinode-client.ts')) {
    return code
      .replace(/const HOST = .*\n/, "const HOST = 'legacy-service-disabled.invalid'\n")
      .replace(/const API_KEY = .*\n/, "const API_KEY = ''\n")
      .replace('export function getTinode(): Tinode {', "export function getTinode(): Tinode {\n  throw new Error('Сервис SALLAM ещё не подключён. Старый сервер отключён.');")
      .replace('if (!ref) return undefined', 'if (!ref || !ref.startsWith("data:")) return undefined')
  }
  if (id.endsWith('/sallam/src/lib/bot-api.ts')) {
    return code.replace('function buildHeaders(ownerUserId: string): HeadersInit {', "function buildHeaders(ownerUserId: string): HeadersInit {\n  throw new Error('API ботов SALLAM ещё не подключён.');")
  }
  if (id.endsWith('/sallam/src/lib/email-auth.ts')) {
    return code.replace('const response = await fetch(url, {', "throw new Error('API регистрации SALLAM ещё не подключён.');\n    const response = await fetch(url, {")
  }
  return code
}

export function sallamAdapter(): Plugin {
  return {
    name: 'sallam-original-client-adapter',
    enforce: 'pre',
    async resolveId(source, importer) {
      if (source.startsWith('@/') && importer?.includes('/sallam/src/')) {
        return this.resolve(path.resolve('sallam/src', source.slice(2)), importer, { skipSelf: true })
      }
      return null
    },
    transform(code, id) {
      const cleanId = id.split('?')[0] ?? id
      const protectedCode = protectLegacySource(code, cleanId)
      const result = cleanId.includes('/sallam/src/')
        ? protectedCode.replace(/(['"])@\/([^'"\n]+)\1/g, (_match, quote: string, target: string) => {
            const relative = path.relative(path.dirname(cleanId), path.resolve('sallam/src', target)).replaceAll('\\', '/')
            return `${quote}${relative.startsWith('.') ? relative : `./${relative}`}${quote}`
          })
        : protectedCode
      return result === code ? null : { code: result, map: null }
    },
  }
}
