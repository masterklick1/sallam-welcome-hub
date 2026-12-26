import { create } from 'zustand'
import { t } from '@/lib/i18n'
import { decodeSallamStickerPayload, encodeSallamStickerPayload } from '@/lib/sallam-sticker'
import type { Chat, Message, Reaction, StickerPack } from '@/types'
import { contactDisplayName, draftyToMarkdown, getAvatarUrl, getTinode, createImageDrafty, uploadFile, getFileUrl } from '@/lib/tinode-client'
import type { TinodeContact, TinodeMessage } from '@/lib/tinode-client'
import { listBots, openBotChat, type BotRecord } from '@/lib/bot-api'
import { createSallamGroup, getSallamGroupDetails, updateSallamGroup, uploadSallamGroupAvatar, downloadSallamGroupAvatar, downloadSallamUserAvatar, addSallamGroupMember, removeSallamGroupMember, changeSallamGroupMemberRole, regenerateSallamGroupInvite, transferSallamGroupOwnership, deleteSallamGroup, createSallamDirectConversation, listSallamConversations, listSallamMessages, syncSallamMessages, markSallamConversationRead, setSallamReaction, hideSallamMessage, readSallamSession, searchSallamUsers, sendSallamMessage, editSallamMessage, deleteSallamMessage, uploadSallamFile, discardSallamUpload, pinSallamConversationMessage, unpinSallamConversationMessage, acceptSallamConversationE2EE, disableSallamConversationE2EE, declineSallamConversationE2EE } from '@/lib/sallam-api'
import type { SallamMessage, SallamE2EEAcceptance, TranslationLanguage } from '@/lib/sallam-api'
import { mapSallamConversationToChat, mapSallamMessageToMessage, mapSallamReactions } from '@/lib/sallam-chat-adapter'
import { markSallamConversationReadRealtime, sendSallamE2EEEnvelopesRealtime, sendSallamMessageRealtime } from '@/lib/sallam-realtime'
import { getSallamE2EEClient } from '@/lib/e2ee'
import { cacheSallamE2EEMessage, readSallamE2EEMessageCache } from '@/lib/e2ee/message-cache'
import { downloadSallamAttachment } from '@/lib/sallam-api'
import {
  cacheDecryptedMediaBlob, clearDecryptedMediaUrl, decryptMediaBlob, encryptMediaFile, getCachedDecryptedMediaBlob,
  getDecryptedMediaUrl, mediaBase64ToBytes, mediaBytesToBase64, parseSallamE2EEMediaPayload,
  setDecryptedMediaUrl,
} from '@/lib/e2ee/media-crypto'

// в”Ђв”Ђв”Ђ Mock Data (removed - using real Tinode data only) в”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђ
// Mock data has been removed. All data now comes from Tinode server.

const CURRENT_USER_ID = 'usr_me'

// Number of messages to load per page (imported from tinode-client)
const MESSAGES_PAGE = 24

const PHONE_DIGITS_REGEX = /\D/g
const userDisplayNameCache = new Map<string, string>()
const previewHydrationInFlight = new Set<string>()
const CHAT_PREVIEW_CACHE_KEY = 'lastochka.chatPreviewCache.v1'
const REACTION_CACHE_KEY = 'lastochka.reactionCache.v1'
let searchRequestSequence = 0
let chatOpenRequestSequence = 0
const sallamMessageLoadsInFlight = new Set<string>()
const decryptedE2EEPlaintextCache = new Map<string, string>()
const e2eeMediaHydrationInFlight = new Map<string, Promise<void>>()
const e2eeMediaMetadataRecoveryInFlight = new Map<string, Promise<void>>()
const e2eeMessageCacheKey = (conversationId: string, messageId: string) => `${conversationId}:${messageId}`
const CONTACTS_CACHE_KEY = 'sallam.contacts.v1'

const initialCachedChats = readContactsCache()

function getE2EEMessageStickerId(plaintext: string): string | null {
  return decodeSallamStickerPayload(plaintext)
}

function getE2EEMessageDisplayText(plaintext: string): string {
  if (decodeSallamStickerPayload(plaintext)) return ''
  const payload = parseSallamE2EEMediaPayload(plaintext)
  if (payload) return payload.text ?? ''
  // Never render a malformed media envelope's raw key material as chat text.
  if (plaintext.startsWith('{"v":1') && plaintext.includes('"mediaKey"')) return t('msg.encrypted')
  return plaintext
}

async function recoverSallamE2EEMediaAttachment(
  conversationId: string,
  messageId: string,
  payload: NonNullable<ReturnType<typeof parseSallamE2EEMediaPayload>>,
): Promise<void> {
  const recoveryKey = `${conversationId}:${messageId}`
  const pending = e2eeMediaMetadataRecoveryInFlight.get(recoveryKey)
  if (pending) return pending
  const task = (async () => {
    // The relay intentionally delivers the Signal envelope before the database
    // transaction finishes. The first decrypted bubble can therefore exist
    // before its attachment row is visible. Retry the authoritative message
    // lookup briefly instead of leaving a blank E2EE bubble forever.
    const retryDelays = [0, 250, 750, 1500]
    for (const delay of retryDelays) {
      if (delay) await new Promise((resolve) => window.setTimeout(resolve, delay))
      const current = useChatStore.getState().messages[conversationId]?.find((message) => message.id === messageId)
      const currentAttachment = current?.attachments?.find((attachment) => !attachment.localUrl)
      if (currentAttachment) {
        await hydrateSallamE2EEMedia(conversationId, messageId, currentAttachment.id, payload)
        return
      }
      try {
        const session = readSallamSession()
        if (!session?.userId) return
        const authoritative = await listSallamMessages(conversationId)
        const source = authoritative.find((message) => message.id === messageId)
        const mapped = source ? mapSallamMessageToMessage(source, session.userId) : null
        const attachment = mapped?.attachments?.find((item) => !item.localUrl)
        if (!mapped || !attachment) continue
        useChatStore.setState((state) => {
          const messages = state.messages[conversationId] || []
          const existing = messages.find((message) => message.id === messageId)
          const recovered: Message = {
            ...existing,
            ...mapped,
            isEncrypted: true,
            text: payload.text ?? '',
            kind: payload.kind,
            attachments: mapped.attachments,
          }
          return {
            messages: {
              ...state.messages,
              [conversationId]: [
                ...messages.filter((message) => message.id !== messageId),
                recovered,
              ].sort((a, b) => a.ts.getTime() - b.ts.getTime()),
            },
          }
        })
        await hydrateSallamE2EEMedia(conversationId, messageId, attachment.id, payload)
        return
      } catch (error) {
        console.warn('SALLAM encrypted attachment metadata recovery attempt failed:', error)
      }
    }
    console.error('SALLAM encrypted attachment metadata did not become available after Signal delivery:', {
      conversationId,
      messageId,
    })
  })()
  e2eeMediaMetadataRecoveryInFlight.set(recoveryKey, task)
  try { await task } finally { e2eeMediaMetadataRecoveryInFlight.delete(recoveryKey) }
}

async function hydrateSallamE2EEMedia(
  conversationId: string,
  messageId: string,
  attachmentId: string,
  payload: NonNullable<ReturnType<typeof parseSallamE2EEMediaPayload>>,
): Promise<void> {
  const existingUrl = getDecryptedMediaUrl(attachmentId)
  if (existingUrl) {
    useChatStore.setState((state) => ({
      messages: {
        ...state.messages,
        [conversationId]: (state.messages[conversationId] || []).map((message) => message.id !== messageId ? message : {
          ...message,
          text: payload.text ?? '',
          kind: payload.kind,
          attachments: message.attachments?.map((attachment) => attachment.id === attachmentId
            ? { ...attachment, fileName: payload.fileName, mimeType: payload.mimeType, sizeBytes: payload.sizeBytes, localUrl: existingUrl }
            : attachment),
        }),
      },
    }))
    return
  }
  const key = `${conversationId}:${messageId}:${attachmentId}`
  const pending = e2eeMediaHydrationInFlight.get(key)
  if (pending) return pending
  const task = (async () => {
    let decrypted = await getCachedDecryptedMediaBlob(attachmentId).catch(() => null)
    let shouldCache = false
    if (!decrypted) {
      const encrypted = await downloadSallamAttachment(attachmentId, { cache: false })
      const rawKey = mediaBase64ToBytes(payload.mediaKey)
      const iv = mediaBase64ToBytes(payload.iv)
      try {
        decrypted = await decryptMediaBlob(await encrypted.arrayBuffer(), rawKey, iv, payload.mimeType)
      } finally {
        rawKey.fill(0)
      }
      if (decrypted.size !== payload.sizeBytes) throw new Error('Decrypted media size does not match its authenticated metadata.')
      shouldCache = true
    }
    if (decrypted.size !== payload.sizeBytes) throw new Error('Cached media size does not match its authenticated metadata.')
    const url = URL.createObjectURL(decrypted)
    setDecryptedMediaUrl(attachmentId, url)
    let applied = false
    useChatStore.setState((state) => {
      const current = state.messages[conversationId] || []
      const next = current.map((message) => {
        if (message.id !== messageId || !message.attachments?.some((attachment) => attachment.id === attachmentId)) return message
        applied = true
        return {
          ...message,
          text: payload.text ?? '',
          kind: payload.kind,
          attachments: message.attachments.map((attachment) => attachment.id === attachmentId
            ? {
                ...attachment,
                fileName: payload.fileName,
                mimeType: payload.mimeType,
                sizeBytes: payload.sizeBytes,
                localUrl: url,
              }
            : attachment),
        }
      })
      return { messages: { ...state.messages, [conversationId]: next } }
    })
    if (applied && shouldCache) {
      // Render the decrypted Blob first; IndexedDB re-encryption is best-effort background work.
      void Promise.resolve().then(() => cacheDecryptedMediaBlob(attachmentId, decrypted!)).catch((error) => {
        console.warn('SALLAM encrypted media cache could not be updated:', error)
      })
    }
    if (!applied) clearDecryptedMediaUrl(attachmentId)
  })()
  e2eeMediaHydrationInFlight.set(key, task)
  try { await task } finally { e2eeMediaHydrationInFlight.delete(key) }
}


// Share one inbox request across auth bootstrap, app initialization and fallback polling.
let sallamInboxLoadInFlight: Promise<void> | null = null

// Avoid re-downloading group metadata and private avatars on every inbox refresh.
const SALLAM_GROUP_DETAILS_TTL_MS = 60_000
const sallamGroupDetailsCheckedAt = new Map<string, number>()
const sallamGroupDetailsInFlight = new Map<string, Promise<void>>()
const sallamGroupAvatarUrls = new Map<string, { avatarKey: string; url: string }>()

function readContactsCache(): Chat[] {
  try {
    const userId = readSallamSession()?.userId
    if (!userId) return []
    const parsed = JSON.parse(localStorage.getItem(CONTACTS_CACHE_KEY) || '{}') as Record<string, Chat[]>
    return Array.isArray(parsed[userId]) ? parsed[userId] : []
  } catch { return [] }
}

function writeContactsCache(chats: Chat[]) {
  try {
    const userId = readSallamSession()?.userId
    if (!userId) return
    const parsed = JSON.parse(localStorage.getItem(CONTACTS_CACHE_KEY) || '{}') as Record<string, Chat[]>
    parsed[userId] = chats.map((chat) => chat.encryptionMode === 'E2EE'
      ? { ...chat, lastMessage: t('msg.encrypted') }
      : chat)
    const users = Object.keys(parsed)
    while (users.length > 5) delete parsed[users.shift()!]
    localStorage.setItem(CONTACTS_CACHE_KEY, JSON.stringify(parsed))
  } catch { /* Best-effort UI cache; Tinode remains authoritative. */ }
}

const SALLAM_SYNC_CURSOR_KEY = 'sallam.syncCursors.v1'
const SALLAM_MESSAGES_CACHE_KEY = 'sallam.messages.v1'

type SallamReceiptSnapshot = {
  messageId: string
  senderId: string
  receipts: Array<{ userId: string; status: 'SENT' | 'DELIVERED' | 'READ' }>
}
const sallamPendingReceiptSnapshots = new Map<string, SallamReceiptSnapshot>()

function applySallamReceiptSnapshot(message: Message, snapshot: SallamReceiptSnapshot): Message {
  if (message.senderId !== CURRENT_USER_ID) return message
  const receipts = snapshot.receipts
  const status: NonNullable<Message['deliveryStatus']> = receipts.length > 0 && receipts.every((receipt) => receipt.status === 'READ')
    ? 'READ'
    : receipts.length > 0 && receipts.every((receipt) => receipt.status === 'DELIVERED' || receipt.status === 'READ')
      ? 'DELIVERED'
      : 'SENT'
  return { ...message, deliveryStatus: status, read: status === 'READ' }
}

function readSallamMessagesCache(): Record<string, Message[]> {
  try {
    const session = readSallamSession()
    if (!session?.userId) return {}
    const parsed = JSON.parse(localStorage.getItem(SALLAM_MESSAGES_CACHE_KEY) || '{}') as Record<string, Record<string, Message[]>>
    const userCache = parsed[session.userId] || {}
    return Object.fromEntries(Object.entries(userCache).flatMap(([conversationId, messages]) => {
      if (!Array.isArray(messages)) return []
      // JSON cache entries turn Date values into strings. Restore every date
      // field used by chat rendering, not only the message timestamp.
      const restored = messages.slice(-50).map((message) => {
        const ts = new Date(String(message.ts))
        const rawExpiresAt = message.expiresAt
        const expiresAt = rawExpiresAt == null ? null : new Date(String(rawExpiresAt))
        return {
          ...message,
          ts,
          expiresAt: expiresAt && !Number.isNaN(expiresAt.getTime()) ? expiresAt : null,
        }
      }).filter((message) => message.id && !Number.isNaN(message.ts.getTime()))
      return restored.length ? [[conversationId, restored]] : []
    }))
  } catch { return {} }
}

function writeSallamMessagesCache(userId: string, conversationId: string, messages: Message[]) {
  try {
    const parsed = JSON.parse(localStorage.getItem(SALLAM_MESSAGES_CACHE_KEY) || '{}') as Record<string, Record<string, Message[]>>
    const userCache = parsed[userId] || {}
    // Never place decrypted E2EE plaintext in localStorage. It is cached separately
    // in IndexedDB under a non-extractable device-local AES-GCM key.
    userCache[conversationId] = messages.slice(-50).map((message) =>
      message.isEncrypted
        ? {
            ...message,
            text: t('msg.encrypted'),
            // E2EE names, MIME details and blob: URLs are transient decrypted metadata.
            // Keep only the opaque attachment reference in localStorage.
            attachments: message.attachments?.map((attachment) => ({
              id: attachment.id,
              fileName: 'encrypted.bin',
              mimeType: 'application/octet-stream',
              sizeBytes: 0,
            })),
          }
        : message,
    )
    const conversations = Object.keys(userCache)
    while (conversations.length > 20) delete userCache[conversations.shift()!]
    parsed[userId] = userCache
    localStorage.setItem(SALLAM_MESSAGES_CACHE_KEY, JSON.stringify(parsed))
  } catch { /* Cache is best-effort; the server remains authoritative. */ }
}

function readSallamSyncCursor(userId: string, conversationId: string): string | null {
  try {
    const cursors = JSON.parse(localStorage.getItem(SALLAM_SYNC_CURSOR_KEY) || '{}') as Record<string, string>
    return cursors[`${userId}:${conversationId}`] || null
  } catch {
    return null
  }
}

function writeSallamSyncCursor(userId: string, conversationId: string, cursor: string | null) {
  try {
    const cursors = JSON.parse(localStorage.getItem(SALLAM_SYNC_CURSOR_KEY) || '{}') as Record<string, string>
    const key = `${userId}:${conversationId}`
    if (cursor) cursors[key] = cursor
    else delete cursors[key]
    localStorage.setItem(SALLAM_SYNC_CURSOR_KEY, JSON.stringify(cursors))
  } catch {
    // Cursor persistence is an optimization; server history remains authoritative.
  }
}

function cursorFromSallamMessage(message: { id: string; createdAt: string }): string {
  return `${message.createdAt}~${message.id}`
}


type ChatPreviewCacheEntry = {
  lastMessage?: string
  lastMessageTs?: string
}

function readChatPreviewCache(): Record<string, ChatPreviewCacheEntry> {
  try {
    const raw = localStorage.getItem(CHAT_PREVIEW_CACHE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as Record<string, ChatPreviewCacheEntry>
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

function writeChatPreviewCache(cache: Record<string, ChatPreviewCacheEntry>) {
  try {
    localStorage.setItem(CHAT_PREVIEW_CACHE_KEY, JSON.stringify(cache))
  } catch {
    // ignore localStorage write errors
  }
}

function setChatPreviewCache(topicId: string, lastMessage?: string, lastMessageTs?: Date) {
  if (!topicId) return
  const cache = readChatPreviewCache()
  cache[topicId] = {
    lastMessage: lastMessage || undefined,
    lastMessageTs: lastMessageTs ? lastMessageTs.toISOString() : undefined,
  }
  writeChatPreviewCache(cache)
}

function readReactionCache(): Record<string, Reaction[]> {
  try {
    const raw = localStorage.getItem(REACTION_CACHE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as Record<string, Reaction[]>
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

function writeReactionCache(cache: Record<string, Reaction[]>) {
  try {
    localStorage.setItem(REACTION_CACHE_KEY, JSON.stringify(cache))
  } catch {
    // ignore localStorage write errors
  }
}

function getCachedReactions(messageId: string): Reaction[] {
  if (!messageId) return []
  const cache = readReactionCache()
  const value = cache[messageId]
  return Array.isArray(value) ? value : []
}

function setCachedReactions(messageId: string, reactions: Reaction[]) {
  if (!messageId) return
  const cache = readReactionCache()
  if (!reactions.length) {
    delete cache[messageId]
  } else {
    cache[messageId] = reactions
  }
  writeReactionCache(cache)
}

function cacheUserDisplayName(userId?: string, name?: string) {
  if (!userId || !name) return
  const cleanName = name.trim()
  if (!cleanName || cleanName === userId) return
  userDisplayNameCache.set(userId, cleanName)
}

function resolveSenderName(senderId: string, myUserId: string): string {
  if (!senderId || senderId === myUserId || senderId === CURRENT_USER_ID) {
    return t('common.you')
  }
  return userDisplayNameCache.get(senderId) || senderId
}

function cacheTopicSubscribers(topic: unknown) {
  const t = topic as { subscribers?: (cb: (sub: unknown) => void) => void }
  if (typeof t.subscribers !== 'function') return

  t.subscribers((subRaw) => {
    const sub = subRaw as {
      user?: string
      public?: { fn?: string }
    }
    cacheUserDisplayName(sub.user, sub.public?.fn)
  })
}

function normalizePhoneForSearch(value?: string): string {
  if (!value) return ''
  return value.replace(PHONE_DIGITS_REGEX, '')
}

function normalizeText(value?: string): string {
  return (value || '').trim().toLowerCase()
}

function extractContactLogin(cont: TinodeContact): string | undefined {
  const pub = cont.public as Record<string, unknown> | undefined
  const pvt = cont.private as Record<string, unknown> | undefined
  const loginCandidate = pub?.uname || pvt?.login || cont.name
  return typeof loginCandidate === 'string' ? loginCandidate : undefined
}

function extractContactPhone(cont: TinodeContact): string | undefined {
  const pub = cont.public as Record<string, unknown> | undefined
  const pvt = cont.private as Record<string, unknown> | undefined
  const phoneCandidate = pub?.phone || pub?.tel || pvt?.phone || pvt?.tel
  return typeof phoneCandidate === 'string' ? phoneCandidate : undefined
}

function doesChatMatchQuery(chat: Chat, query: string): boolean {
  const q = normalizeText(query)
  if (!q) return true
  const phoneQuery = normalizePhoneForSearch(q)
  const phone = normalizePhoneForSearch(chat.phone)

  return [
    normalizeText(chat.name),
    normalizeText(chat.login),
    normalizeText(chat.description),
    normalizeText(chat.id),
  ].some((field) => field.includes(q)) || (!!phoneQuery && !!phone && phone.includes(phoneQuery))
}

function contactToChat(cont: TinodeContact): Chat {
  const name = contactDisplayName(cont)
  const pub = (cont.public || {}) as Record<string, unknown>
  const botType = typeof pub.type === 'string' ? pub.type.toLowerCase() : ''
  const pubTags = Array.isArray(pub.tags) ? pub.tags : []
  const hasBotTag = pubTags.some((tag) => typeof tag === 'string' && tag.toLowerCase() === 'bot')
  const isBot = botType === 'bot' || hasBotTag
  if (cont.topic?.startsWith('usr')) {
    cacheUserDisplayName(cont.topic, name)
  }

  return {
    id: cont.topic,
    name,
    login: extractContactLogin(cont),
    phone: extractContactPhone(cont),
    description: typeof (cont.public as Record<string, unknown> | undefined)?.note === 'string'
      ? ((cont.public as Record<string, unknown>).note as string)
      : undefined,
    avatar: getAvatarUrl(cont.public?.photo),
    lastMessageTs: cont.touched ?? undefined,
    unread: cont.unread ?? 0,
    online: cont.online ?? false,
    isGroup: cont.topic?.startsWith('grp') ?? false,
    isBot,
    pinned: false,
    muted: false,
  }
}

function botToSearchChat(bot: BotRecord, existingChatId?: string): Chat {
  const topicId = existingChatId || `bot:${bot.id}`
  const status = bot.provision_status || 'pending'
  const description = bot.about || (status === 'ready' ? t('bots.chatbot') : t('bots.notReady'))
  return {
    id: topicId,
    botId: bot.id,
    isBot: true,
    name: `${bot.display_name} рџ¤–`,
    login: bot.username,
    description,
    online: true,
    isGroup: false,
    unread: 0,
    pinned: false,
    muted: false,
  }
}

function mergeBotVisual(existing: Chat, botLike: Chat): Chat {
  return {
    ...existing,
    isBot: existing.isBot || botLike.isBot || Boolean(existing.botId) || Boolean(botLike.botId),
    botId: existing.botId || botLike.botId,
  }
}

function parseTinodeContent(content: unknown): { text: string; imageUrl?: string; stickerId?: string } {
  if (!content) return { text: '' }

  if (typeof content === 'string') {
    try {
      const parsed = JSON.parse(content) as Record<string, unknown>
      return parseTinodeContent(parsed)
    } catch {
      return { text: content }
    }
  }

  if (typeof content !== 'object') return { text: '' }

  const d = content as Record<string, unknown>
  const text = draftyToMarkdown(content)
  const ent = d.ent as Array<Record<string, unknown>> | undefined

  if (ent) {
    for (const entity of ent) {
      const dataObj = ((entity.data as Record<string, unknown>) || entity) as Record<string, unknown>
      const mime = String(dataObj.mime || '')
      const ref = dataObj.ref as string | undefined
      const val = dataObj.val as string | undefined
      if (mime.startsWith('image/')) {
        if (ref) return { text, imageUrl: getFileUrl(ref) || ref }
        if (val && val.startsWith('data:')) return { text, imageUrl: val }
        if (val) return { text, imageUrl: `data:${mime};base64,${val}` }
      }
    }
  }

  return { text }
}

function normalizeMessageTextForEchoMatch(text: string): string {
  return text
    .trim()
    .replace(/\r\n/g, '\n')
    .replace(/\[([^\]\n]+?)\]\(([^)\n]+?)\)/g, '$1')
    .replace(/\*\*([^*\n]+?)\*\*/g, '$1')
    .replace(/__([^_\n]+?)__/g, '$1')
    .replace(/(?<!\*)\*(?!\*)([^*\n]+?)(?<!\*)\*(?!\*)/g, '$1')
    .replace(/(?<!_)_(?!_)([^_\n]+?)(?<!_)_(?!_)/g, '$1')
    .replace(/~~([^~\n]+?)~~/g, '$1')
    .replace(/`([^`\n]+?)`/g, '$1')
}

function toChatPreviewText(text: string): string {
  return normalizeMessageTextForEchoMatch(text)
    .replace(/\n+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
}

function tinodeMsgToMessage(topicId: string, msg: TinodeMessage, myUserId: string): Message {
  const senderId = !msg.from || msg.from === myUserId ? CURRENT_USER_ID : msg.from
  const parsed = parseTinodeContent(msg.content)
  const head = msg.head as Record<string, unknown> | undefined
  // Older Tinode conversations may not preserve custom head.sticker metadata.
  // The versioned text payload is the fallback contract shared with SALLAM chats.
  const stickerId = (typeof head?.sticker === 'string' ? head.sticker : parsed.stickerId)
    || decodeSallamStickerPayload(parsed.text)
    || undefined
  const senderName = resolveSenderName(senderId, myUserId)
  return {
    id: msg.seq ? `${topicId}-${msg.seq}` : `msg_${Date.now()}`,
    chatId: topicId,
    senderId,
    senderName,
    text: stickerId ? '' : parsed.text,
    imageUrl: parsed.imageUrl,
    stickerId,
    ts: msg.ts instanceof Date ? msg.ts : new Date(msg.ts),
    read: true,
    seq: msg.seq,
    reactions: msg.seq ? getCachedReactions(`${topicId}-${msg.seq}`) : [],
  }
}

function messageToPreview(msg?: Message): string | undefined {
  if (!msg) return undefined
  if (msg.text) return toChatPreviewText(msg.text)
  const attachment = msg.attachments?.[0]
  if (attachment?.mimeType.startsWith('audio/')) return '🎤 ' + t('msg.kind.voice')
  if (attachment?.mimeType.startsWith('image/')) return '📷 ' + t('msg.kind.photo')
  if (attachment) return '📎 ' + attachment.fileName
  if (msg.imageUrl) return '📷 ' + t('msg.kind.photo')
  if (msg.stickerId) return '🙂 ' + t('msg.kind.sticker')
  return t('msg.kind.message')
}

function sortChatsByPinnedAndTime(chats: Chat[]): Chat[] {
  return [...chats].sort((a, b) => {
    const ap = a.pinned ? 1 : 0
    const bp = b.pinned ? 1 : 0
    if (ap !== bp) return bp - ap
    const at = a.lastMessageTs ? new Date(a.lastMessageTs).getTime() : 0
    const bt = b.lastMessageTs ? new Date(b.lastMessageTs).getTime() : 0
    return bt - at
  })
}

// в”Ђв”Ђв”Ђ Chat Store в”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђ

interface ChatState {
  chats: Chat[]
  messages: Record<string, Message[]>
  sallamConversationIds: string[]
  activeChatId: string | null
  searchQuery: string
  searchResults: Chat[]
  searchError: string | null
  isSearching: boolean
  darkMode: boolean
  emojiStyle: 'classic' | 'minimal'

  // Navigation
  view: 'chatList' | 'chat' | 'search' | 'settings' | 'profile' | 'bots' | 'botDirectory' | 'calls' | 'contacts'
  showMembersPanel: boolean

  // UI state
  showEmojiPicker: boolean
  showStickerPicker: boolean
  showImagePicker: boolean
  showCreateGroupModal: boolean
  showGroupSettingsModal: boolean
  selectedStickerPack: string | null
  fullscreenImage: string | null
  activeGroupSettingsId: string | null
  groupSettings: Record<string, GroupSettings>

  // Message actions
  replyToId: string | null
  editingMessageId: string | null

  // Actions
  setActiveChat: (id: string) => void
  deleteChat: (chatId?: string) => Promise<void>
  goBack: () => void
  openSearch: () => void
  closeSearch: () => void
  openSettings: () => void
  openProfile: () => void
  openBots: () => void
  openBotDirectory: () => void
  openCreateGroupModal: () => void
  closeCreateGroupModal: () => void
  createGroup: (name: string, memberIds: string[], groupType?: GroupType) => Promise<void>
  openGroupSettingsModal: (groupId: string) => Promise<void>
  closeGroupSettingsModal: () => void
  updateGroupSettings: (groupId: string, patch: Partial<GroupSettings>) => void
  addGroupMember: (groupId: string, userId: string, memberName?: string) => Promise<void>
  removeGroupMember: (groupId: string, userId: string) => Promise<void>
  changeGroupMemberRole: (groupId: string, userId: string, role: 'ADMIN' | 'MEMBER') => Promise<void>
  transferGroupOwnership: (groupId: string, userId: string) => Promise<void>
  deleteGroup: (groupId: string) => Promise<void>
  uploadGroupAvatar: (groupId: string, file: File) => Promise<void>
  regenerateGroupInviteLink: (groupId: string) => Promise<void>
  setSearchQuery: (query: string) => void
  searchUsers: (query: string) => Promise<void>
  openSallamUserChat: (userId: string) => Promise<void>
  openSallamBotChat: (botId: string) => Promise<void>
  updateGroupProfile: (groupId: string, profile: { name?: string; description?: string; groupType?: GroupType }) => Promise<void>
  toggleMute: (chatId: string) => void
  togglePin: (chatId: string) => void
  toggleDarkMode: () => void
  setEmojiStyle: (style: 'classic' | 'minimal') => void
  initFromTinode: () => Promise<void>
  initFromSallam: () => Promise<void>
  loadSallamMessages: (conversationId: string) => Promise<void>
  enableSallamConversationE2EE: (conversationId: string) => Promise<SallamE2EEAcceptance>
  disableSallamConversationE2EE: (conversationId: string) => Promise<void>
  declineSallamConversationE2EE: (conversationId: string) => Promise<void>
  applyDecryptedSallamE2EEMessage: (payload: { conversationId: string; messageId: string; senderUserId: string; createdAt: string; plaintext: string }) => void
  appendIncomingSallamMessage: (message: SallamMessage) => void
  applySallamReceiptUpdates: (conversationId: string, updates: Array<{ messageId: string; senderId: string; receipts: Array<{ userId: string; status: 'SENT' | 'DELIVERED' | 'READ' }> }>) => void
  cleanup: () => void

  // Messaging
  sendMessage: (text: string, imageFile?: File, stickerId?: string, draftyContent?: unknown, onUploadProgress?: (progress: number) => void, localAttachment?: { blobUrl: string; fileName: string; mimeType: string; sizeBytes: number }) => Promise<void>
  forwardMessage: (targetChatIds: string[], messageId: string) => Promise<void>
  pinSallamMessage: (messageId: string) => Promise<void>
  unpinSallamMessage: () => Promise<void>
  editMessage: (messageId: string, newText: string, draftyContent?: unknown) => Promise<void>
  deleteMessage: (messageId: string, hard?: boolean) => Promise<void>
  /** SALLAM chats: sets my reaction, or removes it when the same emoji is chosen again. */
  reactSallamMessage: (messageId: string, emoji: Reaction['emoji']) => Promise<void>
  /** SALLAM chats: "delete for me". */
  hideSallamMessageForMe: (messageId: string) => Promise<void>
  replyToMessage: (messageId: string, text: string, draftyContent?: unknown) => Promise<void>
  startReply: (messageId: string | null) => void
  startEdit: (messageId: string | null) => void
  addReaction: (messageId: string, emoji: Reaction['emoji']) => void
  removeReaction: (messageId: string, emoji: Reaction['emoji']) => void

  // UI toggles
  setShowEmojiPicker: (show: boolean) => void
  setShowStickerPicker: (show: boolean) => void
  setShowImagePicker: (show: boolean) => void
  setSelectedStickerPack: (packId: string | null) => void
  setFullscreenImage: (url: string | null) => void
  _refreshContacts: () => void
  _hydrateChatPreview: (topicId: string) => Promise<void>
  _addMessage: (topicId: string, msg: TinodeMessage) => void

  // Stickers & data
  stickerPacks: StickerPack[]
}

type GroupType = 'public' | 'private'

interface GroupMemberLite {
  id: string
  name: string
  role?: 'OWNER' | 'ADMIN' | 'MEMBER'
}

interface GroupSettings {
  icon: string
  groupType: GroupType
  inviteLink: string
  avatarUrl?: string
  members: GroupMemberLite[]
}

const initialGroupSettings: Record<string, GroupSettings> = {
  grp_team: {
    icon: 'рџ‘Ґ',
    groupType: 'private',
    inviteLink: 'https://sallam-go.lovable.app/invite/grp_team',
    members: [
      { id: 'usr_me', name: t('common.you') },
      { id: 'usr_max', name: 'РњР°РєСЃ' },
      { id: 'usr_anna', name: 'РђРЅРЅР°' },
      { id: 'usr_alice', name: 'РђР»РёСЃР° РРІР°РЅРѕРІР°' },
    ],
  },
  grp_family: {
    icon: 'вќ¤пёЏ',
    groupType: 'private',
    inviteLink: 'https://sallam-go.lovable.app/invite/grp_family',
    members: [
      { id: 'usr_me', name: t('common.you') },
      { id: 'usr_mom', name: 'РњР°РјР°' },
      { id: 'usr_bob', name: 'Р‘РѕСЂРёСЃ РџРµС‚СЂРѕРІ' },
    ],
  },
}

export const useChatStore = create<ChatState>((set, get) => ({
  chats: initialCachedChats,
  messages: readSallamMessagesCache(),
  sallamConversationIds: initialCachedChats.map((chat) => chat.id),
  activeChatId: null,
  searchQuery: '',
  searchResults: [],
  searchError: null,
  isSearching: false,
  darkMode: false,
  emojiStyle: 'classic',

  view: 'chatList',
  showMembersPanel: false,

  showEmojiPicker: false,
  showStickerPicker: false,
  showImagePicker: false,
  showCreateGroupModal: false,
  showGroupSettingsModal: false,
  selectedStickerPack: null,
  fullscreenImage: null,
  activeGroupSettingsId: null,
  groupSettings: initialGroupSettings,

  // Message actions state
  replyToId: null,
  editingMessageId: null,

  // Stickers & data
  stickerPacks: [
    {
      id: 'funny', name: 'Юмор', coverUrl: '/stickers/laugh-tears.svg',
      stickers: ['😂','🤣','😹','😆','😜','🤪','😎','🤓','🥸','🤭','🫢','😏','🙃','😵‍💫','🤯','🥴','😝','😛','🤡','👻'].map((emoji, i) => ({ id: `funny-${i + 1}`, pack: 'funny', url: i === 0 ? '/stickers/laugh-tears.svg' : emoji, emoji })),
    },
    {
      id: 'love', name: 'Любовь', coverUrl: '/stickers/blow-kiss.svg',
      stickers: ['❤️','🧡','💛','💚','💙','💜','🖤','🤍','💖','💗','💓','💞','💕','💘','💝','😘','😍','🥰','🫶','💋'].map((emoji, i) => ({ id: `love-${i + 1}`, pack: 'love', url: i === 0 ? '/stickers/blow-kiss.svg' : i === 1 ? '/stickers/heart-bear.svg' : emoji, emoji })),
    },
    {
      id: 'animals', name: 'Животные', coverUrl: '/stickers/waving-fox.svg',
      stickers: ['🐱','🐶','🐼','🐻','🐨','🦊','🐸','🐵','🐰','🦁','🐯','🐷','🐮','🐔','🐧','🦄','🐢','🐬','🦋','🐾'].map((emoji, i) => ({ id: `animals-${i + 1}`, pack: 'animals', url: ['/stickers/waving-fox.svg','/stickers/thumbs-up-cat.svg','/stickers/happy-frog.svg','/stickers/happy-corgi.svg'][i] || emoji, emoji })),
    },
    {
      id: 'greetings', name: 'Приветствия', coverUrl: '/stickers/waving-ghost.svg',
      stickers: ['👋','🤚','🖐️','✋','🫡','🙋','🙌','👏','🤝','🙏','🤗','💐','🌹','☀️','🌞','🌈','✨','💫','🎈','🥳'].map((emoji, i) => ({ id: `greetings-${i + 1}`, pack: 'greetings', url: i === 0 ? '/stickers/waving-ghost.svg' : emoji, emoji })),
    },
    {
      id: 'reactions', name: 'Реакции', coverUrl: '/stickers/cool-sun.svg',
      stickers: ['👍','👎','👌','🤌','✌️','🤞','🤟','🤘','💪','🫶','🫰','☝️','👇','👉','👈','👏','🙌','💯','🔥','⭐'].map((emoji, i) => ({ id: `reactions-${i + 1}`, pack: 'reactions', url: i === 0 ? '/stickers/cool-sun.svg' : emoji, emoji })),
    },
    {
      id: 'celebration', name: 'Праздники', coverUrl: '/stickers/party-penguin.svg',
      stickers: ['🎉','🎊','🎂','🎁','🎈','🥂','🍾','🎆','🎇','🧨','🏆','🥇','🎖️','💐','🌷','🌸','🪅','🪩','🎄','🎅'].map((emoji, i) => ({ id: `celebration-${i + 1}`, pack: 'celebration', url: i === 0 ? '/stickers/party-penguin.svg' : i === 1 ? '/stickers/gold-trophy.svg' : emoji, emoji })),
    },
    {
      id: 'mood', name: 'Настроение', coverUrl: '/stickers/sleepy-moon.svg',
      stickers: ['🥹','😊','😇','🥲','😌','🤩','😴','🥱','😔','😭','😤','😡','🤬','😱','😳','🫣','🤔','🧐','🤫','🤐'].map((emoji, i) => ({ id: `mood-${i + 1}`, pack: 'mood', url: i === 0 ? '/stickers/sleepy-moon.svg' : emoji, emoji })),
    },
    {
      id: 'motivation', name: 'Мотивация', coverUrl: '/stickers/cute-rocket.svg',
      stickers: ['🚀','💪','🔥','⚡','🏆','🎯','💎','🌟','⭐','💥','📈','🧠','👑','🦾','🏅','🥇','💡','🛠️','🌱','🙌'].map((emoji, i) => ({ id: `motivation-${i + 1}`, pack: 'motivation', url: i === 0 ? '/stickers/cute-rocket.svg' : emoji, emoji })),
    },
    {
      id: 'food', name: 'Еда и отдых', coverUrl: '/stickers/coffee-heart.svg',
      stickers: ['🍕','🍔','🍟','🌮','🍣','🍩','🍰','🍓','🍉','🍒','☕','🧋','🍵','🥐','🍦','🍫','🥑','🍜','🍿','🧁'].map((emoji, i) => ({ id: `food-${i + 1}`, pack: 'food', url: i === 0 ? '/stickers/coffee-heart.svg' : emoji, emoji })),
    },
    {
      id: 'travel', name: 'Путешествия', coverUrl: '/stickers/happy-earth.svg',
      stickers: ['✈️','🚗','🚀','🚲','🚂','🚢','🏝️','🏖️','⛰️','🌍','🌎','🌙','🌴','🏕️','🗺️','🧳','📸','🌅','🌄','🏙️'].map((emoji, i) => ({ id: `travel-${i + 1}`, pack: 'travel', url: i === 0 ? '/stickers/happy-earth.svg' : i === 1 ? '/stickers/rainbow-cloud.svg' : emoji, emoji })),
    },

  ],

  setActiveChat: (id) => {
    const requestId = ++chatOpenRequestSequence
    if (!id) return

    const cachedChatExists = get().sallamConversationIds.includes(id) || (get().chats ?? []).some((chat) => chat.id === id)
    if (cachedChatExists) {
      // Open from the persisted inbox immediately; network refresh is non-blocking.
      set({ activeChatId: id, view: 'chat', showEmojiPicker: false, showStickerPicker: false })
      void get().loadSallamMessages(id).catch((error) => {
        console.warn('SALLAM background message refresh failed:', error)
      })
      return
    }

    const open = async () => {
      // Unknown IDs (for example, a direct link) still require authoritative inbox validation.
      await get().initFromSallam()
      if (requestId !== chatOpenRequestSequence) return
      if (!get().sallamConversationIds.includes(id)) {
        window.alert(t('err.chatLoad'))
        return
      }
      set({ activeChatId: id, view: 'chat', showEmojiPicker: false, showStickerPicker: false })
      await get().loadSallamMessages(id)
    }
    void open().catch(() => {
      if (requestId === chatOpenRequestSequence) window.alert(t('err.chatLoad'))
    })
  },

  deleteChat: async (chatId) => {
    const targetChatId = chatId || get().activeChatId
    if (!targetChatId) return

    const target = get().chats.find((chat) => chat.id === targetChatId)
    if (!target?.botId) {
      const tn = getTinode()
      const topic = tn.getTopic(targetChatId)
      if (topic?.isSubscribed()) {
        try {
          await topic.leave(true)
        } catch {
          // ignore leave errors; local deletion still applies
        }
      }
    }

    set((state) => {
      const nextChats = state.chats.filter((chat) => chat.id !== targetChatId)
      const nextMessages = { ...state.messages }
      delete nextMessages[targetChatId]
      const nextSearch = state.searchResults.filter((chat) => chat.id !== targetChatId)
      const wasActive = state.activeChatId === targetChatId
      return {
        chats: nextChats,
        messages: nextMessages,
        searchResults: nextSearch,
        activeChatId: wasActive ? null : state.activeChatId,
        view: wasActive ? 'chatList' : state.view,
      }
    })
  },

  goBack: () => set((state) => {
    const backToSettings = state.view === 'profile' || state.view === 'bots'
    return {
      view: backToSettings ? 'settings' : 'chatList',
      activeChatId: backToSettings ? state.activeChatId : null,
      showEmojiPicker: false,
      showStickerPicker: false,
    }
  }),

  openSearch: () => set({ view: 'search', searchQuery: '', searchResults: [], isSearching: false }),
  closeSearch: () => set({ view: 'chatList' }),

  openSettings: () => set({ view: 'settings' }),

  openProfile: () => set({ view: 'profile' }),

  openBots: () => set({ view: 'bots' }),

  openBotDirectory: () => set({ view: 'botDirectory' }),

  openCreateGroupModal: () => set({ showCreateGroupModal: true }),

  closeCreateGroupModal: () => set({ showCreateGroupModal: false }),

  createGroup: async (name, memberIds, groupType = "private") => {
    const title = name.trim();
    const uniqueMembers = [...new Set(memberIds.filter(Boolean))];
    if (title.length < 1 || title.length > 100 || uniqueMembers.length < 1) throw new Error("Укажите название группы и хотя бы одного участника.");
    const created = await createSallamGroup({ title, memberIds: uniqueMembers, visibility: groupType === "public" ? "PUBLIC" : "PRIVATE" });
    await get().initFromSallam();
    set({ activeChatId: created.conversationId, view: 'chat', showCreateGroupModal: false, showEmojiPicker: false, showStickerPicker: false });
    await get().loadSallamMessages(created.conversationId);
    void getSallamGroupDetails(created.conversationId).then((details) => {
      set((state) => ({
        groupSettings: {
          ...state.groupSettings,
          [created.conversationId]: {
            ...(state.groupSettings[created.conversationId] || { icon: '👥', groupType: groupType as GroupType }),
            inviteLink: details.inviteLink || '',
            members: details.members.map((member) => ({ id: member.id, name: member.displayName, role: member.role })),
          },
        },
      }));
    }).catch((error) => console.warn('Could not load new group details:', error));
  },

  openGroupSettingsModal: async (groupId) => {
    const chat = get().chats.find((item) => item.id === groupId);
    if (!chat?.isGroup || !get().sallamConversationIds.includes(groupId)) return;
    set({ showGroupSettingsModal: true, activeGroupSettingsId: groupId });
    try {
      const details = await getSallamGroupDetails(groupId);
      let avatarUrl: string | undefined;
      if (details.avatarKey) {
        try { avatarUrl = URL.createObjectURL(await downloadSallamGroupAvatar(groupId)); } catch { /* Keep the current avatar if media is unavailable. */ }
      }
      set((state) => ({
        groupSettings: {
          ...state.groupSettings,
          [groupId]: {
            ...(state.groupSettings[groupId] || { icon: '👥', groupType: 'private' as const }),
            inviteLink: details.inviteLink || '',
            groupType: details.visibility === 'PUBLIC' ? 'public' : 'private',
            ...(avatarUrl ? { avatarUrl } : {}),
            members: details.members.map((member) => ({ id: member.id, name: member.displayName, role: member.role })),
          },
        },
        chats: state.chats.map((item) => item.id === groupId ? { ...item, name: details.title, description: details.description || undefined, ...(avatarUrl ? { avatar: avatarUrl } : {}) } : item),
      }));
    } catch (error) {
      console.error('Failed to load group details:', error);
    }
  },

  closeGroupSettingsModal: () => set({ showGroupSettingsModal: false, activeGroupSettingsId: null }),

  updateGroupSettings: (groupId, patch) => set((state) => ({
    groupSettings: {
      ...state.groupSettings,
      [groupId]: { ...state.groupSettings[groupId], ...patch },
    },
  })),

  addGroupMember: async (groupId, userId, memberName) => {
    await addSallamGroupMember(groupId, userId);
    // Update the visible group immediately after the authoritative write. Refresh
    // the complete roster in the background instead of blocking the UI on a second request.
    set((state) => {
      const current = state.groupSettings[groupId] || { icon: '👥', groupType: 'private' as const, inviteLink: '', members: [] };
      const alreadyAdded = current.members.some((member) => member.id === userId);
      const members = alreadyAdded ? current.members : [...current.members, { id: userId, name: memberName || 'Участник', role: 'MEMBER' as const }];
      return {
        groupSettings: { ...state.groupSettings, [groupId]: { ...current, members } },
        chats: state.chats.map((chat) => chat.id === groupId ? { ...chat, membersCount: members.length } : chat),
      };
    });
    void getSallamGroupDetails(groupId).then((details) => {
      set((state) => ({
        groupSettings: { ...state.groupSettings, [groupId]: {
          ...(state.groupSettings[groupId] || { icon: '👥', groupType: 'private' as const }),
          inviteLink: details.inviteLink || '',
          members: details.members.map((member) => ({ id: member.id, name: member.displayName, role: member.role })),
        } },
        chats: state.chats.map((chat) => chat.id === groupId ? { ...chat, membersCount: details.members.length } : chat),
      }));
    }).catch((error) => console.warn('Group member roster refresh failed:', error));
  },

  removeGroupMember: async (groupId, userId) => {
    await removeSallamGroupMember(groupId, userId);
    if (userId === readSallamSession()?.userId) {
      set((state) => ({
        chats: state.chats.filter((chat) => chat.id !== groupId),
        sallamConversationIds: state.sallamConversationIds.filter((id) => id !== groupId),
        activeChatId: state.activeChatId === groupId ? null : state.activeChatId,
        view: state.activeChatId === groupId ? 'chatList' : state.view,
        showGroupSettingsModal: false,
        activeGroupSettingsId: null,
      }));
      return;
    }
    const details = await getSallamGroupDetails(groupId);
    set((state) => ({
      groupSettings: { ...state.groupSettings, [groupId]: {
        ...(state.groupSettings[groupId] || { icon: '👥', groupType: 'private' as const }),
        inviteLink: details.inviteLink || '',
        members: details.members.map((member) => ({ id: member.id, name: member.displayName, role: member.role })),
      } },
      chats: state.chats.map((chat) => chat.id === groupId ? { ...chat, membersCount: details.members.length } : chat),
    }));
  },

  uploadGroupAvatar: async (groupId, file) => {
    await uploadSallamGroupAvatar(groupId, file);
    const blob = await downloadSallamGroupAvatar(groupId);
    const avatarUrl = URL.createObjectURL(blob);
    set((state) => ({
      chats: state.chats.map((chat) => chat.id === groupId ? { ...chat, avatar: avatarUrl } : chat),
      groupSettings: { ...state.groupSettings, [groupId]: {
        ...(state.groupSettings[groupId] || { icon: '👥', groupType: 'private' as const }),
        avatarUrl,
      } },
    }));
  },

  changeGroupMemberRole: async (groupId, userId, role) => {
    await changeSallamGroupMemberRole(groupId, userId, role);
    const details = await getSallamGroupDetails(groupId);
    set((state) => ({
      groupSettings: { ...state.groupSettings, [groupId]: {
        ...(state.groupSettings[groupId] || { icon: '👥', groupType: 'private' as const }),
        inviteLink: details.inviteLink || '',
        members: details.members.map((member) => ({ id: member.id, name: member.displayName, role: member.role })),
      } },
    }));
  },

  transferGroupOwnership: async (groupId, userId) => {
    await transferSallamGroupOwnership(groupId, userId);
    const details = await getSallamGroupDetails(groupId);
    set((state) => ({
      groupSettings: { ...state.groupSettings, [groupId]: {
        ...(state.groupSettings[groupId] || { icon: '👥', groupType: 'private' as const }),
        inviteLink: details.inviteLink || '',
        members: details.members.map((member) => ({ id: member.id, name: member.displayName, role: member.role })),
      } },
    }));
  },

  deleteGroup: async (groupId) => {
    await deleteSallamGroup(groupId);
    set((state) => ({
      chats: state.chats.filter((chat) => chat.id !== groupId),
      sallamConversationIds: state.sallamConversationIds.filter((id) => id !== groupId),
      messages: Object.fromEntries(Object.entries(state.messages).filter(([id]) => id !== groupId)),
      activeChatId: state.activeChatId === groupId ? null : state.activeChatId,
      showGroupSettingsModal: false,
      activeGroupSettingsId: null,
    }));
  },

  regenerateGroupInviteLink: async (groupId) => {
    const invite = await regenerateSallamGroupInvite(groupId);
    set((state) => ({
      groupSettings: {
        ...state.groupSettings,
        [groupId]: { ...state.groupSettings[groupId], inviteLink: invite.inviteLink },
      },
    }));
  },

  setSearchQuery: (query) => {
    searchRequestSequence += 1
    set({
    searchQuery: query,
    searchError: null,
    ...(query.trim() ? {} : { searchResults: [], isSearching: false }),
    })
  },

  searchUsers: async (query) => {
    const requestId = ++searchRequestSequence
    const normalizedQuery = query.trim()
    if (normalizedQuery.length < 2) {
      set({ searchResults: [], searchError: null, isSearching: false })
      return
    }

    set({ isSearching: true, searchError: null })
    const q = normalizedQuery.toLowerCase()
    const localMatches = get().chats.filter((chat) => doesChatMatchQuery(chat, q))
    const sallamMatches: Chat[] = []
    let searchError: string | null = null

    // Search SALLAM by display name, username, or Sallam-Go number.
    if (readSallamSession()?.accessToken) {
      try {
        const users = await searchSallamUsers(normalizedQuery)
        for (const user of users) {
          sallamMatches.push({
            id: `sallam-user:${user.id}`,
            name: user.displayName || user.username,
            login: user.username,
            sallamGoNumber: user.sallamGoNumber,
            description: user.bio || undefined,
            isGroup: false,
          })
        }
      } catch (err) {
        searchError = err instanceof Error ? err.message : t('err.search')
        console.warn('SALLAM user search failed:', err)
      }
    }

    const botMatches: Chat[] = []
    const session = readSallamSession()

    if (session?.userId) {
      try {
        const bots = await listBots(session.userId)
        for (const bot of bots) {
          const existingChat = get().chats.find((chat) => chat.botId === bot.id || chat.id === `bot:${bot.id}`)
          const chat = botToSearchChat(bot, existingChat?.id)
          if (doesChatMatchQuery(chat, normalizedQuery)) botMatches.push(chat)
        }
      } catch (err) {
        console.warn('SALLAM bot search failed:', err)
      }
    }

    const merged = [...localMatches]
    const seen = new Set(localMatches.map((chat) => chat.id))
    for (const chat of sallamMatches) {
      if (!seen.has(chat.id)) {
        merged.push(chat)
        seen.add(chat.id)
      }
    }
    for (const chat of botMatches) {
      if (!seen.has(chat.id)) {
        merged.push(chat)
        seen.add(chat.id)
      } else {
        const idx = merged.findIndex((item) => item.id === chat.id)
        if (idx >= 0) merged[idx] = mergeBotVisual(merged[idx], chat)
      }
    }

    if (requestId === searchRequestSequence) {
      set({ searchResults: merged, searchError, isSearching: false })
    }
  },

  openSallamBotChat: async (botId) => {
    const session = readSallamSession()
    if (!session?.accessToken || !session.userId) throw new Error(t('err.signInToChat'))
    const existing = get().chats.find((chat) => chat.botId === botId && get().sallamConversationIds.includes(chat.id))
    if (existing) {
      set({ activeChatId: existing.id, view: 'chat', searchQuery: '', searchResults: [] })
      if (!get().messages[existing.id]?.length) void get().loadSallamMessages(existing.id)
      return
    }
    const opened = await openBotChat(session.userId, botId)
    const conversations = await listSallamConversations()
    const conversation = conversations.find((item) => item.id === opened.conversationId)
    if (!conversation) throw new Error(t('err.chatLoad'))
    const botVisual = get().searchResults.find((chat) => chat.botId === botId)
      || get().chats.find((chat) => chat.botId === botId)
    const mapped = mapSallamConversationToChat(conversation, session.userId)
    const chat = botVisual ? mergeBotVisual(mapped, botVisual) : { ...mapped, botId, isBot: true }
    set((state) => ({
      chats: sortChatsByPinnedAndTime([chat, ...state.chats.filter((item) => item.id !== chat.id && item.botId !== botId)]),
      sallamConversationIds: state.sallamConversationIds.includes(chat.id) ? state.sallamConversationIds : [...state.sallamConversationIds, chat.id],
      activeChatId: chat.id,
      view: 'chat',
      searchQuery: '',
      searchResults: [],
    }))
    await get().loadSallamMessages(chat.id)
  },

  openSallamUserChat: async (userId) => {
    const session = readSallamSession()
    if (!session?.accessToken) throw new Error(t('err.signInToChat'))

    // Reuse a chat already loaded in this session instead of creating and
    // refetching the full conversation list on every tap.
    const knownChat = get().chats.find((chat) =>
      get().sallamConversationIds.includes(chat.id) &&
      (chat as Chat & { sallamPeerId?: string }).sallamPeerId === userId
    )
    if (knownChat) {
      set({ activeChatId: knownChat.id, view: 'chat', searchQuery: '', searchResults: [] })
      if (!(get().messages[knownChat.id]?.length)) void get().loadSallamMessages(knownChat.id)
      return
    }

    const result = await createSallamDirectConversation(userId)
    const conversations = await listSallamConversations()
    const conversation = conversations.find((item) => item.id === result.id)
    if (!conversation) throw new Error(t('err.chatLoad'))
    const chat = {
      ...mapSallamConversationToChat(conversation, session.userId),
      sallamPeerId: userId,
    } as Chat
    set((state) => ({
      chats: sortChatsByPinnedAndTime([chat, ...state.chats.filter((item) => item.id !== chat.id)]),
      sallamConversationIds: state.sallamConversationIds.includes(chat.id)
        ? state.sallamConversationIds
        : [...state.sallamConversationIds, chat.id],
      activeChatId: chat.id,
      view: 'chat',
      searchQuery: '',
      searchResults: [],
    }))
    await get().loadSallamMessages(chat.id)
  },

  updateGroupProfile: async (groupId, profile) => {
    const title = profile.name?.trim();
    const description = profile.description?.trim();
    const updated = await updateSallamGroup(groupId, {
      ...(title ? { title } : {}),
      ...(profile.description !== undefined ? { description: description || null } : {}),
      ...(profile.groupType !== undefined ? { visibility: profile.groupType === "public" ? "PUBLIC" : "PRIVATE" } : {}),
    });
    set((state) => ({
      chats: state.chats.map((chat) => chat.id === groupId ? {
        ...chat,
        name: updated.title,
        description: updated.description || undefined,
      } : chat),
      groupSettings: { ...state.groupSettings, [groupId]: { ...(state.groupSettings[groupId] || { icon: "👥", groupType: "private" as const, inviteLink: "", members: [] }), groupType: updated.visibility === "PUBLIC" ? "public" : "private" } },
    }));
  },

  toggleMute: (chatId) => {
    set((state) => ({
      chats: state.chats.map((chat) =>
        chat.id === chatId ? { ...chat, muted: !chat.muted } : chat,
      ),
    }))
  },

  togglePin: (chatId) => {
    set((state) => {
      const toggled = state.chats.map((chat) =>
        chat.id === chatId ? { ...chat, pinned: !chat.pinned } : chat,
      )
      toggled.sort((a, b) => {
        const ap = a.pinned ? 1 : 0
        const bp = b.pinned ? 1 : 0
        if (ap !== bp) return bp - ap
        const at = a.lastMessageTs ? new Date(a.lastMessageTs).getTime() : 0
        const bt = b.lastMessageTs ? new Date(b.lastMessageTs).getTime() : 0
        return bt - at
      })
      return { chats: toggled }
    })
  },

  toggleDarkMode: () => set((state) => ({ darkMode: !state.darkMode })),

  setEmojiStyle: (style) => set({ emojiStyle: style }),

  initFromSallam: () => {
    if (sallamInboxLoadInFlight) return sallamInboxLoadInFlight

    const load = (async () => {
      const session = readSallamSession()
      if (!session?.userId || !session.accessToken) {
        throw new Error(t('err.session'))
      }
  
      const conversations = await listSallamConversations()
      // Do not repopulate chats if the user signed out or switched to a different account while loading.
      const currentSession = readSallamSession()
      if (!currentSession?.userId || currentSession.userId !== session.userId) return
  
      // A direct conversation is unique per pair of users. If legacy data already
      // contains duplicates, show only the most recently active one without deleting history.
      const seenConversationIds = new Set<string>()
      const seenDirectPeers = new Set<string>()
      const uniqueConversations = conversations.filter((conversation) => {
        // The API is authoritative. Ignore repeated rows even if a retry or
        // realtime refresh returns the same conversation more than once.
        if (seenConversationIds.has(conversation.id)) return false
        seenConversationIds.add(conversation.id)
        if (conversation.type !== 'DIRECT') return true
        const peerId = conversation.members.find((member) => member.id !== session.userId)?.id
        if (!peerId) return true
        if (seenDirectPeers.has(peerId)) return false
        seenDirectPeers.add(peerId)
        return true
      })
      const mappedChats = uniqueConversations.map((conversation) => {
        const peerId = conversation.type === 'DIRECT'
          ? conversation.members.find((member) => member.id !== session.userId)?.id
          : undefined
        return {
          ...mapSallamConversationToChat(conversation, session.userId),
          ...(peerId ? { sallamPeerId: peerId } : {}),
        } as Chat
      })
      const conversationIds = uniqueConversations.map((conversation) => conversation.id)
  
      set((state) => {
        const serverConversationIds = new Set(conversationIds)
        const activeSallamChat = state.activeChatId
          ? state.chats.find((chat) => chat.id === state.activeChatId && state.sallamConversationIds.includes(chat.id))
          : undefined
        // Keep the currently open conversation mounted if a bounded/filtered inbox
        // response omits it (for example, duplicate legacy direct conversations).
        const preserveActiveChat = !!activeSallamChat && !serverConversationIds.has(activeSallamChat.id)
        const serverDirectPeerIds = new Set(
          mappedChats.filter((chat) => !chat.isGroup).map((chat) => chat.peerId).filter(Boolean),
        )
        // The authenticated inbox replaces cached and legacy-only rows.
        const mergedChats = [
          ...mappedChats,
          ...(preserveActiveChat && activeSallamChat && !serverConversationIds.has(activeSallamChat.id) && !(activeSallamChat.peerId ? serverDirectPeerIds.has(activeSallamChat.peerId || '') : false) ? [activeSallamChat] : []),
        ]
        return {
          sallamConversationIds: preserveActiveChat && activeSallamChat
            ? [...conversationIds, activeSallamChat.id]
            : conversationIds,
          chats: sortChatsByPinnedAndTime(mergedChats),
        }
      })
  
      // Persist the authenticated inbox after the first successful server response.
      // On the next reload readContactsCache() can render it immediately while the
      // server refresh runs in the background. Keep the cache scoped to this user.
      writeContactsCache(get().chats)
  
      // Direct-chat profile photos are private R2 objects. Fetch each peer once per inbox refresh.
      const peerAvatarUsers = new Set<string>();
      for (const conversation of uniqueConversations) {
        if (conversation.type !== 'DIRECT') continue;
        const peer = conversation.members.find((member) => member.id !== session.userId);
        if (peer?.id && peer.avatarKey) peerAvatarUsers.add(peer.id);
      }
      await Promise.allSettled([...peerAvatarUsers].map(async (peerId) => {
        const blob = await downloadSallamUserAvatar(peerId);
        const avatarUrl = URL.createObjectURL(blob);
        const latestSession = readSallamSession();
        if (!latestSession?.userId || latestSession.userId !== session.userId) { URL.revokeObjectURL(avatarUrl); return; }
        set((state) => ({ chats: state.chats.map((chat) => chat.peerId === peerId ? { ...chat, avatar: avatarUrl } : chat) }));
      }))

      // Group avatars are stored in private R2 and represented in the UI by
      // temporary blob URLs. Rehydrate them from the authenticated avatar endpoint
      // after every app start so refreshes and other members see the same photo.
      const groupIds = uniqueConversations
        .filter((conversation) => conversation.type === 'GROUP')
        .map((conversation) => conversation.id)
      await Promise.allSettled(groupIds.map(async (groupId) => {
        const now = Date.now()
        if (now - (sallamGroupDetailsCheckedAt.get(groupId) || 0) < SALLAM_GROUP_DETAILS_TTL_MS) return
        const existingLoad = sallamGroupDetailsInFlight.get(groupId)
        if (existingLoad) return existingLoad

        const hydrate = (async () => {
          const details = await getSallamGroupDetails(groupId)
          let avatarUrl = ''
          if (details.avatarKey) {
            const cachedAvatar = sallamGroupAvatarUrls.get(groupId)
            if (cachedAvatar?.avatarKey === details.avatarKey) {
              avatarUrl = cachedAvatar.url
            } else {
              const blob = await downloadSallamGroupAvatar(groupId)
              avatarUrl = URL.createObjectURL(blob)
              if (cachedAvatar) URL.revokeObjectURL(cachedAvatar.url)
              sallamGroupAvatarUrls.set(groupId, { avatarKey: details.avatarKey, url: avatarUrl })
            }
          } else {
            const cachedAvatar = sallamGroupAvatarUrls.get(groupId)
            if (cachedAvatar) {
              URL.revokeObjectURL(cachedAvatar.url)
              sallamGroupAvatarUrls.delete(groupId)
            }
          }

          const latestSession = readSallamSession()
          if (!latestSession?.userId || latestSession.userId !== session.userId) return
          set((state) => ({
            chats: state.chats.map((chat) => chat.id === groupId
              ? { ...chat, ...(avatarUrl ? { avatar: avatarUrl } : {}), name: details.title, description: details.description || undefined }
              : chat),
            groupSettings: {
              ...state.groupSettings,
              [groupId]: {
                ...(state.groupSettings[groupId] || { icon: '👥', groupType: 'private' as const }),
                ...(avatarUrl ? { avatarUrl } : {}),
                inviteLink: details.inviteLink || '',
                members: details.members.map((member) => ({ id: member.id, name: member.displayName, role: member.role })),
              },
            },
          }))
          sallamGroupDetailsCheckedAt.set(groupId, Date.now())
        })()
        sallamGroupDetailsInFlight.set(groupId, hydrate)
        try {
          await hydrate
        } finally {
          if (sallamGroupDetailsInFlight.get(groupId) === hydrate) sallamGroupDetailsInFlight.delete(groupId)
        }
      }))
  
    })()
    sallamInboxLoadInFlight = load
    void load.finally(() => {
      if (sallamInboxLoadInFlight === load) sallamInboxLoadInFlight = null
    }).catch(() => undefined)
    return load
  },

  enableSallamConversationE2EE: async (conversationId) => {
    const chat = get().chats.find((item) => item.id === conversationId)
    if (!chat || chat.isGroup) throw new Error(t('chat.e2ee.failed'))
    await getSallamE2EEClient()
    const result = await acceptSallamConversationE2EE(conversationId)
    set((state) => ({
      chats: state.chats.map((item) => item.id === conversationId
        ? { ...item, e2eeAcceptedByMe: true, e2eeConsentRequestedBy: undefined, encryptionMode: result.enabled ? 'E2EE' : (item.encryptionMode ?? 'PLAINTEXT') }
        : item),
    }))
    if (result.enabled) void get().loadSallamMessages(conversationId)
    return result
  },

  disableSallamConversationE2EE: async (conversationId) => {
    await disableSallamConversationE2EE(conversationId)
    set((state) => ({
      chats: state.chats.map((item) => item.id === conversationId
        ? { ...item, encryptionMode: 'PLAINTEXT', e2eeAcceptedByMe: false, e2eeConsentRequestedBy: undefined }
        : item),
    }))
    if (get().activeChatId === conversationId) void get().loadSallamMessages(conversationId)
  },

  declineSallamConversationE2EE: async (conversationId) => {
    await declineSallamConversationE2EE(conversationId)
    set((state) => ({
      chats: state.chats.map((item) => item.id === conversationId
        ? { ...item, e2eeConsentRequestedBy: undefined }
        : item),
    }))
  },

  loadSallamMessages: async (conversationId) => {
    if (!get().sallamConversationIds.includes(conversationId)) return

    const session = readSallamSession()
    if (!session?.userId || !session.accessToken) {
      throw new Error(t('err.session'))
    }

    if (sallamMessageLoadsInFlight.has(conversationId)) return
    sallamMessageLoadsInFlight.add(conversationId)
    let decryptedE2EEMessages = new Map<string, string>()
    const shouldRestoreE2EE = get().chats.find((chat) => chat.id === conversationId)?.encryptionMode === 'E2EE'
      || (get().messages[conversationId] || []).some((message) => message.isEncrypted)
    try {
      // Restore device-local plaintext before waiting for the network. This keeps
      // already-decrypted history visible immediately after a page reload.
      if (shouldRestoreE2EE) {
        try {
          decryptedE2EEMessages = await readSallamE2EEMessageCache(session.userId, conversationId)
          for (const [messageId, plaintext] of decryptedE2EEMessages) {
            decryptedE2EEPlaintextCache.set(e2eeMessageCacheKey(conversationId, messageId), plaintext)
          }
          if (decryptedE2EEMessages.size) {
            set((state) => ({
              messages: {
                ...state.messages,
                [conversationId]: (state.messages[conversationId] || []).map((message) => {
                  if (!message.isEncrypted || !decryptedE2EEMessages.has(message.id)) return message
                  const plaintext = decryptedE2EEMessages.get(message.id)!
                  const mediaPayload = parseSallamE2EEMediaPayload(plaintext)
                  return {
                    ...message,
                    text: getE2EEMessageDisplayText(plaintext),
                    ...(getE2EEMessageStickerId(plaintext) ? { stickerId: getE2EEMessageStickerId(plaintext)! } : {}),
                    ...(mediaPayload ? { kind: mediaPayload.kind } : {}),
                  }
                }),
              },
            }))
            // A cached decrypted Blob is applied immediately; only a cache miss
            // falls through to the authenticated encrypted download path.
            for (const message of get().messages[conversationId] || []) {
              if (!message.isEncrypted) continue
              const plaintext = decryptedE2EEMessages.get(message.id)
              const mediaPayload = plaintext ? parseSallamE2EEMediaPayload(plaintext) : null
              const attachment = message.attachments?.find((item) => !item.localUrl)
              if (mediaPayload && attachment) {
                void hydrateSallamE2EEMedia(conversationId, message.id, attachment.id, mediaPayload).catch((error) => {
                  console.warn('SALLAM cached encrypted media could not be restored:', error)
                })
              }
            }
          }
        } catch (error) {
          console.warn('SALLAM encrypted local cache could not be restored immediately:', error)
        }
      }

      const cursor = readSallamSyncCursor(session.userId, conversationId)
      const currentMessages = get().messages[conversationId] || []
      const hasLocalHistory = currentMessages.length > 0
      let incoming: Awaited<ReturnType<typeof listSallamMessages>> = []
      let nextCursor = cursor
      let reactionUpdates: Array<{ messageId: string; userId: string; emoji: string }> | undefined
      let receiptUpdates: Array<{ messageId: string; receipts: Array<{ userId: string; status: 'SENT' | 'DELIVERED' | 'READ'; deliveredAt?: string | null; readAt?: string | null }> }> = []

      if (!cursor || !hasLocalHistory) {
        // A saved cursor does not prove this browser still has the corresponding messages.
        // Hydrate authoritative history after F5, cache loss, or first login on a device.
        incoming = await listSallamMessages(conversationId)
        const last = incoming[incoming.length - 1]
        nextCursor = last ? cursorFromSallamMessage(last) : null
      } else {
        const sync = await syncSallamMessages(conversationId, cursor)
        incoming = sync.messages
        receiptUpdates = sync.receiptUpdates || []
        reactionUpdates = sync.reactionUpdates
        nextCursor = sync.nextCursor || cursor
        // Drain bounded pages so a device that was offline for a long time catches up.
        let hasMore = sync.hasMore
        let pageCursor = nextCursor
        let pages = 1
        while (hasMore && pageCursor && pages < 5) {
          const page = await syncSallamMessages(conversationId, pageCursor)
          incoming = incoming.concat(page.messages)
          receiptUpdates = page.receiptUpdates || receiptUpdates
          reactionUpdates = page.reactionUpdates || reactionUpdates
          pageCursor = page.nextCursor || pageCursor
          hasMore = page.hasMore
          pages += 1
        }
        nextCursor = pageCursor
      }

      const currentSession = readSallamSession()
      if (!currentSession?.userId || currentSession.userId !== session.userId) return
      if (nextCursor) writeSallamSyncCursor(session.userId, conversationId, nextCursor)

      // A chat may return to PLAINTEXT while its earlier messages remain encrypted.
      // Keep decrypting those historical envelopes after the mode switch. Local
      // cache was already applied above; this server sync only fills cache misses.
      if (shouldRestoreE2EE || incoming.some((message) => message.encryptionVersion != null)) {
        try {
          // If the conversation was locally empty at startup, its encrypted
          // history is only known after the server page arrives. Load the
          // local cache here as a fallback before asking Signal for cache misses.
          if (!decryptedE2EEMessages.size && incoming.some((message) => message.encryptionVersion != null)) {
            decryptedE2EEMessages = await readSallamE2EEMessageCache(session.userId, conversationId)
          }
          const client = await getSallamE2EEClient()
          const history = await client.loadConversationHistory(conversationId, new Set(decryptedE2EEMessages.keys()))
          for (const item of history) {
            decryptedE2EEMessages.set(item.messageId, item.plaintext)
            void cacheSallamE2EEMessage(session.userId, conversationId, item.messageId, item.plaintext).catch(() => undefined)
          }
        } catch (error) {
          console.warn('SALLAM encrypted history could not be fully decrypted:', error)
        }
      }
      for (const [messageId, plaintext] of decryptedE2EEMessages) {
        decryptedE2EEPlaintextCache.set(e2eeMessageCacheKey(conversationId, messageId), plaintext)
      }
      const mappedMessages = incoming
        .map((message) => mapSallamMessageToMessage(message, session.userId))
        .map((message) => {
          if (!message.isEncrypted || !decryptedE2EEMessages.has(message.id)) return message
          const plaintext = decryptedE2EEMessages.get(message.id)!
          const mediaPayload = parseSallamE2EEMediaPayload(plaintext)
          return {
            ...message,
            text: getE2EEMessageDisplayText(plaintext),
            ...(getE2EEMessageStickerId(plaintext) ? { stickerId: getE2EEMessageStickerId(plaintext)! } : {}),
            ...(mediaPayload ? { kind: mediaPayload.kind } : {}),
          }
        })
        .sort((a, b) => a.ts.getTime() - b.ts.getTime())

      const expiredE2EEMediaMessageIds = new Set<string>()
      const expiredE2EEAttachmentIds = new Set<string>()
      set((state) => {
        const current = state.messages[conversationId] || []
        const mergedById = new Map(current.map((message) => [message.id, message]))
        for (const message of mappedMessages) {
          const existing = mergedById.get(message.id)
          const preserveDecryptedText = existing?.isEncrypted === true && existing.text !== t('msg.encrypted')
          mergedById.set(message.id, preserveDecryptedText
            ? { ...message, isEncrypted: true, text: existing.text }
            : message)
        }
        // Rehydrate cached plaintext for every existing message, not only server deltas.
        // The sync cursor can legitimately yield incoming=[], especially immediately after F5.
        for (const [id, message] of mergedById) {
          if (message.isEncrypted && message.text === t('msg.encrypted')) {
            const plaintext = decryptedE2EEMessages.get(id) ?? decryptedE2EEPlaintextCache.get(e2eeMessageCacheKey(conversationId, id))
            if (plaintext !== undefined) {
              const mediaPayload = parseSallamE2EEMediaPayload(plaintext)
              mergedById.set(id, {
                ...message,
                text: getE2EEMessageDisplayText(plaintext),
                ...(getE2EEMessageStickerId(plaintext) ? { stickerId: getE2EEMessageStickerId(plaintext)! } : {}),
                ...(mediaPayload ? { kind: mediaPayload.kind } : {}),
              })
            }
          }
        }
        for (const update of receiptUpdates) {
          const existing = mergedById.get(update.messageId)
          if (!existing || existing.senderId !== 'usr_me') continue
          const recipients = update.receipts
          const status = recipients.length > 0 && recipients.every((receipt) => receipt.status === 'READ')
            ? 'READ'
            : recipients.length > 0 && recipients.every((receipt) => receipt.status === 'DELIVERED' || receipt.status === 'READ')
              ? 'DELIVERED'
              : 'SENT'
          mergedById.set(update.messageId, { ...existing, deliveryStatus: status, read: status === 'READ' })
        }
        if (reactionUpdates) {
          // The server sent every current reaction, so a message it does not name has none.
          const byMessage = new Map<string, Array<{ userId: string; emoji: string }>>()
          for (const item of reactionUpdates) byMessage.set(item.messageId, [...(byMessage.get(item.messageId) || []), item])
          for (const [id, existing] of mergedById) {
            if (id.startsWith('pending:')) continue
            const next = existing.deleted ? [] : mapSallamReactions(byMessage.get(id) || [], session.userId)
            if (next.length || existing.reactions?.length) mergedById.set(id, { ...existing, reactions: next })
          }
        }
        const now = Date.now()
        for (const [id, message] of mergedById) {
          if (message.expiresAt && message.expiresAt.getTime() <= now) {
            if (message.isEncrypted) {
              expiredE2EEMediaMessageIds.add(id)
              message.attachments?.forEach((attachment) => expiredE2EEAttachmentIds.add(attachment.id))
            }
            mergedById.delete(id)
          }
        }
        const merged = Array.from(mergedById.values())
        merged.sort((a, b) => a.ts.getTime() - b.ts.getTime())
        return {
          messages: { ...state.messages, [conversationId]: merged },
          chats: state.chats.map((chat) => {
            if (chat.id !== conversationId) return chat
            const lastMessage = merged[merged.length - 1]
            return lastMessage
              ? { ...chat, lastMessage: messageToPreview(lastMessage), lastMessageTs: lastMessage.ts }
              : chat
          }),
        }
      })
      writeSallamMessagesCache(session.userId, conversationId, get().messages[conversationId] || [])
      for (const id of expiredE2EEMediaMessageIds) decryptedE2EEPlaintextCache.delete(e2eeMessageCacheKey(conversationId, id))
      if (expiredE2EEMediaMessageIds.size) {
        void getSallamE2EEClient().then((client) => {
          for (const id of expiredE2EEMediaMessageIds) client.forgetDecryptedMessage(id)
        }).catch(() => undefined)
      }
      for (const id of expiredE2EEAttachmentIds) clearDecryptedMediaUrl(id)
      for (const message of get().messages[conversationId] || []) {
        if (!message.isEncrypted) continue
        const plaintext = decryptedE2EEMessages.get(message.id) ?? decryptedE2EEPlaintextCache.get(e2eeMessageCacheKey(conversationId, message.id))
        if (!plaintext) continue
        const mediaPayload = parseSallamE2EEMediaPayload(plaintext)
        if (!mediaPayload) continue
        const attachment = message.attachments?.find((item) => !item.localUrl)
        const hydrate = attachment
          ? hydrateSallamE2EEMedia(conversationId, message.id, attachment.id, mediaPayload)
          : recoverSallamE2EEMediaAttachment(conversationId, message.id, mediaPayload)
        void hydrate.catch((error) => {
          console.warn('SALLAM encrypted media could not be decrypted:', error)
        })
      }

      if (incoming.length > 0 || !cursor || !hasLocalHistory) {
        void markSallamConversationReadRealtime(conversationId).catch(() =>
          markSallamConversationRead(conversationId),
        ).catch((error) => {
          console.warn('SALLAM read receipt could not be updated:', error)
        })
      }
    } catch (error) {
      console.warn('SALLAM incremental sync failed; existing messages were kept:', error)
    } finally {
      sallamMessageLoadsInFlight.delete(conversationId)
    }
  },

  applyDecryptedSallamE2EEMessage: ({ conversationId, messageId, senderUserId, createdAt, plaintext }) => {
    const session = readSallamSession()
    if (!session?.userId || !messageId || typeof plaintext !== 'string') return
    decryptedE2EEPlaintextCache.set(e2eeMessageCacheKey(conversationId, messageId), plaintext)
    void cacheSallamE2EEMessage(session.userId, conversationId, messageId, plaintext).catch((error) => {
      console.warn('SALLAM encrypted local cache could not be updated:', error)
    })
    if (!get().sallamConversationIds.includes(conversationId)) return
    const chat = get().chats.find((item) => item.id === conversationId)
    const timestamp = new Date(createdAt)
    const messageTime = Number.isNaN(timestamp.getTime()) ? new Date() : timestamp
    const ownMessage = senderUserId === session.userId
    const mediaPayload = parseSallamE2EEMediaPayload(plaintext)
    const decrypted: Message = {
      id: messageId,
      chatId: conversationId,
      senderId: ownMessage ? CURRENT_USER_ID : senderUserId,
      senderName: ownMessage ? t('common.you') : (chat?.name || t('common.user')),
      text: getE2EEMessageDisplayText(plaintext),
      ...(getE2EEMessageStickerId(plaintext) ? { stickerId: getE2EEMessageStickerId(plaintext)! } : {}),
      ...(mediaPayload ? { kind: mediaPayload.kind } : {}),
      isEncrypted: true,
      ts: messageTime,
      read: false,
    }
    set((state) => {
      const current = state.messages[conversationId] || []
      const byId = new Map(current.map((message) => [message.id, message]))
      const existing = byId.get(messageId)
      byId.set(messageId, { ...existing, ...decrypted, deliveryStatus: existing?.deliveryStatus, read: existing?.read ?? false })
      const nextMessages = Array.from(byId.values()).sort((a, b) => a.ts.getTime() - b.ts.getTime())
      const last = nextMessages[nextMessages.length - 1]
      return {
        messages: { ...state.messages, [conversationId]: nextMessages },
        chats: state.chats.map((item) => item.id === conversationId && last
          ? { ...item, lastMessage: messageToPreview(last), lastMessageTs: last.ts }
          : item),
      }
    })
    const existingAttachment = get().messages[conversationId]?.find((message) => message.id === messageId)?.attachments?.find((item) => !item.localUrl)
    if (mediaPayload) {
      const hydrate = existingAttachment
        ? hydrateSallamE2EEMedia(conversationId, messageId, existingAttachment.id, mediaPayload)
        : recoverSallamE2EEMediaAttachment(conversationId, messageId, mediaPayload)
      void hydrate.catch((error) => {
        console.warn('SALLAM encrypted media could not be decrypted:', error)
      })
    }
  },

  appendIncomingSallamMessage: (sallamMessage) => {
    const session = readSallamSession()
    if (!session?.userId || !get().sallamConversationIds.includes(sallamMessage.conversationId)) return
    const mappedBase = mapSallamMessageToMessage(sallamMessage, session.userId)
    const pendingKey = `${sallamMessage.conversationId}:${sallamMessage.id}`
    const pendingReceipt = sallamPendingReceiptSnapshots.get(pendingKey)
    const mapped = pendingReceipt ? applySallamReceiptSnapshot(mappedBase, pendingReceipt) : mappedBase
    if (pendingReceipt) sallamPendingReceiptSnapshots.delete(pendingKey)
    const cachedPlaintext = decryptedE2EEPlaintextCache.get(e2eeMessageCacheKey(sallamMessage.conversationId, sallamMessage.id))
    const cachedMediaPayload = cachedPlaintext ? parseSallamE2EEMediaPayload(cachedPlaintext) : null
    const mappedWithCache = mapped.isEncrypted && cachedPlaintext !== undefined
      ? { ...mapped, text: getE2EEMessageDisplayText(cachedPlaintext), ...(getE2EEMessageStickerId(cachedPlaintext) ? { stickerId: getE2EEMessageStickerId(cachedPlaintext)! } : {}), ...(cachedMediaPayload ? { kind: cachedMediaPayload.kind } : {}) }
      : mapped
    set((state) => {
      const current = state.messages[sallamMessage.conversationId] || []
      const byId = new Map(current.map((message) => [message.id, message]))
      if (mappedWithCache.expiresAt && mappedWithCache.expiresAt.getTime() <= Date.now()) byId.delete(mappedWithCache.id)
      else {
        const existing = byId.get(mappedWithCache.id)
        // Realtime message_created may race the E2EE envelope. Some API payloads
        // omit encryptionVersion, so never let that metadata event replace plaintext
        // already authenticated and decrypted from the matching envelope.
        const preserveDecryptedText = existing?.isEncrypted === true && existing.text !== t('msg.encrypted')
        byId.set(mappedWithCache.id, {
          ...existing,
          ...mappedWithCache,
          ...(preserveDecryptedText ? { isEncrypted: true, text: existing.text } : {}),
        })
      }
      const nextMessages = Array.from(byId.values()).sort((a, b) => a.ts.getTime() - b.ts.getTime())
      const previewMessage = byId.get(mappedWithCache.id) ?? mappedWithCache
      return {
        messages: { ...state.messages, [sallamMessage.conversationId]: nextMessages },
        // A reaction or edit on an older message must not replace the chat's last message.
        chats: sortChatsByPinnedAndTime(state.chats.map((chat) => chat.id === sallamMessage.conversationId
          && (!chat.lastMessageTs || mappedWithCache.ts.getTime() >= new Date(chat.lastMessageTs).getTime())
          ? { ...chat, lastMessage: messageToPreview(previewMessage), lastMessageTs: previewMessage.ts }
          : chat)),
      }
    })
    writeSallamMessagesCache(session.userId, sallamMessage.conversationId, get().messages[sallamMessage.conversationId] || [])
    const currentAttachment = get().messages[sallamMessage.conversationId]?.find((message) => message.id === sallamMessage.id)?.attachments?.find((item) => !item.localUrl)
    if (cachedMediaPayload) {
      const hydrate = currentAttachment
        ? hydrateSallamE2EEMedia(sallamMessage.conversationId, sallamMessage.id, currentAttachment.id, cachedMediaPayload)
        : recoverSallamE2EEMediaAttachment(sallamMessage.conversationId, sallamMessage.id, cachedMediaPayload)
      void hydrate.catch((error) => {
        console.warn('SALLAM encrypted media could not be decrypted:', error)
      })
    }
    if (mapped.isEncrypted && mapped.text === t('msg.encrypted')) {
      void readSallamE2EEMessageCache(session.userId, sallamMessage.conversationId).then((cache) => {
        const plaintext = cache.get(sallamMessage.id)
        if (plaintext === undefined) return
        decryptedE2EEPlaintextCache.set(e2eeMessageCacheKey(sallamMessage.conversationId, sallamMessage.id), plaintext)
        const mediaPayload = parseSallamE2EEMediaPayload(plaintext)
        set((state) => {
          const current = state.messages[sallamMessage.conversationId] || []
          const next = current.map((item) => item.id === sallamMessage.id && item.isEncrypted
            ? { ...item, text: getE2EEMessageDisplayText(plaintext), ...(getE2EEMessageStickerId(plaintext) ? { stickerId: getE2EEMessageStickerId(plaintext)! } : {}), ...(mediaPayload ? { kind: mediaPayload.kind } : {}) }
            : item)
          const last = next[next.length - 1]
          return {
            messages: { ...state.messages, [sallamMessage.conversationId]: next },
            chats: state.chats.map((chat) => chat.id === sallamMessage.conversationId && last
              ? { ...chat, lastMessage: messageToPreview(last), lastMessageTs: last.ts }
              : chat),
          }
        })
        writeSallamMessagesCache(session.userId, sallamMessage.conversationId, get().messages[sallamMessage.conversationId] || [])
        const attachment = get().messages[sallamMessage.conversationId]?.find((message) => message.id === sallamMessage.id)?.attachments?.find((item) => !item.localUrl)
        if (mediaPayload && attachment) {
          void hydrateSallamE2EEMedia(sallamMessage.conversationId, sallamMessage.id, attachment.id, mediaPayload).catch((error) => {
            console.warn('SALLAM encrypted media could not be decrypted:', error)
          })
        }
      }).catch(() => undefined)
    }
  },

  applySallamReceiptUpdates: (conversationId, updates) => {
    const session = readSallamSession()
    if (!session?.userId || !updates.length) return
    const currentMessages = get().messages[conversationId] || []
    const currentIds = new Set(currentMessages.map((message) => message.id))
    for (const update of updates) {
      if (get().activeChatId === conversationId && update.senderId === session.userId && !currentIds.has(update.messageId)) {
        sallamPendingReceiptSnapshots.set(`${conversationId}:${update.messageId}`, update)
      }
    }
    set((state) => {
      const current = state.messages[conversationId] || []
      const byId = new Map(updates.map((update) => [update.messageId, update]))
      const nextMessages = current.map((message) => {
        const update = byId.get(message.id)
        return update ? applySallamReceiptSnapshot(message, update) : message
      })
      return { messages: { ...state.messages, [conversationId]: nextMessages } }
    })
    writeSallamMessagesCache(session.userId, conversationId, get().messages[conversationId] || [])
  },

  initFromTinode: async () => {
    const tn = getTinode()
    const me = tn.getMeTopic()

    me.onContactUpdate = () => {
      get()._refreshContacts()
    }
    me.onSubsUpdated = () => {
      get()._refreshContacts()
    }

    try {
      if (!me.isSubscribed()) {
        await me.subscribe(
          me.startMetaQuery()
            .withLaterDesc()
            .withLaterSub()
            .withLaterData(1)
            .build(),
        )
      }
    } catch {
      // ignore subscribe errors, UI can still work with cached data
    }

    get()._refreshContacts()
  },

  cleanup: () => {
    sallamPendingReceiptSnapshots.clear()
    set({
      chats: [],
      messages: {},
      sallamConversationIds: [],
      activeChatId: null,
      searchResults: [],
      isSearching: false,
      showEmojiPicker: false,
      showStickerPicker: false,
      showCreateGroupModal: false,
      showGroupSettingsModal: false,
      view: 'chatList',
    })
  },

  _refreshContacts: () => {
    const tn = getTinode()
    const me = tn.getMeTopic()
    const nextChats: Chat[] = []
    const existingChats = get().chats
    const existingMessagesByChat = get().messages
    const previewCache = readChatPreviewCache()

    me.contacts((cont: TinodeContact) => {
      if (!cont.topic) return
      if (cont.topic.startsWith('usr')) {
        cacheUserDisplayName(cont.topic, contactDisplayName(cont))
      }
      const existing = existingChats.find((chat) => chat.id === cont.topic)
      const pinRank = typeof me.pinnedTopicRank === 'function' ? me.pinnedTopicRank(cont.topic) : 0
      const mapped = contactToChat(cont)
      const topicMessages = existingMessagesByChat[cont.topic]
      const lastLoaded = topicMessages && topicMessages.length > 0
        ? topicMessages[topicMessages.length - 1]
        : undefined
      const cached = previewCache[cont.topic]
      const cachedTs = cached?.lastMessageTs ? new Date(cached.lastMessageTs) : undefined
      nextChats.push({
        ...mapped,
        pinned: existing?.pinned ?? pinRank > 0,
        muted: existing?.muted ?? false,
        lastMessage: messageToPreview(lastLoaded) ?? existing?.lastMessage ?? cached?.lastMessage,
        lastMessageTs: lastLoaded?.ts ?? mapped.lastMessageTs ?? existing?.lastMessageTs ?? cachedTs,
        description: existing?.description,
        isBot: existing?.isBot ?? mapped.isBot,
        botId: existing?.botId,
      })
    })

    const sortedChats = sortChatsByPinnedAndTime(nextChats)
    set({ chats: sortedChats })
    writeContactsCache(sortedChats)

    sortedChats
      .filter((chat) => !chat.lastMessage)
      .slice(0, 30)
      .forEach((chat) => {
        void get()._hydrateChatPreview(chat.id)
      })
  },

  _hydrateChatPreview: async (topicId) => {
    if (!topicId || previewHydrationInFlight.has(topicId)) return
    previewHydrationInFlight.add(topicId)

    try {
      const tn = getTinode()
      const topic = tn.getTopic(topicId)

      if (!topic.isSubscribed()) {
        await topic.subscribe(
          topic.startMetaQuery()
            .withLaterData(1)
            .build(),
        )
      }

      cacheTopicSubscribers(topic)

      const myUserId = tn.getCurrentUserID()
      let latest: Message | undefined
      topic.messages((msg: TinodeMessage) => {
        const mapped = tinodeMsgToMessage(topicId, msg, myUserId)
        if (!latest || mapped.ts.getTime() > latest.ts.getTime()) {
          latest = mapped
        }
      })

      if (!latest) return
      const latestMsg = latest
      const latestPreview = messageToPreview(latestMsg)
      setChatPreviewCache(topicId, latestPreview, latestMsg.ts)

      set((state) => {
        const existing = state.messages[topicId] ?? []
        const hasMessage = existing.some((item) => item.id === latestMsg.id)
        const nextMessages = hasMessage
          ? existing
          : [...existing, latestMsg].sort((a, b) => a.ts.getTime() - b.ts.getTime())

        const nextChats = state.chats.map((chat) => {
          if (chat.id !== topicId) return chat
          const currentTs = chat.lastMessageTs ? new Date(chat.lastMessageTs).getTime() : 0
          const latestTs = latestMsg.ts.getTime()
          const shouldReplace = !chat.lastMessage || latestTs >= currentTs

          return {
            ...chat,
            lastMessage: shouldReplace ? (latestPreview ?? chat.lastMessage) : chat.lastMessage,
            lastMessageTs: latestTs >= currentTs ? latestMsg.ts : chat.lastMessageTs,
          }
        })

        return {
          messages: { ...state.messages, [topicId]: nextMessages },
          chats: sortChatsByPinnedAndTime(nextChats),
        }
      })
    } catch {
      // ignore preview hydration errors for individual chats
    } finally {
      previewHydrationInFlight.delete(topicId)
    }
  },

  _addMessage: (topicId, msg) => {
    const tn = getTinode()
    const myUserId = tn.getCurrentUserID()
    const mapped = tinodeMsgToMessage(topicId, msg, myUserId)

    set((state) => {
      const existing = state.messages[topicId] ?? []
      const exists = existing.some((item) => item.id === mapped.id)
      let nextMessages = existing

      if (!exists) {
        const optimisticIdx = mapped.seq
          ? existing.findIndex((item) =>
              !item.seq &&
              item.senderId === mapped.senderId &&
              (
                item.text === mapped.text ||
                normalizeMessageTextForEchoMatch(item.text) === normalizeMessageTextForEchoMatch(mapped.text)
              ) &&
              (item.imageUrl || '') === (mapped.imageUrl || '') &&
              (item.stickerId || '') === (mapped.stickerId || ''),
            )
          : -1

        if (optimisticIdx >= 0) {
          // Replace optimistic local echo with the authoritative server message.
          const optimistic = existing[optimisticIdx]
          const shouldKeepOptimisticText = normalizeMessageTextForEchoMatch(optimistic.text) === normalizeMessageTextForEchoMatch(mapped.text)
          nextMessages = [...existing]
          nextMessages[optimisticIdx] = {
            ...mapped,
            text: shouldKeepOptimisticText ? optimistic.text : mapped.text,
            reactions: optimistic.reactions && optimistic.reactions.length ? optimistic.reactions : mapped.reactions,
          }
        } else {
          nextMessages = [...existing, mapped]
        }
      }

      return {
        messages: { ...state.messages, [topicId]: nextMessages },
        chats: state.chats.map((chat) =>
          chat.id === topicId
            ? {
                ...chat,
                lastMessage: messageToPreview(mapped) || t('msg.kind.message'),
                lastMessageTs: mapped.ts,
              }
            : chat,
        ),
      }
    })
    setChatPreviewCache(topicId, messageToPreview(mapped), mapped.ts)
  },

  forwardMessage: async (targetChatIds, messageId) => {
    const { activeChatId } = get()
    if (!activeChatId || !targetChatIds.length) return
    const source = get().messages[activeChatId]?.find((message) => message.id === messageId)
    if (!source || source.deleted || source.id.startsWith('pending:') || (source.expiresAt && source.expiresAt.getTime() <= Date.now())) throw new Error('Сообщение больше недоступно для пересылки.')
    const targets = [...new Set(targetChatIds)].filter((id) => id !== activeChatId)
    if (!targets.length) return
    const targetChats = targets.map((targetId) => get().chats.find((chat) => chat.id === targetId))
    if (targetChats.some((target, index) => !target || !get().sallamConversationIds.includes(targets[index]))) throw new Error('Выбранный чат недоступен.')
    const text = source.originalText || source.text || ''
    const attachments = source.attachments || []
    if (attachments.length > 1) throw new Error('Пересылка нескольких вложений одним сообщением пока не поддерживается.')
    const sourceAttachment = attachments[0]
    let sourceMediaPromise: Promise<{ blob: Blob; fileName: string; mimeType: string; kind: 'IMAGE' | 'VIDEO' | 'AUDIO' | 'VOICE' | 'FILE'; durationMs?: number; width?: number; height?: number }> | null = null
    const getSourceMedia = () => {
      if (!sourceAttachment) throw new Error('У исходного сообщения нет вложения.')
      if (sourceMediaPromise) return sourceMediaPromise
      sourceMediaPromise = (async () => {
        const fallbackKind = sourceAttachment.mimeType?.startsWith('image/') ? 'IMAGE'
          : sourceAttachment.mimeType?.startsWith('video/') ? 'VIDEO'
            : sourceAttachment.mimeType?.startsWith('audio/') ? 'AUDIO' : 'FILE'
        let mediaPayload: ReturnType<typeof parseSallamE2EEMediaPayload> = null
        let blob: Blob | null = null
        if (sourceAttachment.localUrl) {
          try {
            const response = await fetch(sourceAttachment.localUrl)
            if (response.ok) blob = await response.blob()
          } catch {
            // A stale object URL after reload is expected; continue with the secure media cache/download path.
          }
        }
        if (!blob) blob = await getCachedDecryptedMediaBlob(sourceAttachment.id)
        if (source.isEncrypted) {
          const session = readSallamSession()
          if (!session?.userId) throw new Error('Сессия недоступна для расшифровки вложения.')
          let plaintext = decryptedE2EEPlaintextCache.get(e2eeMessageCacheKey(activeChatId, source.id))
          if (!plaintext) {
            const cached = await readSallamE2EEMessageCache(session.userId, activeChatId)
            for (const [cachedId, cachedText] of cached) decryptedE2EEPlaintextCache.set(e2eeMessageCacheKey(activeChatId, cachedId), cachedText)
            plaintext = cached.get(source.id)
          }
          if (!plaintext) {
            const client = await getSallamE2EEClient()
            const history = await client.loadConversationHistory(activeChatId, new Set())
            const recovered = history.find((item) => item.messageId === source.id)
            if (recovered) {
              plaintext = recovered.plaintext
              decryptedE2EEPlaintextCache.set(e2eeMessageCacheKey(activeChatId, source.id), plaintext)
              void cacheSallamE2EEMessage(session.userId, activeChatId, source.id, plaintext).catch(() => undefined)
            }
          }
          mediaPayload = plaintext ? parseSallamE2EEMediaPayload(plaintext) : null
          if (!blob) {
            if (!mediaPayload) throw new Error('Не удалось получить исходный E2EE-ключ вложения. Откройте исходное сообщение и повторите пересылку.')
            const encryptedBlob = await downloadSallamAttachment(sourceAttachment.id, { cache: false })
            const rawKey = mediaBase64ToBytes(mediaPayload.mediaKey)
            try {
              blob = await decryptMediaBlob(await encryptedBlob.arrayBuffer(), rawKey, mediaBase64ToBytes(mediaPayload.iv), mediaPayload.mimeType)
            } finally {
              rawKey.fill(0)
            }
          }
          if (mediaPayload && blob.size !== mediaPayload.sizeBytes) throw new Error('Размер расшифрованного вложения не совпадает с исходными данными.')
        } else if (!blob) {
          blob = await downloadSallamAttachment(sourceAttachment.id)
        }
        if (!blob || blob.size < 1) throw new Error('Исходное вложение пустое или недоступно.')
        const messageKind = source.kind === 'IMAGE' || source.kind === 'VIDEO' || source.kind === 'AUDIO' || source.kind === 'VOICE' || source.kind === 'FILE'
          ? source.kind
          : fallbackKind
        return {
          blob,
          fileName: mediaPayload?.fileName || sourceAttachment.fileName || 'attachment',
          mimeType: mediaPayload?.mimeType || sourceAttachment.mimeType || blob.type || 'application/octet-stream',
          kind: mediaPayload?.kind || messageKind,
          ...(mediaPayload?.durationMs !== undefined ? { durationMs: mediaPayload.durationMs } : {}),
          ...(mediaPayload?.width !== undefined ? { width: mediaPayload.width } : {}),
          ...(mediaPayload?.height !== undefined ? { height: mediaPayload.height } : {}),
        }
      })()
      return sourceMediaPromise
    }
    const sendToTarget = async (targetId: string) => {
      const target = get().chats.find((chat) => chat.id === targetId)
      if (target?.encryptionMode === 'E2EE') {
        if (!attachments.length && !text.trim()) throw new Error('У сообщения нет текста или вложения для пересылки.')
        const client = await getSallamE2EEClient()
        const clientEnvelopeId = crypto.randomUUID()
        let encryptedPlaintext = text
        let mediaOptions: { uploadId?: string; kind?: 'TEXT' | 'IMAGE' | 'VIDEO' | 'AUDIO' | 'VOICE' | 'FILE' } = {}
        let optimisticMedia: Message['attachments'] | undefined
        let stagedUploadId: string | null = null
        let mediaBlob: Blob | null = null
        try {
          if (sourceAttachment) {
            const media = await getSourceMedia()
            mediaBlob = media.blob
            const { encryptedBlob, rawKey, iv } = await encryptMediaFile(media.blob)
            try {
              const encryptedFile = new File([encryptedBlob], 'encrypted.bin', { type: 'application/octet-stream' })
              const uploaded = await uploadSallamFile(encryptedFile, undefined, { encrypted: true })
              stagedUploadId = uploaded.uploadId
              encryptedPlaintext = JSON.stringify({
                v: 1,
                type: 'media',
                ...(text.trim() ? { text } : {}),
                mediaKey: mediaBytesToBase64(rawKey),
                iv: mediaBytesToBase64(iv),
                fileName: media.fileName,
                mimeType: media.mimeType,
                sizeBytes: media.blob.size,
                kind: media.kind,
                ...(media.durationMs !== undefined ? { durationMs: media.durationMs } : {}),
                ...(media.width !== undefined ? { width: media.width } : {}),
                ...(media.height !== undefined ? { height: media.height } : {}),
              })
            } finally {
              rawKey.fill(0)
            }
            mediaOptions = { uploadId: stagedUploadId, kind: media.kind }
            optimisticMedia = [{ id: stagedUploadId, fileName: media.fileName, mimeType: media.mimeType, sizeBytes: media.blob.size }]
          }
          const prepared = await client.prepareEncryptedMessage(targetId, encryptedPlaintext, clientEnvelopeId)
          if (!prepared.envelopes.length) throw new Error('Нет активных устройств E2EE для выбранного чата.')
          const submitPrepared = async (payload: typeof prepared) => {
            try {
              return await sendSallamE2EEEnvelopesRealtime({
                conversationId: targetId,
                clientEnvelopeId: payload.clientEnvelopeId,
                protocolVersion: 1,
                envelopes: payload.envelopes,
                ...mediaOptions,
                isForwarded: true,
              })
            } catch (realtimeError) {
              try { return await client.submitPreparedMessage(targetId, payload, true, mediaOptions) }
              catch (httpError) { throw httpError || realtimeError }
            }
          }
          let encrypted: Awaited<ReturnType<typeof client.submitPreparedMessage>>
          try {
            encrypted = await submitPrepared(prepared)
          } catch (error) {
            const errorCode = error && typeof error === 'object' && 'code' in error ? String((error as { code?: unknown }).code) : ''
            if (errorCode !== 'E2EE_DEVICE_SET_CHANGED') throw error
            client.invalidateConversationDevices(targetId)
            const refreshed = await client.prepareEncryptedMessage(targetId, encryptedPlaintext, clientEnvelopeId)
            if (!refreshed.envelopes.length) throw new Error('Нет активных устройств E2EE для выбранного чата.')
            encrypted = await submitPrepared(refreshed)
          }
          const session = readSallamSession()
          void cacheSallamE2EEMessage(session?.userId || '', targetId, encrypted.messageId, encryptedPlaintext).catch((error) => console.warn('Forwarded E2EE message was sent but local cache failed:', error))
          const forwardedMessage: Message = {
            id: encrypted.messageId, chatId: targetId, senderId: CURRENT_USER_ID, senderName: t('common.you'),
            text: sourceAttachment ? (text || '') : text,
            ...(mediaOptions.kind ? { kind: mediaOptions.kind } : {}),
            ...(optimisticMedia ? { attachments: optimisticMedia } : {}),
            isEncrypted: true, isForwarded: true, ts: new Date(), read: false, deliveryStatus: 'SENT',
          }
          if (sourceAttachment && mediaBlob && optimisticMedia?.[0]) {
            const localUrl = URL.createObjectURL(mediaBlob)
            setDecryptedMediaUrl(optimisticMedia[0].id, localUrl)
            void cacheDecryptedMediaBlob(optimisticMedia[0].id, mediaBlob).catch(() => undefined)
            forwardedMessage.attachments = [{ ...optimisticMedia[0], localUrl }]
          }
          set((state) => ({
            messages: { ...state.messages, [targetId]: [...(state.messages[targetId] || []).filter((item) => item.id !== encrypted.messageId), forwardedMessage] },
            chats: state.chats.map((chat) => chat.id === targetId ? { ...chat, lastMessage: '↪️ Переслано', lastMessageTs: forwardedMessage.ts } : chat),
          }))
        } catch (error) {
          if (stagedUploadId) await discardSallamUpload(stagedUploadId).catch(() => undefined)
          throw error
        }
        return
      }
      const kind = attachments.length
        ? (attachments[0].mimeType?.startsWith('image/') ? 'IMAGE' : attachments[0].mimeType?.startsWith('video/') ? 'VIDEO' : attachments[0].mimeType?.startsWith('audio/') ? 'VOICE' : 'FILE')
        : 'TEXT'
      if (!attachments.length) {
        const forwarded = await sendSallamMessageRealtime({
          conversationId: targetId, text, clientMessageId: crypto.randomUUID(), isForwarded: true,
        })
        const mapped = mapSallamMessageToMessage(forwarded, readSallamSession()?.userId || "")
        set((state) => ({
          messages: { ...state.messages, [targetId]: [...(state.messages[targetId] || []).filter((item) => item.id !== mapped.id), mapped] },
          chats: state.chats.map((chat) => chat.id === targetId ? { ...chat, lastMessage: mapped.text || "↪️ Переслано", lastMessageTs: mapped.ts } : chat),
        }))
        return
      }
      if (source.isEncrypted) {
        const media = await getSourceMedia()
        const plainFile = new File([media.blob], media.fileName, { type: media.mimeType })
        const uploaded = await uploadSallamFile(plainFile)
        try {
          const sent = await sendSallamMessage({
            conversationId: targetId, text, kind: media.kind, isForwarded: true, uploadId: uploaded.uploadId,
          })
          const mapped = mapSallamMessageToMessage(sent, readSallamSession()?.userId || '')
          set((state) => ({
            messages: { ...state.messages, [targetId]: [...(state.messages[targetId] || []).filter((item) => item.id !== mapped.id), mapped] },
            chats: state.chats.map((chat) => chat.id === targetId ? { ...chat, lastMessage: '↪️ Переслано', lastMessageTs: mapped.ts } : chat),
          }))
        } catch (error) {
          await discardSallamUpload(uploaded.uploadId).catch(() => undefined)
          throw error
        }
        return
      }
      await sendSallamMessage({
        conversationId: targetId, text, kind, isForwarded: true,
        sourceAttachmentIds: attachments.map((item) => item.id),
      })
      const preview = attachments.length ? '↪️ Переслано' : (text || '↪️ Переслано')
      set((state) => ({ chats: state.chats.map((chat) => chat.id === targetId ? { ...chat, lastMessage: preview, lastMessageTs: new Date() } : chat) }))
      void get().loadSallamMessages(targetId)
    }
    const results = await Promise.allSettled(targets.map(sendToTarget))
    const failed = results.filter((result) => result.status === 'rejected')
    if (failed.length) throw failed[0].status === 'rejected' ? failed[0].reason : new Error('Не удалось переслать сообщение.')
  },

  pinSallamMessage: async (messageId) => {
    const conversationId = get().activeChatId
    if (!conversationId) return
    const result = await pinSallamConversationMessage(conversationId, messageId)
    set((state) => ({ chats: state.chats.map((chat) => chat.id === conversationId ? { ...chat, pinnedMessageId: result.pinnedMessageId } : chat) }))
  },

  unpinSallamMessage: async () => {
    const conversationId = get().activeChatId
    if (!conversationId) return
    await unpinSallamConversationMessage(conversationId)
    set((state) => ({ chats: state.chats.map((chat) => chat.id === conversationId ? { ...chat, pinnedMessageId: null } : chat) }))
  },

  sendMessage: async (text, imageFile, stickerId, draftyContent, onUploadProgress, localAttachment) => {
    const { activeChatId, sallamConversationIds } = get()
    if (!activeChatId) return

    // Graphic stickers are currently supported only in regular chats.
    // Keep the existing E2EE message pipeline unchanged.
    const stickerChat = get().chats.find((chat) => chat.id === activeChatId)
    if (stickerId && stickerChat?.encryptionMode === 'E2EE') return

    const safeText = text.trim()
    const stickerPayload = stickerId ? encodeSallamStickerPayload(stickerId) : ''
    if (sallamConversationIds.includes(activeChatId)) {
      if (!stickerPayload && !safeText && !imageFile) return
      const clientMessageId = crypto.randomUUID()
      const optimisticId = `pending:${clientMessageId}`
      const optimisticTs = new Date()
      const voiceLabel = !safeText && imageFile?.type.startsWith('audio/') ? '🎤 ' + t('msg.kind.voice') : ''
      const optimisticMessage: Message = {
        id: optimisticId,
        chatId: activeChatId,
        senderId: CURRENT_USER_ID,
        senderName: t('common.you'),
        text: stickerPayload ? '' : (safeText || voiceLabel),
        ...(stickerPayload ? { stickerId } : {}),
        ts: optimisticTs,
        read: false,
        ...(localAttachment ? {
          deliveryStatus: 'SENDING' as const,
          attachments: [{
            id: `local:${clientMessageId}`,
            fileName: localAttachment.fileName,
            mimeType: localAttachment.mimeType,
            sizeBytes: localAttachment.sizeBytes,
            localUrl: localAttachment.blobUrl,
          }],
        } : {}),
      }
      set((state) => ({
        messages: {
          ...state.messages,
          [activeChatId]: [...(state.messages[activeChatId] || []), optimisticMessage],
        },
        chats: state.chats.map((chat) =>
          chat.id === activeChatId
            ? { ...chat, lastMessage: stickerPayload ? `🙂 ${t('msg.kind.sticker')}` : (toChatPreviewText(safeText) || voiceLabel), lastMessageTs: optimisticTs }
            : chat,
        ),
      }))
      const sendSession = readSallamSession()
      let translation: { translateFrom: TranslationLanguage; translateTo: TranslationLanguage } | undefined
      try {
        const prefs = JSON.parse(localStorage.getItem('sallam.translation.preferences.v1') || '{}') as Record<string, { enabled?: boolean; sourceLanguage?: TranslationLanguage; targetLanguage?: TranslationLanguage }>
        const preference = prefs[activeChatId]
        if (!stickerPayload && preference?.enabled && preference.sourceLanguage && preference.targetLanguage && preference.sourceLanguage !== preference.targetLanguage) {
          translation = { translateFrom: preference.sourceLanguage, translateTo: preference.targetLanguage }
        }
      } catch { /* Translation preferences are optional; send normally if unavailable. */ }
      const isEncryptedConversation = get().chats.find((chat) => chat.id === activeChatId)?.encryptionMode === 'E2EE'
      if (sendSession?.userId && !isEncryptedConversation) {
        writeSallamMessagesCache(sendSession.userId, activeChatId, get().messages[activeChatId] || [])
      }
      let stagedUploadId: string | null = null
      let sentMessageId: string | null = null
      let serverAcceptedMessage = false
      try {
        let sent: Awaited<ReturnType<typeof sendSallamMessage>>
        let attachment: SallamMessage['attachments'] = undefined
        const activeSallamChat = get().chats.find((chat) => chat.id === activeChatId)
        if (activeSallamChat?.encryptionMode === 'E2EE') {
          const client = await getSallamE2EEClient()
          let encryptedPlaintext = stickerPayload || safeText
          let mediaOptions: { uploadId?: string; kind?: 'TEXT' | 'IMAGE' | 'VIDEO' | 'AUDIO' | 'VOICE' | 'FILE' } = {}
          let optimisticMedia: Message['attachments'] | undefined
          if (imageFile) {
            const { encryptedBlob, rawKey, iv } = await encryptMediaFile(imageFile)
            const encryptedFile = new File([encryptedBlob], 'encrypted.bin', { type: 'application/octet-stream' })
            const uploaded = await uploadSallamFile(encryptedFile, onUploadProgress, { encrypted: true })
            stagedUploadId = uploaded.uploadId
            const mimeType = imageFile.type || 'application/octet-stream'
            const kind = mimeType.startsWith('image/') ? 'IMAGE'
              : mimeType.startsWith('video/') ? 'VIDEO'
                : mimeType.startsWith('audio/') ? (imageFile.name.startsWith('voice-') ? 'VOICE' : 'AUDIO')
                  : 'FILE'
            encryptedPlaintext = JSON.stringify({
              v: 1,
              type: 'media',
              ...(safeText ? { text: safeText } : {}),
              mediaKey: mediaBytesToBase64(rawKey),
              iv: mediaBytesToBase64(iv),
              fileName: imageFile.name,
              mimeType,
              sizeBytes: imageFile.size,
              kind,
            })
            rawKey.fill(0)
            mediaOptions = { uploadId: uploaded.uploadId, kind }
            optimisticMedia = [{
              id: uploaded.uploadId,
              fileName: imageFile.name,
              mimeType,
              sizeBytes: imageFile.size,
              ...(localAttachment ? { localUrl: localAttachment.blobUrl } : {}),
            }]
          }
          const prepared = await client.prepareEncryptedMessage(activeChatId, encryptedPlaintext, clientMessageId)
          if (!prepared.envelopes.length) throw new Error('No active recipient devices are ready for encrypted messaging.')
          const submitPrepared = async (payload: typeof prepared, options = mediaOptions) => {
            try {
              return await sendSallamE2EEEnvelopesRealtime({
                conversationId: activeChatId,
                clientEnvelopeId: payload.clientEnvelopeId,
                protocolVersion: 1,
                envelopes: payload.envelopes,
                ...options,
              })
            } catch (realtimeError) {
              // The same stable clientEnvelopeId makes HTTP fallback idempotent
              // even when the WebSocket acknowledgement was lost after relay.
              try {
                return await client.submitPreparedMessage(activeChatId, payload, false, options)
              } catch (httpError) {
                throw httpError || realtimeError
              }
            }
          }
          let encrypted: Awaited<ReturnType<typeof client.submitPreparedMessage>>
          try {
            encrypted = await submitPrepared(prepared)
          } catch (error) {
            const errorCode = error && typeof error === 'object' && 'code' in error
              ? String((error as { code?: unknown }).code)
              : ''
            if (errorCode !== 'E2EE_DEVICE_SET_CHANGED') throw error
            // The recipient device set changed while the cached session was in use.
            // Refresh once, establish any new sessions, then retry the same encrypted media and upload ID.
            client.invalidateConversationDevices(activeChatId)
            const refreshed = await client.prepareEncryptedMessage(activeChatId, encryptedPlaintext, clientMessageId)
            if (!refreshed.envelopes.length) throw new Error('No active recipient devices are ready for encrypted messaging.')
            encrypted = await submitPrepared(refreshed)
          }
          sentMessageId = encrypted.messageId
          void cacheSallamE2EEMessage(sendSession?.userId || '', activeChatId, encrypted.messageId, encryptedPlaintext).catch((error) => {
            console.warn('SALLAM encrypted message was sent but could not be cached locally:', error)
          })
          const existingEcho = get().messages[activeChatId]?.find((message) => message.id === encrypted.messageId)
          const confirmedMessage: Message = {
            ...optimisticMessage,
            ...(existingEcho || {}),
            id: encrypted.messageId,
            text: stickerPayload ? '' : safeText,
            ...(stickerPayload ? { stickerId } : {}),
            ...(mediaOptions.kind ? { kind: mediaOptions.kind } : {}),
            ...(optimisticMedia ? { attachments: optimisticMedia } : {}),
            isEncrypted: true,
            ts: existingEcho?.ts ?? optimisticTs,
            deliveryStatus: existingEcho?.deliveryStatus ?? 'SENT',
            read: existingEcho?.read ?? false,
          }
          set((state) => ({
            messages: {
              ...state.messages,
              [activeChatId]: (state.messages[activeChatId] || [])
                .filter((message) => message.id !== optimisticId && message.id !== encrypted.messageId)
                .concat(confirmedMessage)
                .sort((a, b) => a.ts.getTime() - b.ts.getTime()),
            },
            chats: state.chats.map((chat) => chat.id === activeChatId
              ? { ...chat, lastMessage: messageToPreview(confirmedMessage), lastMessageTs: confirmedMessage.ts }
              : chat),
          }))
          return
        }
        if (imageFile) {
          const uploaded = await uploadSallamFile(imageFile, onUploadProgress)
          stagedUploadId = uploaded.uploadId
          sent = await sendSallamMessage({
            conversationId: activeChatId,
            text: safeText,
            kind: imageFile.type.startsWith('image/') ? 'IMAGE' : imageFile.type.startsWith('video/') ? 'VIDEO' : imageFile.type.startsWith('audio/') ? 'VOICE' : 'FILE',
            clientMessageId,
            uploadId: uploaded.uploadId,
            ...translation,
          })
          sentMessageId = sent.id
          attachment = sent.attachments
        } else {
          try {
            sent = await sendSallamMessageRealtime({
              conversationId: activeChatId,
              text: stickerPayload || safeText,
              clientMessageId,
              ...translation,
            })
          } catch {
            // HTTP uses the same idempotency key if the socket ack was lost.
            sent = await sendSallamMessage({
              conversationId: activeChatId,
              text: stickerPayload || safeText,
              kind: 'TEXT',
              clientMessageId,
              ...translation,
            })
          }
        }
        // Once the API acknowledges a message, it is committed on the server.
        // Later client-side bookkeeping must never delete that accepted message.
        serverAcceptedMessage = true
        sentMessageId = sent.id
        const existingEcho = get().messages[activeChatId]?.find((message) => message.id === sent.id)
        const pendingReceiptKey = `${activeChatId}:${sent.id}`
        const pendingReceipt = sallamPendingReceiptSnapshots.get(pendingReceiptKey)
        if (pendingReceipt) sallamPendingReceiptSnapshots.delete(pendingReceiptKey)
        const sentTranslation = sent as { originalText?: string | null; translatedFrom?: string | null; translatedTo?: string | null }
        const confirmedBase: Message = {
          ...optimisticMessage,
          ...(existingEcho || {}),
          id: sent.id,
          // Keep the author's source text locally; the translated copy remains metadata/text.
          text: stickerPayload ? '' : (sent.text ?? (attachment?.length ? '' : safeText)),
          ...(stickerPayload ? { stickerId } : {}),
          originalText: sentTranslation.originalText ?? (sent.text !== safeText ? safeText : null),
          translatedFrom: sentTranslation.translatedFrom ?? null,
          translatedTo: sentTranslation.translatedTo ?? null,
          attachments: attachment?.map((item) => ({ ...item, sizeBytes: Number(item.sizeBytes) })) ?? existingEcho?.attachments,
          ts: new Date(sent.createdAt),
          deliveryStatus: existingEcho?.deliveryStatus ?? 'SENT',
          read: existingEcho?.read ?? false,
        }
        // The acknowledgement already says whether the recipient's device got the message.
        const sentReceipts = (sent as { receipts?: SallamReceiptSnapshot['receipts'] }).receipts
        const confirmedMessage = pendingReceipt
          ? applySallamReceiptSnapshot(confirmedBase, pendingReceipt)
          : !existingEcho && Array.isArray(sentReceipts) && sentReceipts.length > 0
            ? applySallamReceiptSnapshot(confirmedBase, { messageId: sent.id, senderId: CURRENT_USER_ID, receipts: sentReceipts })
            : confirmedBase
        set((state) => ({
          messages: {
            ...state.messages,
            [activeChatId]: (state.messages[activeChatId] || [])
              .filter((message) => message.id !== optimisticId && message.id !== sent.id)
              .concat(confirmedMessage)
              .sort((a, b) => a.ts.getTime() - b.ts.getTime()),
          },
        }))
        if (localAttachment) URL.revokeObjectURL(localAttachment.blobUrl)
        const isEncryptedConversation = get().chats.find((chat) => chat.id === activeChatId)?.encryptionMode === 'E2EE'
      if (sendSession?.userId && !isEncryptedConversation) {
        writeSallamMessagesCache(sendSession.userId, activeChatId, get().messages[activeChatId] || [])
      }
        // The committed message and receipts are returned by POST; realtime events
        // update peer devices without a follow-up history/sync request.
      } catch (error) {
        if (sentMessageId && !serverAcceptedMessage) {
          await deleteSallamMessage(sentMessageId).catch((cleanupError) => {
            console.error('Failed to roll back incomplete SALLAM message:', cleanupError)
          })
        }
        if (stagedUploadId) {
          await discardSallamUpload(stagedUploadId).catch((cleanupError) => {
            console.error('Failed to clean up staged SALLAM upload:', cleanupError)
          })
        }
        set((state) => ({
          messages: {
            ...state.messages,
            [activeChatId]: serverAcceptedMessage && sentMessageId
              ? (state.messages[activeChatId] || []).map((message) => message.id === optimisticId
                ? { ...message, id: sentMessageId!, deliveryStatus: 'SENT' as const }
                : message)
              : localAttachment
                ? (state.messages[activeChatId] || []).map((message) => message.id === optimisticId
                  ? { ...message, deliveryStatus: 'FAILED' as const }
                  : message)
                : (state.messages[activeChatId] || []).filter((message) => message.id !== optimisticId),
          },
        }))
        throw error
      }
      return
    }

    const nowTs = new Date()

    const tn = getTinode()
    const topic = tn.getTopic(activeChatId)

    if (!topic) return
    if (!topic.isSubscribed()) {
      try {
        await topic.subscribe(
          topic.startMetaQuery()
            .withLaterDesc()
            .withLaterSub()
            .withLaterData(MESSAGES_PAGE)
            .build(),
        )
      } catch {
        return
      }
    }

    // Handle image upload
    if (imageFile) {
      try {
        const uploadResult = await uploadFile(imageFile)
        const imageContent = createImageDrafty(
          text,
          uploadResult.ref,
          imageFile.type,
          uploadResult.width,
          uploadResult.height
        )
        
        // Optimistic UI: add message immediately
        const optimisticMsg: Message = {
          id: `msg_${Date.now()}`,
          chatId: activeChatId,
          senderId: CURRENT_USER_ID,
          senderName: t('common.you'),
          text,
          imageUrl: getFileUrl(uploadResult.ref),
          ts: nowTs,
          read: false,
        }

        set((state) => {
          const chatMessages = state.messages[activeChatId] || []
          return {
            messages: { ...state.messages, [activeChatId]: [...chatMessages, optimisticMsg] },
            chats: state.chats.map((chat) =>
              chat.id === activeChatId
                ? { ...chat, lastMessage: toChatPreviewText(text) || '📷 ' + t('msg.kind.photo'), lastMessageTs: nowTs }
                : chat
            ),
          }
        })

        const draft = topic.createMessage('', false) as Record<string, unknown>
        draft.content = imageContent
        await topic.publishMessage(draft)
      } catch (err) {
        console.error('Image send failed:', err)
        // TODO: show error toast
      }
      return
    }

    // Handle sticker (TODO: implement sticker sending)
    if (stickerId) {
      const optimisticMsg: Message = {
        id: `msg_${Date.now()}`,
        chatId: activeChatId,
        senderId: CURRENT_USER_ID,
        senderName: t('common.you'),
        text: '',
        stickerId,
        ts: nowTs,
        read: false,
      }

      set((state) => {
        const chatMessages = state.messages[activeChatId] || []
        return {
          messages: { ...state.messages, [activeChatId]: [...chatMessages, optimisticMsg] },
          chats: state.chats.map((chat) =>
            chat.id === activeChatId
              ? { ...chat, lastMessage: '🙂 ' + t('msg.kind.sticker'), lastMessageTs: nowTs }
              : chat,
          ),
        }
      })

      try {
        // Keep the sticker identity in the message body as well as the Tinode
        // header: some legacy topic payloads drop custom head fields on delivery.
        const stickerDraft = topic.createMessage(encodeSallamStickerPayload(stickerId), false) as Record<string, unknown>
        const withStickerHead = {
          ...stickerDraft,
          head: {
            ...((stickerDraft.head as Record<string, unknown>) || {}),
            sticker: stickerId,
          },
        }
        await topic.publishMessage(withStickerHead)
      } catch (err) {
        console.error('Sticker message failed:', err)
      }
      return
    }

    // Handle plain text
    if (!safeText) return

    // Optimistic UI: add message immediately
    const optimisticMsg: Message = {
      id: `msg_${Date.now()}`,
      chatId: activeChatId,
      senderId: CURRENT_USER_ID,
      senderName: t('common.you'),
      text: safeText,
      ts: nowTs,
      read: false,
    }

    set((state) => {
      const chatMessages = state.messages[activeChatId] || []
      return {
        messages: { ...state.messages, [activeChatId]: [...chatMessages, optimisticMsg] },
        chats: state.chats.map((chat) =>
          chat.id === activeChatId
            ? { ...chat, lastMessage: toChatPreviewText(safeText), lastMessageTs: nowTs }
            : chat
        ),
      }
    })

    const plainDraft = topic.createMessage(safeText, false) as Record<string, unknown>
    if (draftyContent && typeof draftyContent === 'object') {
      plainDraft.content = draftyContent
    }
    await topic.publishMessage(plainDraft).catch(() => {
      // keep optimistic UI, avoid breaking UX on transient network errors
    })
  },

  addReaction: (messageId, emoji) => set((state) => {
    const { activeChatId, messages } = state
    if (!activeChatId) return state

    const updatedMessages = {
      ...messages,
      [activeChatId]: messages[activeChatId]?.map((msg) => {
        if (msg.id !== messageId) return msg
        const existingReactions = msg.reactions || []
        const alreadyExists = existingReactions.some((r) => r.emoji === emoji && r.userId === CURRENT_USER_ID)
        if (alreadyExists) return msg

        const nextReactions = [...existingReactions, { emoji, userId: CURRENT_USER_ID, userName: t('common.you') }]
        setCachedReactions(msg.id, nextReactions)
        return {
          ...msg,
          reactions: nextReactions,
        }
      }) || [],
    }

    return { messages: updatedMessages }
  }),

  removeReaction: (messageId, emoji) => set((state) => {
    const { activeChatId, messages } = state
    if (!activeChatId) return state

    const updatedMessages = {
      ...messages,
      [activeChatId]: messages[activeChatId]?.map((msg) => {
        if (msg.id !== messageId) return msg
        const nextReactions = msg.reactions?.filter(
          (r) => !(r.emoji === emoji && r.userId === CURRENT_USER_ID)
        ) || []
        setCachedReactions(msg.id, nextReactions)
        return {
          ...msg,
          reactions: nextReactions,
        }
      }) || [],
    }

    return { messages: updatedMessages }
  }),

  setShowEmojiPicker: (show) => set({ showEmojiPicker: show, showStickerPicker: false }),
  setShowStickerPicker: (show) => set({ showStickerPicker: show, showEmojiPicker: false }),
  setShowImagePicker: (show) => set({ showImagePicker: show }),
  setSelectedStickerPack: (packId) => set({ selectedStickerPack: packId }),
  setFullscreenImage: (url) => set({ fullscreenImage: url }),

  // Reply/Edit actions
  startReply: (messageId) => set({ replyToId: messageId }),
  startEdit: (messageId) => set({ editingMessageId: messageId }),

  editMessage: async (messageId, newText, draftyContent) => {
    const { activeChatId, messages, sallamConversationIds } = get()
    if (!activeChatId || !newText.trim()) return

    if (sallamConversationIds.includes(activeChatId)) {
      const msg = messages[activeChatId]?.find((m) => m.id === messageId)
      if (!msg || msg.deleted || msg.id.startsWith('pending:')) return
      const previousText = msg.text
      set((state) => ({
        messages: {
          ...state.messages,
          [activeChatId]: state.messages[activeChatId]?.map((m) =>
            m.id === messageId ? { ...m, text: newText.trim(), edited: true } : m
          ) || [],
        },
        editingMessageId: null,
      }))
      try {
        await editSallamMessage(messageId, newText.trim())
      } catch (error) {
        set((state) => ({
          messages: {
            ...state.messages,
            [activeChatId]: state.messages[activeChatId]?.map((m) =>
              m.id === messageId ? { ...m, text: previousText, edited: msg.edited } : m
            ) || [],
          },
          editingMessageId: messageId,
        }))
        throw error
      }
      return
    }

    const msg = messages[activeChatId]?.find((m) => m.id === messageId)
    if (!msg || !msg.seq) return

    const tn = getTinode()
    const topic = tn.getTopic(activeChatId)
    if (!topic || !topic.isSubscribed()) return

    // Update local state optimistically
    set((state) => ({
      messages: {
        ...state.messages,
        [activeChatId]: state.messages[activeChatId]?.map((m) =>
          m.id === messageId ? { ...m, text: newText.trim(), edited: true } : m
        ) || [],
      },
      editingMessageId: null,
    }))

    // Send edited message via Tinode (re-publish with same seq)
    try {
      const editedContent = topic.createMessage(newText.trim(), false) as Record<string, unknown>
      if (draftyContent && typeof draftyContent === 'object') {
        editedContent.content = draftyContent
      }
      await topic.publishMessage(editedContent)
    } catch (err) {
      console.error('Edit message failed:', err)
    }
  },

  reactSallamMessage: async (messageId, emoji) => {
    const { activeChatId, messages, sallamConversationIds } = get()
    if (!activeChatId || !sallamConversationIds.includes(activeChatId)) return
    const msg = messages[activeChatId]?.find((m) => m.id === messageId)
    if (!msg || msg.deleted || msg.id.startsWith('pending:')) return
    const previous = msg.reactions || []
    const mine = previous.find((reaction) => reaction.userId === CURRENT_USER_ID)
    const next = mine?.emoji === emoji ? null : emoji
    const others = previous.filter((reaction) => reaction.userId !== CURRENT_USER_ID)
    const apply = (reactions: Reaction[]) => {
      set((state) => ({
        messages: {
          ...state.messages,
          [activeChatId]: (state.messages[activeChatId] || []).map((m) => m.id === messageId ? { ...m, reactions } : m),
        },
      }))
      const session = readSallamSession()
      if (session?.userId) writeSallamMessagesCache(session.userId, activeChatId, get().messages[activeChatId] || [])
    }
    // Shown at once; taken back if the server refuses.
    apply(next ? [...others, { emoji: next, userId: CURRENT_USER_ID, userName: t('common.you') }] : others)
    try {
      await setSallamReaction(messageId, next)
    } catch (error) {
      apply(previous)
      console.warn('SALLAM reaction could not be saved:', error)
    }
  },

  hideSallamMessageForMe: async (messageId) => {
    const { activeChatId, messages, sallamConversationIds } = get()
    if (!activeChatId || !sallamConversationIds.includes(activeChatId)) return
    const msg = messages[activeChatId]?.find((m) => m.id === messageId)
    if (!msg || msg.id.startsWith('pending:')) return
    try {
      await hideSallamMessage(messageId)
    } catch (error) {
      console.warn('SALLAM message could not be hidden:', error)
      return
    }
    set((state) => {
      const rest = (state.messages[activeChatId] || []).filter((m) => m.id !== messageId)
      const last = rest[rest.length - 1]
      return {
        messages: { ...state.messages, [activeChatId]: rest },
        chats: state.chats.map((chat) => chat.id === activeChatId && last
          ? { ...chat, lastMessage: messageToPreview(last), lastMessageTs: last.ts }
          : chat),
      }
    })
    const session = readSallamSession()
    if (session?.userId) writeSallamMessagesCache(session.userId, activeChatId, get().messages[activeChatId] || [])
  },

  deleteMessage: async (messageId, hard = false) => {
    const { activeChatId, messages, sallamConversationIds } = get()
    if (!activeChatId) return

    if (sallamConversationIds.includes(activeChatId)) {
      const msg = messages[activeChatId]?.find((m) => m.id === messageId)
      if (!msg || msg.deleted || msg.id.startsWith('pending:')) return
      await deleteSallamMessage(messageId)
      set((state) => ({
        messages: {
          ...state.messages,
          [activeChatId]: state.messages[activeChatId]?.map((m) =>
            m.id === messageId ? { ...m, text: t('msg.deleted'), deleted: true, edited: false } : m
          ) || [],
        },
      }))
      return
    }

    const msg = messages[activeChatId]?.find((m) => m.id === messageId)
    if (!msg || !msg.seq) return

    const tn = getTinode()
    const topic = tn.getTopic(activeChatId)
    if (!topic || !topic.isSubscribed()) return

    // Optimistic update
    set((state) => ({
      messages: {
        ...state.messages,
        [activeChatId]: state.messages[activeChatId]?.filter((m) => m.id !== messageId) || [],
      },
    }))

    // Delete on server
    try {
      await topic.del([msg.seq], hard)
    } catch (err) {
      console.error('Delete message failed:', err)
      // Revert optimistic update (optional, could reload from server)
    }
  },

  replyToMessage: async (messageId, text, draftyContent) => {
    const { activeChatId, messages } = get()
    if (!activeChatId || !text.trim()) return

    const originalMsg = messages[activeChatId]?.find((m) => m.id === messageId)
    if (!originalMsg) return

    const nowTs = new Date()
    if (get().sallamConversationIds.includes(activeChatId)) {
      if (originalMsg.deleted) return
      const clientMessageId = crypto.randomUUID()
      const optimisticId = `pending:${clientMessageId}`
      const optimisticMsg: Message = {
        id: optimisticId,
        chatId: activeChatId,
        senderId: CURRENT_USER_ID,
        senderName: t('common.you'),
        text: text.trim(),
        ts: nowTs,
        read: false,
        replyTo: {
          id: originalMsg.id,
          seq: 0,
          senderName: originalMsg.senderName || t('common.user'),
          text: originalMsg.text.substring(0, 50) + (originalMsg.text.length > 50 ? '...' : ''),
        },
      }
      set((state) => ({
        messages: {
          ...state.messages,
          [activeChatId]: [...(state.messages[activeChatId] || []), optimisticMsg],
        },
        chats: state.chats.map((chat) => chat.id === activeChatId
          ? { ...chat, lastMessage: toChatPreviewText(text), lastMessageTs: nowTs }
          : chat),
        replyToId: null,
      }))
      try {
        const sent = await sendSallamMessage({
          conversationId: activeChatId,
          text: text.trim(),
          kind: 'TEXT',
          replyToId: originalMsg.id,
          clientMessageId,
        })
        set((state) => ({
          messages: {
            ...state.messages,
            [activeChatId]: (state.messages[activeChatId] || [])
              .filter((message) => message.id !== optimisticId && message.id !== sent.id)
              .concat({ ...optimisticMsg, id: sent.id, ts: new Date(sent.createdAt) })
              .sort((a, b) => a.ts.getTime() - b.ts.getTime()),
          },
        }))
      } catch (err) {
        set((state) => ({
          messages: {
            ...state.messages,
            [activeChatId]: (state.messages[activeChatId] || []).filter((message) => message.id !== optimisticId),
          },
        }))
        throw err
      }
      return
    }

    const tn = getTinode()
    const topic = tn.getTopic(activeChatId)
    if (!topic || !topic.isSubscribed()) return
    const content = topic.createMessage(text.trim(), false) as Record<string, unknown>
    if (draftyContent && typeof draftyContent === 'object') content.content = draftyContent
    const msgWithReply = {
      ...content,
      head: { ...((content.head as Record<string, unknown>) || {}), reply: messageId },
    }
    const optimisticMsg: Message = {
      id: `msg_${Date.now()}`,
      chatId: activeChatId,
      senderId: CURRENT_USER_ID,
      senderName: t('common.you'),
      text,
      ts: nowTs,
      read: false,
      replyTo: {
        seq: originalMsg.seq || 0,
        senderName: originalMsg.senderName || t('common.user'),
        text: originalMsg.text.substring(0, 50) + (originalMsg.text.length > 50 ? '...' : ''),
      },
    }
    set((state) => {
      const chatMessages = state.messages[activeChatId] || []
      return {
        messages: { ...state.messages, [activeChatId]: [...chatMessages, optimisticMsg] },
        chats: state.chats.map((chat) => chat.id === activeChatId
          ? { ...chat, lastMessage: toChatPreviewText(text), lastMessageTs: nowTs }
          : chat),
        replyToId: null,
      }
    })
    try {
      await topic.publishMessage(msgWithReply)
    } catch (err) {
      console.error('Reply message failed:', err)
    }
  },
}))



