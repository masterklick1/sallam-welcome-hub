import { API_BASE, readSallamSession, refreshSallamSession } from '@/lib/sallam-api'
import { SallamE2EEClient } from './sallam-e2ee-client'
import { SallamE2EERelayHttpApi } from './sallam-e2ee-http-api'

let active: { userId: string; promise: Promise<SallamE2EEClient> } | null = null

const INDEXED_DB_OWNER_KEY = 'sallam-e2ee-indexeddb-owner'

function assertProtocolStoreAccount(userId: string): void {
  if (typeof localStorage === 'undefined') throw new Error('SALLAM encrypted storage is unavailable in this browser.')
  const owner = localStorage.getItem(INDEXED_DB_OWNER_KEY)
  if (owner && owner !== userId) {
    throw new Error('This browser profile already holds SALLAM encryption keys for another account. Use a separate browser profile for each SALLAM account; do not clear the existing keys if you need access to its encrypted history.')
  }
  if (!owner) localStorage.setItem(INDEXED_DB_OWNER_KEY, userId)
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
  assertProtocolStoreAccount(session.userId)

  if (active?.userId === session.userId) return active.promise

  if (active) {
    const previous = active
    active = null
    await previous.promise.then((client) => client.stop()).catch(() => undefined)
  }

  const api = new SallamE2EERelayHttpApi({
    baseUrl: API_BASE,
    getAccessToken: () => readSallamSession()?.accessToken ?? '',
    fetcher: authenticatedFetch,
  })
  const promise = SallamE2EEClient.create({ userId: session.userId, api })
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
}
