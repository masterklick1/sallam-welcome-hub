/**
 * Persistent cache for ordinary (non-E2EE) SALLAM attachments.
 *
 * E2EE ciphertext/plaintext is deliberately handled by e2ee/media-crypto.ts
 * and must opt out at the download call site.
 */
const DB_NAME = 'sallam-media-cache';
const DB_VERSION = 2;
const STORE_NAME = 'media';
const MAX_MEDIA_BYTES = 50 * 1024 * 1024;
const MAX_CACHE_BYTES = 250 * 1024 * 1024;

type CachedMediaRecord = {
  key: string;
  userId: string;
  attachmentId: string;
  blob: Blob;
  mimeType: string;
  size: number;
  cachedAt: number;
};

const opening = new Map<string, Promise<IDBDatabase>>();

function openDatabase(): Promise<IDBDatabase> {
  if (typeof indexedDB === 'undefined') return Promise.reject(new Error('IndexedDB is unavailable.'));
  const existing = opening.get(DB_NAME);
  if (existing) return existing;
  const pending = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'key' }).createIndex('cachedAt', 'cachedAt', { unique: false });
      } else {
        const store = request.transaction?.objectStore(STORE_NAME);
        if (store && !store.indexNames.contains('cachedAt')) store.createIndex('cachedAt', 'cachedAt', { unique: false });
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      resolve(db);
    };
    request.onerror = () => reject(request.error ?? new Error('Could not open media cache.'));
    request.onblocked = () => reject(new Error('Media cache upgrade is blocked.'));
  });
  opening.set(DB_NAME, pending);
  void pending.catch(() => opening.delete(DB_NAME));
  return pending;
}

function recordKey(userId: string, attachmentId: string): string {
  return `${userId}:${attachmentId}`;
}

/** Returns null on cache misses and storage failures. Cache is scoped to the signed-in account. */
export async function getCachedMediaBlob(userId: string, attachmentId: string): Promise<Blob | null> {
  if (!userId || !attachmentId) return null;
  let db: IDBDatabase | undefined;
  try {
    db = await openDatabase();
    const record = await new Promise<CachedMediaRecord | undefined>((resolve, reject) => {
      const request = db!.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME).get(recordKey(userId, attachmentId));
      request.onsuccess = () => resolve(request.result as CachedMediaRecord | undefined);
      request.onerror = () => reject(request.error ?? new Error('Media cache read failed.'));
    });
    if (!record || record.userId !== userId || record.attachmentId !== attachmentId ||
        !(record.blob instanceof Blob) || record.size !== record.blob.size ||
        record.size < 1 || record.size > MAX_MEDIA_BYTES) return null;
    // Refresh recency best-effort so the next write can evict true least-recently-used entries.
    try {
      const touch = db.transaction(STORE_NAME, 'readwrite');
      touch.objectStore(STORE_NAME).put({ ...record, cachedAt: Date.now() });
    } catch { /* Cache reads must remain available if recency metadata cannot be updated. */ }
    return record.blob;
  } catch {
    return null;
  }
}

/** Best-effort write. Invalid/oversized blobs and unavailable IndexedDB are ignored safely. */
export async function cacheMediaBlob(userId: string, attachmentId: string, blob: Blob): Promise<void> {
  if (!userId || !attachmentId || !(blob instanceof Blob) || blob.size < 1 || blob.size > MAX_MEDIA_BYTES) return;
  let db: IDBDatabase | undefined;
  try {
    db = await openDatabase();
    await new Promise<void>((resolve, reject) => {
      const transaction = db!.transaction(STORE_NAME, 'readwrite');
      const store = transaction.objectStore(STORE_NAME);
      const key = recordKey(userId, attachmentId);
      const request = store.getAll();
      request.onsuccess = () => {
        const records = (request.result as CachedMediaRecord[]).filter((record) => record.key !== key);
        let totalBytes = records.reduce((total, record) => total + (Number.isFinite(record.size) ? record.size : 0), 0);
        records.sort((a, b) => a.cachedAt - b.cachedAt);
        for (const record of records) {
          if (totalBytes + blob.size <= MAX_CACHE_BYTES) break;
          store.delete(record.key);
          totalBytes -= Number.isFinite(record.size) ? record.size : 0;
        }
        store.put({
          key,
          userId,
          attachmentId,
          blob,
          mimeType: blob.type || 'application/octet-stream',
          size: blob.size,
          cachedAt: Date.now(),
        } satisfies CachedMediaRecord);
      };
      request.onerror = () => reject(request.error ?? new Error('Media cache eviction scan failed.'));
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error ?? new Error('Media cache write failed.'));
      transaction.onabort = () => reject(transaction.error ?? new Error('Media cache write aborted.'));
    });
  } catch {
    // Private browsing, quota limits and storage eviction must never break chat media.
  }
}

/** Returns whether a valid account-scoped media blob is already cached. */
export async function hasCachedMediaBlob(userId: string, attachmentId: string): Promise<boolean> {
  return (await getCachedMediaBlob(userId, attachmentId)) !== null;
}
