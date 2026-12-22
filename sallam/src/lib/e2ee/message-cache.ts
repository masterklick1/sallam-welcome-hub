import { getSallamInstallationId } from '@/lib/sallam-api'

const DB_NAME = 'sallam-e2ee-message-cache'
const DB_VERSION = 1
const KEY_STORE = 'keys'
const MESSAGE_STORE = 'messages'

type StoredKey = { id: string; key: CryptoKey }
type StoredMessage = {
  id: string
  conversationKey: string
  messageId: string
  iv: Uint8Array
  ciphertext: ArrayBuffer
  createdAt: number
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed'))
  })
}

function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve()
    transaction.onerror = () => reject(transaction.error ?? new Error('IndexedDB transaction failed'))
    transaction.onabort = () => reject(transaction.error ?? new Error('IndexedDB transaction aborted'))
  })
}

function openDatabase(): Promise<IDBDatabase> {
  if (typeof indexedDB === 'undefined' || !globalThis.crypto?.subtle) {
    return Promise.reject(new Error('Secure local message storage is unavailable in this browser.'))
  }
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION)
    request.onupgradeneeded = () => {
      const db = request.result
      if (!db.objectStoreNames.contains(KEY_STORE)) db.createObjectStore(KEY_STORE, { keyPath: 'id' })
      if (!db.objectStoreNames.contains(MESSAGE_STORE)) {
        const store = db.createObjectStore(MESSAGE_STORE, { keyPath: 'id' })
        store.createIndex('conversationKey', 'conversationKey', { unique: false })
      }
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('Could not open secure local message storage.'))
  })
}

async function getOrCreateKey(db: IDBDatabase, keyId: string): Promise<CryptoKey> {
  const read = db.transaction(KEY_STORE, 'readonly')
  const existing = await requestResult(read.objectStore(KEY_STORE).get(keyId)) as StoredKey | undefined
  if (existing?.key) return existing.key

  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
  const write = db.transaction(KEY_STORE, 'readwrite')
  const completed = transactionDone(write)
  try {
    await requestResult(write.objectStore(KEY_STORE).add({ id: keyId, key } satisfies StoredKey))
    await completed
    return key
  } catch {
    await completed.catch(() => undefined)
    // Another tab may have won the create race. Always use the persisted winner.
    const retry = db.transaction(KEY_STORE, 'readonly')
    const winner = await requestResult(retry.objectStore(KEY_STORE).get(keyId)) as StoredKey | undefined
    if (winner?.key) return winner.key
    throw new Error('Could not initialize the secure local message key.')
  }
}

function identityKeys(userId: string, conversationId: string) {
  const keyId = `${userId}:${getSallamInstallationId()}`
  return { keyId, conversationKey: `${keyId}:${conversationId}` }
}

export async function cacheSallamE2EEMessage(
  userId: string,
  conversationId: string,
  messageId: string,
  plaintext: string,
): Promise<void> {
  if (!userId || !conversationId || !messageId) throw new Error('Encrypted message cache identity is invalid.')
  const db = await openDatabase()
  try {
    const { keyId, conversationKey } = identityKeys(userId, conversationId)
    const key = await getOrCreateKey(db, keyId)
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const aad = new TextEncoder().encode(`${conversationKey}:${messageId}`)
    const ciphertext = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: aad },
      key,
      new TextEncoder().encode(plaintext),
    )
    const transaction = db.transaction(MESSAGE_STORE, 'readwrite')
    transaction.objectStore(MESSAGE_STORE).put({
      id: `${conversationKey}:${messageId}`,
      conversationKey,
      messageId,
      iv,
      ciphertext,
      createdAt: Date.now(),
    } satisfies StoredMessage)
    await transactionDone(transaction)
  } finally {
    db.close()
  }
}

export async function readSallamE2EEMessageCache(
  userId: string,
  conversationId: string,
): Promise<Map<string, string>> {
  const result = new Map<string, string>()
  if (!userId || !conversationId) return result
  const db = await openDatabase()
  try {
    const { keyId, conversationKey } = identityKeys(userId, conversationId)
    const key = await getOrCreateKey(db, keyId)
    const transaction = db.transaction(MESSAGE_STORE, 'readonly')
    const records = await requestResult(
      transaction.objectStore(MESSAGE_STORE).index('conversationKey').getAll(conversationKey),
    ) as StoredMessage[]
    for (const record of records) {
      try {
        const aad = new TextEncoder().encode(`${conversationKey}:${record.messageId}`)
        const plaintext = await crypto.subtle.decrypt(
          { name: 'AES-GCM', iv: record.iv as BufferSource, additionalData: aad },
          key,
          record.ciphertext,
        )
        result.set(record.messageId, new TextDecoder().decode(plaintext))
      } catch {
        // Corrupt or stale cache entries are ignored; server metadata remains authoritative.
      }
    }
    return result
  } finally {
    db.close()
  }
}
