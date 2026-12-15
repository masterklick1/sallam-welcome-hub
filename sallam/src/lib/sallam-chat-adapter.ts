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
    sallamGoNumber: peer?.sallamGoNumber,
    online: peer?.online ?? false,
    typing: peer?.typing ?? false,
    lastSeenText: peer?.lastSeenAt ? 'был(а) ' + new Date(peer.lastSeenAt).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : 'не в сети',
    description: peer?.bio || undefined,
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

export function mapSallamMessageToMessage(message: SallamMessage, currentUserId: string): Message {
  const isOwnMessage = message.senderId === currentUserId
  const recipientReceipts = (message.receipts || []).filter((receipt) => receipt.userId !== currentUserId);
  const deliveryStatus = recipientReceipts.length > 0 && recipientReceipts.every((receipt) => receipt.status === 'READ')
    ? 'READ'
    : recipientReceipts.length > 0 && recipientReceipts.every((receipt) => receipt.status === 'DELIVERED' || receipt.status === 'READ')
      ? 'DELIVERED'
      : 'SENT';
  return {
    id: message.id,
    chatId: message.conversationId,
    senderId: isOwnMessage ? 'usr_me' : message.senderId,
    senderName: isOwnMessage ? 'Вы' : (message.sender?.displayName || message.sender?.username || 'Пользователь'),
    text: message.deletedAt ? 'Сообщение удалено' : (message.text?.trim() || (message.attachments?.length ? '' : (message.kind === 'TEXT' ? '' : messageKindLabel(message.kind)))),
    edited: !!message.editedAt,
    deleted: !!message.deletedAt,
    attachments: message.deletedAt ? undefined : message.attachments?.map((attachment) => ({ ...attachment, sizeBytes: Number(attachment.sizeBytes) })),
    ts: new Date(message.createdAt),
    read: isOwnMessage && deliveryStatus === 'READ',
    deliveryStatus: isOwnMessage ? deliveryStatus : undefined,
    ...(message.replyTo && message.replyTo.conversationId === message.conversationId ? {
      replyTo: {
        id: message.replyTo.id,
        seq: 0,
        senderName: message.replyTo.sender?.displayName || message.replyTo.sender?.username || 'Пользователь',
        text: message.replyTo.deletedAt
          ? 'Сообщение удалено'
          : (message.replyTo.text?.trim() || messageKindLabel(message.replyTo.kind)),
      },
    } : {}),
  }
}
