/**
 * Shared in-memory object URLs for the same attachment.
 * Consumers acquire/release independently; a short grace period avoids churn
 * during React remounts while still releasing URLs after the last consumer.
 */
type Entry = { url: string; refs: number; revokeTimer: ReturnType<typeof setTimeout> | null };
const entries = new Map<string, Entry>();

/** Synchronously returns a currently live URL without changing its reference count. */
export function peekMediaObjectUrl(key: string): string | null {
  const entry = entries.get(key);
  if (!entry) return null;
  if (entry.revokeTimer) {
    clearTimeout(entry.revokeTimer);
    entry.revokeTimer = null;
  }
  return entry.url;
}

export function retainMediaObjectUrl(key: string): string | null {
  const existing = entries.get(key);
  if (!existing) return null;
  if (existing.revokeTimer) clearTimeout(existing.revokeTimer);
  existing.revokeTimer = null;
  existing.refs += 1;
  return existing.url;
}

export function acquireMediaObjectUrl(key: string, blob: Blob): string {
  const existing = entries.get(key);
  if (existing) {
    if (existing.revokeTimer) clearTimeout(existing.revokeTimer);
    existing.revokeTimer = null;
    existing.refs += 1;
    return existing.url;
  }
  const entry: Entry = { url: URL.createObjectURL(blob), refs: 1, revokeTimer: null };
  entries.set(key, entry);
  return entry.url;
}

export function releaseMediaObjectUrl(key: string): void {
  const entry = entries.get(key);
  if (!entry) return;
  entry.refs = Math.max(0, entry.refs - 1);
  if (entry.refs !== 0 || entry.revokeTimer) return;
  entry.revokeTimer = setTimeout(() => {
    const current = entries.get(key);
    if (current !== entry || current.refs !== 0) return;
    URL.revokeObjectURL(current.url);
    entries.delete(key);
  }, 1000);
}
