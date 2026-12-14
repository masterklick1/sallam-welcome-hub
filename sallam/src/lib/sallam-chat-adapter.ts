import type { Chat, Message } from '@/types'
import type { SallamConversation, SallamMessage } from './sallam-api'

function messageKindLabel(kind: SallamMessage['kind']): string {
  switch (kind) {
    case 'IMAGE': return 'Фото'
    case 'VIDEO': return 'Видео'
    case 'AUDIO':
    case 'VOICE': return 'Голосовое сообщение'
    case 'FILE': return 'Файл'
    default: return 'Сообщение'
  }
}

/**
 * Convert an SALLAM conversation DTO to the view model currently consumed by
 * the chat list. Unknown server fields (online state, unread count, avatar URL)
 * are deliberately not fabricated.
 */
export function mapSallamConversationToChat(
  conversation: SallamConversation,
  currentUserId: string,
): Chat {
  const peer = conversation.type === 'DIRECT'
    ? conversation.members.find((member) => member.id !== currentUserId)
    : undefined

  const lastMessage = conversation.lastMessage
  const preview = lastMessage
    ? (lastMessage.text?.trim() || messageKindLabel(lastMessage.kind))
    : undefined

  return {
    id: conversation.id,
    name: conversation.type === 'GROUP'
      ? (conversation.title?.trim() || 'Группа')
      : (peer?.displayName || peer?.username || 'Пользователь'),
    login: peer?.username,
    description: peer?.bio || undefined,
    isGroup: conversation.type === 'GROUP',
    membersCount: conversation.type === 'GROUP' ? conversation.members.length : undefined,
    lastMessage: preview,
    lastMessageTs: lastMessage?.createdAt
      ? new Date(lastMessage.createdAt)
      : (conversation.lastMessageAt ? new Date(conversation.lastMessageAt) : undefined),
    unread: 0,
    online: false,
    pinned: false,
    muted: false,
  }
}

/**
 * Convert an SALLAM message DTO to the existing message view model.
 * Attachments are intentionally not turned into URLs: the current API exposes
 * storage keys, not a verified public/download URL.
 */
export function mapSallamMessageToMessage(
  message: SallamMessage,
): Message {
  return {
    id: message.id,
    chatId: message.conversationId,
    senderId: message.senderId,
    senderName: message.sender?.displayName || message.sender?.username || 'Пользователь',
    text: message.text?.trim() || (message.kind === 'TEXT' ? '' : messageKindLabel(message.kind)),
    ts: new Date(message.createdAt),
    read: message.receipts?.some((receipt) => receipt.status === 'READ') ?? false,
  }
}
