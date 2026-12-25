import { API_BASE, readSallamSession, refreshSallamSession } from '@/lib/sallam-api'
import { SallamE2EEClient } from './sallam-e2ee-client'
import { SallamE2EERelayHttpApi } from './sallam-e2ee-http-api'
import { indexedDbStore } from '@open-e2ee/signal-protocol-sdk/local/store/web'
import { webSqliteStore } from '@open-e2ee/signal-protocol-sdk/local/store/web-sqlite'

let active: { userId: string; promise: Promise<SallamE2EEClient> } | null = null
let releaseProtocolLock: (() => void) | null = null
let protocolLockTask: Promise<void> | null = null

async function acquireProtocolTabLock(userId: string): Promise<void> {
  if (typeof navigator === 'undefined' || !('locks' in navigator) || !navigator.locks?.request) {
    throw new Error('Encrypted messaging requires a browser with tab coordination. Update your browser before enabling E2EE.')
  }

  let resolveAcquired!: () => void
  let rejectAcquired!: (error: Error) => void
  let release!: () => void
  const acquired = new Promise<void>((resolve, reject) => {
    resolveAcquired = resolve
    rejectAcquired = reject
  })
  const hold = new Promise<void>((resolve) => { release = resolve })
  const task = navigator.locks.request(
    `sallam-e2ee-protocol-store:${userId}`,
    { mode: 'exclusive', ifAvailable: true },
    async (lock) => {
      if (!lock) {
        rejectAcquired(new Error('SALLAM encryption is already active in another tab. Close the other SALLAM tab and retry.'))
        return
      }
      releaseProtocolLock = release
      resolveAcquired()
      await hold
    },
  ).then(() => undefined).catch((error) => {
    rejectAcquired(error instanceof Error ? error : new Error('Could not acquire the SALLAM encryption tab lock.'))
  })
  protocolLockTask = task
  try {
    await acquired
  } catch (error) {
    await task.catch(() => undefined)
    protocolLockTask = null
    throw error
  }
}

async function releaseProtocolTabLock(): Promise<void> {
  const release = releaseProtocolLock
  releaseProtocolLock = null
  release?.()
  await protocolLockTask?.catch(() => undefined)
  protocolLockTask = null
}

const INDEXED_DB_OWNER_KEY = 'sallam-e2ee-indexeddb-owner'
const STORAGE_MODE_PREFIX = 'sallam-e2ee-storage-mode:'

async function accountDatabaseName(userId: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(userId))
  const suffix = Array.from(new Uint8Array(digest).slice(0, 12), (byte) => byte.toString(16).padStart(2, '0')).join('')
  return `sallam-e2ee-${suffix}.db`
}

function assertIndexedDbAccount(userId: string): void {
  if (typeof localStorage === 'undefined') throw new Error('SALLAM encrypted storage is unavailable in this browser.')
  const owner = localStorage.getItem(INDEXED_DB_OWNER_KEY)
  if (owner && owner !== userId) {
    throw new Error('This browser profile already holds SALLAM encryption keys for another account. Use a separate browser profile for each SALLAM account; do not clear the existing keys if you need access to its encrypted history.')
  }
  if (!owner) localStorage.setItem(INDEXED_DB_OWNER_KEY, userId)
}

async function createAccountStorage(userId: string) {
  const modeKey = `${STORAGE_MODE_PREFIX}${userId}`
  const storedMode = typeof localStorage === 'undefined' ? null : localStorage.getItem(modeKey)
  const supportsOpfs = typeof navigator !== 'undefined' && typeof navigator.storage?.getDirectory === 'function'

  if (storedMode === 'indexeddb') {
    assertIndexedDbAccount(userId)
    return indexedDbStore()
  }
  if (storedMode === 'web-sqlite' && !supportsOpfs) {
    throw new Error('This SALLAM account uses encrypted browser storage that is unavailable in this browser. Return to the browser profile where this account was first enabled.')
  }
  if (supportsOpfs) {
    try {
      const storage = await webSqliteStore({ name: await accountDatabaseName(userId) })
      if (typeof localStorage !== 'undefined') localStorage.setItem(modeKey, 'web-sqlite')
      return storage
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      if (!/OPFS_UNAVAILABLE|WebAssembly|wasm|SecurityError/i.test(detail) || storedMode === 'web-sqlite') throw error
    }
  }

  assertIndexedDbAccount(userId)
  localStorage?.setItem(modeKey, 'indexeddb')
  return indexedDbStore()
}

async function authenticatedFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const headers = new Headers(init?.headers)
  const first = await fetch(input, { ...init, headers })
  if (first.status !== 401) return first

  const session = readSallamSession()
  if (!session?.refreshToken) return first

  await refreshSallamSession(session.refreshToken)
  const refreshed = readSallamSession()
  if (!refreshed?.accessToken) return first

  const retryHeaders = new Headers(init?.headers)
  retryHeaders.set('Authorization', `Bearer ${refreshed.accessToken}`)
  return fetch(input, { ...init, headers: retryHeaders })
}

/**
 * Opens the device-local Signal protocol store for the currently authenticated
 * SALLAM installation. Private identity and ratchet state never leave IndexedDB.
 */
export async function getSallamE2EEClient(): Promise<SallamE2EEClient> {
  const session = readSallamSession()
  if (!session?.userId || !session.accessToken) throw new Error('Sign in to SALLAM before enabling encrypted messaging.')
  if (active?.userId === session.userId) return active.promise

  if (active) {
    const previous = active
    active = null
    await previous.promise.then((client) => client.stop()).catch(() => undefined)
  }

  const previous = active
  const api = new SallamE2EERelayHttpApi({
    baseUrl: API_BASE,
    getAccessToken: () => readSallamSession()?.accessToken ?? '',
    fetcher: authenticatedFetch,
  })

  // Publish the in-flight promise before the first await. Realtime inbox
  // delivery and chat history restoration can request the client together
  // after F5; they must share one lock acquisition and one protocol client.
  const promise = (async () => {
    if (previous) {
      await previous.promise.then((client) => client.stop()).catch(() => undefined)
    }
    await acquireProtocolTabLock(session.userId)
    try {
      const storage = await createAccountStorage(session.userId)
      return await SallamE2EEClient.create({ userId: session.userId, api, storage })
    } catch (error) {
      await releaseProtocolTabLock()
      throw error
    }
  })()
  active = { userId: session.userId, promise }

  try {
    return await promise
  } catch (error) {
    if (active?.promise === promise) active = null
    throw error
  }
}

/** Stop protocol work without deleting device-local cryptographic state. */
export async function closeSallamE2EEClient(): Promise<void> {
  const previous = active
  active = null
  if (previous) await previous.promise.then((client) => client.stop()).catch(() => undefined)
  await releaseProtocolTabLock()
}
