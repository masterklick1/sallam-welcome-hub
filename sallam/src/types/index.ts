// ─── User ────────────────────────────────────────────────────────

export interface User {
  id: string
  name: string
  avatar?: string
  online?: boolean
  lastSeen?: Date
  bio?: string
  phone?: string
  sallamGoNumber?: string
  email?: string
}

// ─── Reactions ───────────────────────────────────────────────────

export type ReactionType = '❤️' | '👍' | '😂' | '😮' | '😢' | '🔥'

export interface Reaction {
  emoji: ReactionType
  userId: string
  userName: string
}

// ─── Message ─────────────────────────────────────────────────────

export interface Message {
  id: string
  chatId: string
  senderId: string
  senderName?: string
  text: string
  kind?: 'TEXT' | 'IMAGE' | 'VIDEO' | 'AUDIO' | 'VOICE' | 'FILE' | 'SYSTEM'
  originalText?: string | null
  translatedFrom?: string | null
  translatedTo?: string | null
  ts: Date
  read?: boolean
  deliveryStatus?: 'SENDING' | 'SENT' | 'DELIVERED' | 'READ' | 'FAILED'
  edited?: boolean
  deleted?: boolean
  isEncrypted?: boolean
  isForwarded?: boolean
  poll?: { id: string; question: string; options: Array<{ text: string; voter_count: number }>; isAnonymous: boolean; allowsMultipleAnswers: boolean; isClosed: boolean; totalVoterCount: number }
  inlineKeyboard?: Array<Array<{ text: string; callback_data?: string; url?: string }>>
  replyKeyboard?: { keyboard: string[][] } | null
  replyKeyboardResize?: boolean
  replyKeyboardOneTime?: boolean
  expiresAt?: Date | null
  // Reply
  replyTo?: {
    id?: string
    seq: number
    senderName: string
    text: string
  }
  // Image / media
  imageUrl?: string
  imageWidth?: number
  imageHeight?: number
  imageThumbnail?: string
  attachments?: Array<{ id: string; fileName: string; mimeType: string; sizeBytes: number; localUrl?: string }>
  // Sticker
  stickerId?: string
  // Reactions
  reactions?: Reaction[]
  // Tinode seq
  seq?: number
}

// ─── Chat ────────────────────────────────────────────────────────

export interface Chat {
  id: string
  botId?: string
  isBot?: boolean
  name: string
  login?: string
  phone?: string
  sallamGoNumber?: string
  avatar?: string
  lastMessage?: string
  lastMessageTs?: Date
  unread?: number
  online?: boolean
  isGroup?: boolean
  membersCount?: number
  pinned?: boolean
  muted?: boolean
  description?: string
  typing?: boolean
  lastSeenText?: string
  /** ISO time of the contact's last activity; shown in the reader's language. */
  lastSeenAt?: string
  /** The other person's account in a one-to-one chat. */
  peerId?: string
  presenceHidden?: boolean
  blockedByMe?: boolean
  encryptionMode?: 'PLAINTEXT' | 'E2EE'
  pinnedMessageId?: string | null
  /** Lifetime in seconds for newly sent messages; null means no expiry. */
  disappearAfterSeconds?: number | null
  pinnedMessage?: Message
  e2eeAcceptedByMe?: boolean
  e2eeConsentRequestedBy?: string
}

// ─── Group ────────────────────────────────────────────────────────

export interface GroupMember {
  userId: string
  name: string
  avatar?: string
  role: 'owner' | 'admin' | 'member'
  online?: boolean
}

export interface Group {
  id: string
  name: string
  description?: string
  avatar?: string
  owner: string
  members: GroupMember[]
  membersCount: number
  isPublic: boolean
}

// ─── Sticker ─────────────────────────────────────────────────────

export interface Sticker {
  id: string
  pack: string
  url: string
  emoji: string
}

export interface StickerPack {
  id: string
  name: string
  coverUrl: string
  stickers: Sticker[]
}
