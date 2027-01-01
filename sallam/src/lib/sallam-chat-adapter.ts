import type { Chat, Message, Reaction, ReactionType } from '@/types'
import type { SallamConversation, SallamMessage } from './sallam-api'
import { t } from './i18n'
import { decodeSallamStickerPayload } from './sallam-sticker'

function formatCallSystemText(value: string | null | undefined): string {
  const match = value?.match(/^call:(AUDIO|VIDEO):(MISSED|REJECTED|CANCELLED|COMPLETED|FAILED):(\d+)$/i)
  if (!match) return value?.trim() || t('msg.kind.message')
  const mediaKey = match[1].toUpperCase() === 'VIDEO' ? 'call.system.video' : 'call.system.audio'
  const statusKeys = {
    MISSED: 'call.system.missed',
    REJECTED: 'call.system.rejected',
    CANCELLED: 'call.system.cancelled',
    COMPLETED: 'call.system.completed',
    FAILED: 'call.system.failed',
  } as const
  const statusKey = statusKeys[match[2].toUpperCase() as keyof typeof statusKeys]
  const seconds = Math.max(0, Number(match[3]) || 0)
  const duration = seconds > 0 ? `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}` : ''
  return [t(mediaKey), t(statusKey), duration].filter(Boolean).join(' · ')
}

function messageKindLabel(kind: SallamMessage['kind']): string {
  switch (kind) {
    case 'IMAGE': return t('msg.kind.photo')
    case 'VIDEO': return t('msg.kind.video')
    case 'AUDIO':
    case 'VOICE': return t('msg.kind.voice')
    case 'FILE': return t('msg.kind.file')
    default: return t('msg.kind.message')
  }
}

export function mapSallamConversationToChat(
  conversation: SallamConversation,
  currentUserId: string,
): Chat {
  const peer = conversation.type === 'DIRECT'
    ? conversation.members.find((member) => member.id !== currentUserId)
    : undefined
  const lastMessage = conversation.lastMessage
  const previewSticker = lastMessage ? decodeSallamStickerPayload(lastMessage.text) : null
  const preview = lastMessage
    ? (lastMessage.encryptionVersion ? t('msg.encrypted') : (previewSticker ? `🙂 ${t('msg.kind.sticker')}` : (lastMessage.kind === 'SYSTEM'
      ? formatCallSystemText(lastMessage.text)
      : (lastMessage.text?.trim() || messageKindLabel(lastMessage.kind)))))
    : undefined

  return {
    id: conversation.id,
    name: conversation.type === 'GROUP'
      ? (conversation.title?.trim() || t('common.group'))
      : (peer?.displayName || peer?.username || t('common.user')),
    login: peer?.username,
    ...(peer?.id ? { peerId: peer.id } : {}),
    sallamGoNumber: peer?.sallamGoNumber,
    online: peer?.online ?? false,
    presenceHidden: peer?.presenceHidden ?? false,
    blockedByMe: peer?.blockedByMe ?? false,
    encryptionMode: conversation.encryptionMode ?? 'PLAINTEXT',
    pinnedMessageId: conversation.pinnedMessageId ?? null,
    disappearAfterSeconds: conversation.disappearAfterSeconds ?? null,
    ...(conversation.pinnedMessage ? { pinnedMessage: {
      id: conversation.pinnedMessage.id,
      chatId: conversation.id,
      senderId: '',
      text: conversation.pinnedMessage.deletedAt ? t('msg.deleted') : (conversation.pinnedMessage.text?.trim() || ''),
      ts: new Date(conversation.pinnedMessage.createdAt),
      attachments: conversation.pinnedMessage.attachments?.map((item) => ({ ...item, sizeBytes: Number(item.sizeBytes) })),
    } } : {}),
    e2eeAcceptedByMe: conversation.e2eeAcceptedByMe ?? false,
    ...(conversation.e2eeConsentRequestedBy ? { e2eeConsentRequestedBy: conversation.e2eeConsentRequestedBy } : {}),
    typing: peer?.typing ?? false,
    ...(peer?.lastSeenAt ? { lastSeenAt: peer.lastSeenAt } : {}),
    description: conversation.type === 'GROUP' ? (conversation.description || undefined) : (peer?.bio || undefined),
    isGroup: conversation.type === 'GROUP',
    membersCount: conversation.type === 'GROUP' ? conversation.members.length : undefined,
    lastMessage: preview,
    lastMessageTs: lastMessage?.createdAt
      ? new Date(lastMessage.createdAt)
      : (conversation.lastMessageAt ? new Date(conversation.lastMessageAt) : undefined),
    pinned: false,
    muted: false,
  }
}

const SALLAM_REACTIONS = ['❤️', '👍', '😂', '😮', '😢', '🔥']

export function mapSallamReactions(reactions: Array<{ userId: string; emoji: string }>, currentUserId: string): Reaction[] {
  return reactions
    .filter((reaction) => SALLAM_REACTIONS.includes(reaction.emoji))
    .map((reaction) => ({
      emoji: reaction.emoji as ReactionType,
      userId: reaction.userId === currentUserId ? 'usr_me' : reaction.userId,
      userName: reaction.userId === currentUserId ? t('common.you') : '',
    }))
}

export function mapSallamMessageToMessage(message: SallamMessage, currentUserId: string): Message {
  const isOwnMessage = message.senderId === currentUserId
  const recipientReceipts = (message.receipts || []).filter((receipt) => receipt.userId !== currentUserId);
  const stickerId = decodeSallamStickerPayload(message.text)
  const deliveryStatus = recipientReceipts.length > 0 && recipientReceipts.every((receipt) => receipt.status === 'READ')
    ? 'READ'
    : recipientReceipts.length > 0 && recipientReceipts.every((receipt) => receipt.status === 'DELIVERED' || receipt.status === 'READ')
      ? 'DELIVERED'
      : 'SENT';
  return {
    id: message.id,
    chatId: message.conversationId,
    senderId: isOwnMessage ? 'usr_me' : message.senderId,
    senderName: isOwnMessage ? t('common.you') : (message.sender?.displayName || message.sender?.username || t('common.user')),
    kind: message.kind,
    ...(message.poll ? { poll: {
      id: message.poll.id,
      question: message.poll.question,
      options: Array.isArray(message.poll.options) ? message.poll.options.map((option, index) => ({
        text: typeof option.text === 'string' ? option.text : '',
        voter_count: Array.isArray(message.poll?.votes)
          ? message.poll.votes.filter((vote) => Array.isArray(vote.optionIds) && vote.optionIds.includes(index)).length
          : Number(option.voter_count) || 0,
      })) : [],
      isAnonymous: message.poll.isAnonymous,
      allowsMultipleAnswers: message.poll.allowsMultipleAnswers,
      isClosed: message.poll.isClosed,
      totalVoterCount: Array.isArray(message.poll.votes) ? message.poll.votes.length : 0,
    } } : {}),
    ...(!message.deletedAt && stickerId ? { stickerId } : {}),
    text: message.deletedAt
      ? t('msg.deleted')
      : message.encryptionVersion
        ? t('msg.encrypted')
        : stickerId
          ? ''
          : message.kind === 'SYSTEM'
            ? formatCallSystemText(message.text)
            : (message.text?.trim() || (message.attachments?.length ? '' : message.kind === 'TEXT' ? '' : messageKindLabel(message.kind))),
    isEncrypted: message.encryptionVersion != null,
    isForwarded: message.isForwarded === true,
    ...(message.reply_markup && 'inline_keyboard' in message.reply_markup ? { inlineKeyboard: message.reply_markup.inline_keyboard } : {}),
    ...(message.reply_markup && 'keyboard' in message.reply_markup ? { replyKeyboard: { keyboard: message.reply_markup.keyboard }, replyKeyboardResize: message.reply_markup.resize_keyboard, replyKeyboardOneTime: message.reply_markup.one_time_keyboard } : {}),
    ...(message.reply_markup && 'remove_keyboard' in message.reply_markup ? { replyKeyboard: null } : {}),
    edited: !!message.editedAt,
    deleted: !!message.deletedAt,
    attachments: message.deletedAt ? undefined : message.attachments?.map((attachment) => ({ ...attachment, sizeBytes: Number(attachment.sizeBytes) })),
    ts: new Date(message.createdAt),
    expiresAt: message.expiresAt ? new Date(message.expiresAt) : null,
    originalText: message.originalText ?? null,
    translatedFrom: message.translatedFrom ?? null,
    translatedTo: message.translatedTo ?? null,
    read: isOwnMessage && deliveryStatus === 'READ',
    deliveryStatus: isOwnMessage ? deliveryStatus : undefined,
    // Only replace reactions when the server sent them; other updates keep what is shown.
    ...(Array.isArray(message.reactions) ? {
      reactions: message.deletedAt ? [] : mapSallamReactions(message.reactions, currentUserId),
    } : {}),
    ...(message.replyTo && message.replyTo.conversationId === message.conversationId ? {
      replyTo: {
        id: message.replyTo.id,
        seq: 0,
        senderName: message.replyTo.sender?.displayName || message.replyTo.sender?.username || t('common.user'),
        text: message.replyTo.deletedAt
          ? t('msg.deleted')
          : (message.replyTo.text?.trim() || messageKindLabel(message.replyTo.kind)),
      },
    } : {}),
  }
}
