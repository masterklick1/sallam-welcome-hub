import { useRef, useEffect, useMemo, useState } from 'react'
import { formatLastSeen, useT } from '@/lib/i18n'
import { useUserSettingsStore } from '@/store/userSettingsStore'
import { useChatStore } from '@/store/chatStore'
import { isRealtimeConnected, watchSallamPresence } from '@/lib/sallam-realtime'
import { ArrowLeft, ChevronDown, ChevronUp, EyeOff, Forward, Lock, MoreVertical, Phone, Search, Share2, Timer, Trash2, Users, Video, X } from 'lucide-react'
import MessageBubble, { ReactionsBar, QUICK_REACTIONS } from './MessageBubble'
import MessageInput from './MessageInput'
import ChatProfileModal from './ChatProfileModal'
import GroupSettingsModal from './GroupSettingsModal'
import { blockSallamUser, downloadSallamAttachment, unblockSallamUser, setSallamDisappearing, type TranslationLanguage } from '@/lib/sallam-api'
import { appLock } from '@/lib/app-lock'
import { hiddenChats, useHiddenChatsState } from '@/lib/hidden-chats'
import { sallamCallManager } from '@/lib/sallam-call-manager'

const CURRENT_USER_ID = 'usr_me'

interface ChatScreenProps {
  isDesktop?: boolean
}

export default function ChatScreen({ isDesktop = false }: ChatScreenProps) {
  const { 
    activeChatId,
    chats,
    sallamConversationIds,
    loadSallamMessages,
    goBack, 
    messages, 
    addReaction, 
    removeReaction, 
    openGroupSettingsModal,
    deleteChat,
    startReply,
    startEdit,
    deleteMessage,
    reactSallamMessage,
    hideSallamMessageForMe,
    forwardMessage: forwardSallamMessage,
    pinSallamMessage,
    unpinSallamMessage,
    enableSallamConversationE2EE,
    disableSallamConversationE2EE,
    declineSallamConversationE2EE,
  } = useChatStore()
  const t = useT()
  const hiddenState = useHiddenChatsState()
  const [pinDialogOpen, setPinDialogOpen] = useState(false)
  const [newHiddenPin, setNewHiddenPin] = useState('')
  const [confirmHiddenPin, setConfirmHiddenPin] = useState('')
  const [pinError, setPinError] = useState('')
  const language = useUserSettingsStore((state) => state.language)
  const scrollRef = useRef<HTMLDivElement>(null)
  const chat = useChatStore((s) => s.chats.find((c) => c.id === activeChatId))
  const isSallamChat = !!activeChatId && sallamConversationIds.includes(activeChatId)

  // A hidden conversation must never remain visible after the protected area locks.
  useEffect(() => {
    if (activeChatId && hiddenState.ids.includes(activeChatId) && !hiddenState.unlocked) {
      goBack()
    }
  }, [activeChatId, goBack, hiddenState.ids, hiddenState.unlocked])

  // WebSocket carries complete messages. Keep HTTP sync only as a recovery path.
  useEffect(() => {
    if (!isSallamChat || !activeChatId) return
    let refreshId: number | null = null
    const sync = () => {
      if (document.visibilityState === 'visible' && !isRealtimeConnected()) void loadSallamMessages(activeChatId)
    }
    const updateFallbackPolling = () => {
      if (isRealtimeConnected()) {
        if (refreshId !== null) window.clearInterval(refreshId)
        refreshId = null
        sync()
      } else if (refreshId === null) {
        refreshId = window.setInterval(sync, 1500)
        sync()
      }
    }
    updateFallbackPolling()
    window.addEventListener('sallam-realtime-status', updateFallbackPolling)
    window.addEventListener('online', sync)
    window.addEventListener('focus', sync)
    document.addEventListener('visibilitychange', sync)
    return () => {
      if (refreshId !== null) window.clearInterval(refreshId)
      window.removeEventListener('sallam-realtime-status', updateFallbackPolling)
      window.removeEventListener('online', sync)
      window.removeEventListener('focus', sync)
      document.removeEventListener('visibilitychange', sync)
    }
  }, [activeChatId, isSallamChat, loadSallamMessages])

  const [searchOpen, setSearchOpen] = useState(false)
  const [showProfileModal, setShowProfileModal] = useState(false)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const [chatMenuOpen, setChatMenuOpen] = useState(false)
  const [disappearBusy, setDisappearBusy] = useState(false)
  const [blockBusy, setBlockBusy] = useState(false)
  const [blockFeedback, setBlockFeedback] = useState('')
  const [disappearFeedback, setDisappearFeedback] = useState('')
  const [disappearFeedbackIsError, setDisappearFeedbackIsError] = useState(false)
  const [e2eeBusy, setE2eeBusy] = useState(false)
  const [e2eeFeedback, setE2eeFeedback] = useState('')
  // The first participant initially sees "waiting for the other person".
  // When realtime later changes the conversation to E2EE, clear that stale
  // action result so it cannot contradict the authoritative chat status.
  useEffect(() => {
    setE2eeFeedback('')
  }, [chat?.encryptionMode, activeChatId])
  const appLanguage = useUserSettingsStore((state) => state.language) as string
  const supportedTranslationLanguages: TranslationLanguage[] = ['ru', 'en', 'uz', 'kk', 'ar', 'tr', 'zh', 'de', 'fr', 'es']
  const defaultSourceLanguage: TranslationLanguage = supportedTranslationLanguages.includes(appLanguage as TranslationLanguage) ? appLanguage as TranslationLanguage : 'ru'
  const [translationPrefs, setTranslationPrefs] = useState<{ enabled: boolean; sourceLanguage: TranslationLanguage; targetLanguage: TranslationLanguage }>({ enabled: false, sourceLanguage: 'ru', targetLanguage: 'en' })
  useEffect(() => {
    if (!activeChatId) return
    const defaultTargetLanguage: TranslationLanguage = defaultSourceLanguage === 'en' ? 'ru' : 'en'
    try {
      const all = JSON.parse(localStorage.getItem('sallam.translation.preferences.v1') || '{}') as Record<string, { enabled?: boolean; sourceLanguage?: TranslationLanguage; targetLanguage?: TranslationLanguage }>
      const saved = all[activeChatId]
      const sourceLanguage = saved?.sourceLanguage || defaultSourceLanguage
      setTranslationPrefs({ enabled: !!saved?.enabled, sourceLanguage, targetLanguage: saved?.targetLanguage || (sourceLanguage === 'en' ? 'ru' : 'en') })
    } catch { setTranslationPrefs({ enabled: false, sourceLanguage: defaultSourceLanguage, targetLanguage: defaultTargetLanguage }) }
  }, [activeChatId, defaultSourceLanguage])
  const saveTranslationPrefs = (next: { enabled: boolean; sourceLanguage: TranslationLanguage; targetLanguage: TranslationLanguage }) => {
    setTranslationPrefs(next)
    try {
      const all = JSON.parse(localStorage.getItem('sallam.translation.preferences.v1') || '{}') as Record<string, unknown>
      all[activeChatId || ''] = next
      localStorage.setItem('sallam.translation.preferences.v1', JSON.stringify(all))
    } catch { /* Keep the current UI state if storage is unavailable. */ }
  }
  const [searchQuery, setSearchQuery] = useState('')
  const [currentMatchIndex, setCurrentMatchIndex] = useState(0)
  const [contextMenu, setContextMenu] = useState<{ messageId: string; x: number; y: number } | null>(null)
  const [forwardMessageId, setForwardMessageId] = useState<string | null>(null)
  const [forwardBusy, setForwardBusy] = useState(false)
  const [selectedForwardChatIds, setSelectedForwardChatIds] = useState<string[]>([])
  const [forwardSearchQuery, setForwardSearchQuery] = useState('')
  const [highlightedMessageId, setHighlightedMessageId] = useState<string | null>(null)
  const forwardTargets = chats.filter((item) => sallamConversationIds.includes(item.id) && item.id !== activeChatId && item.name.toLowerCase().includes(forwardSearchQuery.trim().toLowerCase()))
  const menuMessage = contextMenu && activeChatId
    ? messages[activeChatId]?.find((m) => m.id === contextMenu.messageId)
    : undefined
  const menuOwn = menuMessage?.senderId === CURRENT_USER_ID
  // In SALLAM chats only your own messages can be changed, and only text can be edited.
  const menuCanEdit = !isSallamChat || (menuOwn && !menuMessage?.attachments?.length && !menuMessage?.isEncrypted && chat?.encryptionMode !== 'E2EE')
  const menuCanDelete = !isSallamChat || menuOwn

  const shareMessage = async (message: typeof menuMessage) => {
    if (!message) return
    const text = message.originalText || message.text || ''
    try {
      if (message.attachments?.length) {
        const files = await Promise.all(message.attachments.map(async (attachment) => {
          const blob = await downloadSallamAttachment(attachment.id)
          return new File([blob], attachment.fileName || 'attachment', { type: attachment.mimeType || blob.type || 'application/octet-stream' })
        }))
        if (navigator.canShare?.({ files }) && navigator.share) await navigator.share({ files, title: files.length === 1 ? files[0].name : 'SALLAM' })
        else {
          for (const file of files) {
            const url = URL.createObjectURL(file)
            const link = document.createElement('a')
            link.href = url
            link.download = file.name
            link.click()
            URL.revokeObjectURL(url)
          }
        }
      } else if (text) {
        if (navigator.share) await navigator.share({ text })
        else if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(text)
      }
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') return
      console.error('SALLAM share failed:', error)
      window.alert('Не удалось поделиться сообщением.')
    } finally {
      setContextMenu(null)
    }
  }

  const forwardMessage = () => {
    const source = messages[activeChatId || '']?.find((item) => item.id === forwardMessageId)
    if (!source || !activeChatId || !selectedForwardChatIds.length) return
    if (source.isEncrypted && source.text === t('msg.encrypted')) { window.alert('Сначала дождитесь расшифровки сообщения на этом устройстве.'); return }
    if (source.isEncrypted && !window.confirm('Переслать расшифрованный текст в обычные чаты? В целевых чатах сообщение будет обычным, не E2EE.')) return
    const targets = [...selectedForwardChatIds]
    const sourceId = source.id
    setForwardMessageId(null)
    setSelectedForwardChatIds([])
    setForwardSearchQuery('')
    setContextMenu(null)
    setForwardBusy(false)
    void forwardSallamMessage(targets, sourceId).catch((error) => {
      console.error('SALLAM forward failed:', error)
      window.alert(error instanceof Error ? error.message : 'Не удалось переслать сообщение.')
    })
  }

  const scrollToPinnedMessage = (messageId: string) => {
    const scroll = () => {
      const element = document.getElementById(`msg-${messageId}`)
      if (!element) return false
      element.scrollIntoView({ behavior: 'smooth', block: 'center' })
      setHighlightedMessageId(messageId)
      window.setTimeout(() => setHighlightedMessageId((current) => current === messageId ? null : current), 1500)
      return true
    }
    if (!scroll()) void loadSallamMessages(activeChatId || '').then(() => window.setTimeout(scroll, 120))
  }

  // Ask for the other person's online state when the chat opens, and keep asking
  // while it stays open so the server keeps sending changes.
  useEffect(() => {
    if (!isSallamChat || !activeChatId) return
    const watch = () => { if (isRealtimeConnected()) void watchSallamPresence(activeChatId) }
    watch()
    const timer = window.setInterval(watch, 60000)
    window.addEventListener('sallam-realtime-status', watch)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('sallam-realtime-status', watch)
    }
  }, [activeChatId, isSallamChat])

  // Scroll to bottom on new messages
  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' })
  }, [messages[activeChatId || '']?.length])

  const chatMessages = useMemo(
    () => messages[activeChatId || ''] || [],
    [messages, activeChatId]
  )
  const pinnedMessage = chat?.pinnedMessageId ? (chatMessages.find((message) => message.id === chat.pinnedMessageId) || chat.pinnedMessage) : undefined
  // Keep the complete chronological conversation visible while search only indexes matches.
  const visibleMessages = useMemo(
    () => [...chatMessages]
      .filter((message) => !message.expiresAt || message.expiresAt.getTime() > Date.now())
      .sort((a, b) => a.ts.getTime() - b.ts.getTime()),
    [chatMessages]
  )
  const matchedMessageIds = useMemo(() => {
    const query = searchQuery.trim().toLowerCase()
    if (!query) return []
    return visibleMessages.filter((message) => (message.text || '').toLowerCase().includes(query)).map((message) => message.id)
  }, [visibleMessages, searchQuery])

  const goToMatch = (direction: -1 | 1) => {
    if (!matchedMessageIds.length) return
    setCurrentMatchIndex((index) => (index + direction + matchedMessageIds.length) % matchedMessageIds.length)
  }
  const closeSearch = () => {
    setSearchOpen(false)
    setSearchQuery('')
    setCurrentMatchIndex(0)
    setHighlightedMessageId(null)
  }

  useEffect(() => {
    if (!searchOpen || !matchedMessageIds.length) {
      setHighlightedMessageId(null)
      return
    }
    const targetId = matchedMessageIds[Math.min(currentMatchIndex, matchedMessageIds.length - 1)]
    if (!targetId) return
    document.getElementById(`msg-${targetId}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    setHighlightedMessageId(targetId)
    const timeout = window.setTimeout(() => setHighlightedMessageId((current) => current === targetId ? null : current), 1600)
    return () => window.clearTimeout(timeout)
  }, [searchOpen, matchedMessageIds, currentMatchIndex])

  const formatDayLabel = (date: Date) => {
    const day = new Date(date.getFullYear(), date.getMonth(), date.getDate())
    const now = new Date()
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
    const yesterday = new Date(today)
    yesterday.setDate(today.getDate() - 1)

    if (day.getTime() === today.getTime()) return t('common.today')
    if (day.getTime() === yesterday.getTime()) return t('common.yesterday')
    return date.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' })
  }

  if (!activeChatId) return null

  if (!chat) {
    return (
      <div className="flex flex-col h-full sgo-screen">
        <header className="sgo-chat-open-header flex items-center gap-3 px-3 pt-4 safe-top pb-3 glass-strong dark:glass-strong-dark z-10">
          {!isDesktop && (
            <button
              onClick={goBack}
              className="w-10 h-10 rounded-full flex items-center justify-center hover:bg-black/5 dark:hover:bg-white/5 transition-all tap-target"
              aria-label={t('chat.backToList')}
            >
              <ArrowLeft size={22} className="text-gray-700 dark:text-gray-300" />
            </button>
          )}
          <div className="font-semibold text-[16px] text-gray-900 dark:text-gray-100">SALLAM</div>
        </header>
        <div className="flex-1 flex flex-col items-center justify-center px-6 text-center">
          <p className="text-sm text-gray-600 dark:text-gray-300">{t('chat.updating')}</p>
          <button
            onClick={goBack}
            className="mt-4 rounded-full bg-brand px-5 py-2 text-sm font-semibold text-white"
          >
            {t('chat.returnToChats')}
          </button>
        </div>
      </div>
    )
  }

  const initials = chat.name
    .split(' ')
    .map((w) => w[0])
    .join('')
    .toUpperCase()
    .slice(0, 2)

  const avatarColor = `hsl(${(chat.id.charCodeAt(2) * 37) % 360}, 50%, 55%)`

  return (
    <div className="flex flex-col h-full sgo-screen">
      {/* Header */}
      <header className="flex items-center gap-3 px-3 pt-4 safe-top pb-3 glass-strong dark:glass-strong-dark z-10">
        {!isDesktop && (
          <button
            onClick={goBack}
            className="w-10 h-10 rounded-full flex items-center justify-center hover:bg-black/5 dark:hover:bg-white/5 transition-all tap-target"
            aria-label={t('chat.backToList')}
          >
            <ArrowLeft size={22} className="text-gray-700 dark:text-gray-300" />
          </button>
        )}

        <button type="button" onClick={() => setShowProfileModal(true)} aria-label={t('chat.profile.open')} className="flex flex-1 min-w-0 items-center gap-3 rounded-xl text-left transition-opacity hover:opacity-80">
          <span className="flex h-10 w-10 flex-shrink-0 items-center justify-center overflow-hidden rounded-full text-sm font-semibold text-white" style={{ background: chat.avatar ? undefined : avatarColor }}>
            {chat.avatar ? <img src={chat.avatar} alt="" className="h-full w-full object-cover" /> : initials}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[16px] font-semibold text-gray-900 dark:text-gray-100">{chat.name}</span>
            <span className="sgo-chat-presence block max-w-full overflow-x-auto whitespace-nowrap text-[12px] text-gray-500 dark:text-gray-400" title={chat.typing ? t('chat.typing') : chat.presenceHidden ? t('chat.lastSeenRecently') : chat.online ? t('chat.online') : chat.isGroup ? t('chat.members', { n: chat.membersCount ?? 0 }) : chat.lastSeenAt ? formatLastSeen(language, chat.lastSeenAt) : (chat.lastSeenText || t('chat.offline'))}>
              {chat.typing ? <span className="sgo-chat-typing font-medium text-brand">{t('chat.typing')}</span>
                : chat.presenceHidden ? <span>{t('chat.lastSeenRecently')}</span>
                : chat.online ? <span className="sgo-chat-online text-online">{t('chat.online')}</span>
                : chat.isGroup ? <span className="sgo-chat-members inline-flex items-center gap-1"><Users size={11} />{t('chat.members', { n: chat.membersCount ?? 0 })}</span>
                : chat.lastSeenAt ? formatLastSeen(language, chat.lastSeenAt) : (chat.lastSeenText || t('chat.offline'))}
            </span>
          </span>
        </button>

        {isSallamChat && !chat.isGroup && (
          <>
            <button
              type="button"
              onClick={() => { void sallamCallManager.startCall(activeChatId, 'audio', chat.name).catch((error) => window.alert(error instanceof Error ? error.message : 'Не удалось начать аудиозвонок.')) }}
              className="w-10 h-10 rounded-full flex items-center justify-center bg-white/70 dark:bg-surface-variant-dark/60 hover:bg-white dark:hover:bg-surface-dark transition-all duration-200 tap-target shadow-sm"
              aria-label={t("call.audioButton")}
              title={t("call.audioButton")}
            >
              <Phone size={19} className="text-gray-700 dark:text-gray-300" />
            </button>
            <button
              type="button"
              onClick={() => { void sallamCallManager.startCall(activeChatId, 'video', chat.name).catch((error) => window.alert(error instanceof Error ? error.message : 'Не удалось начать видеозвонок.')) }}
              className="w-10 h-10 rounded-full flex items-center justify-center bg-white/70 dark:bg-surface-variant-dark/60 hover:bg-white dark:hover:bg-surface-dark transition-all duration-200 tap-target shadow-sm"
              aria-label={t("call.videoButton")}
              title={t("call.videoButton")}
            >
              <Video size={19} className="text-gray-700 dark:text-gray-300" />
            </button>
          </>
        )}
        <button
          onClick={() => searchOpen ? closeSearch() : setSearchOpen(true)}
          className="w-10 h-10 rounded-full flex items-center justify-center bg-white/70 dark:bg-surface-variant-dark/60 hover:bg-white dark:hover:bg-surface-dark transition-all duration-200 tap-target shadow-sm"
          aria-label={t('common.search')}
        >
          <Search size={20} className="text-gray-700 dark:text-gray-300" />
        </button>
        {!isSallamChat && (
          <button
            onClick={() => {
              if (window.confirm(t('chat.deleteConfirm', { name: chat.name }))) {
                void deleteChat(chat.id)
              }
            }}
            className="w-10 h-10 rounded-full flex items-center justify-center bg-white/70 dark:bg-surface-variant-dark/60 hover:bg-white dark:hover:bg-surface-dark transition-all duration-200 tap-target shadow-sm"
            title={t('chat.delete')}
          >
            <Trash2 size={20} className="text-red-500" />
          </button>
        )}
        <button
          onClick={() => setChatMenuOpen((open) => !open)}
          className="w-10 h-10 rounded-full flex items-center justify-center bg-white/70 dark:bg-surface-variant-dark/60 hover:bg-white dark:hover:bg-surface-dark transition-all duration-200 tap-target shadow-sm"
          aria-label={t('chat.actions')}
        >
          <MoreVertical size={20} className="text-gray-700 dark:text-gray-300" />
        </button>
      </header>

      {isSallamChat && !chat.isGroup && (chat.disappearAfterSeconds ?? 0) > 0 && (
        <div
          role="status"
          aria-live="polite"
          className="mx-3 mt-2 flex items-start gap-2 rounded-xl border border-brand/20 bg-brand/5 px-3 py-2.5 text-brand dark:bg-brand/10"
        >
          <Timer size={17} className="mt-0.5 shrink-0" />
          <div className="min-w-0">
            <p className="text-sm font-semibold">
              {t('disappear.on', {
                time: t(chat.disappearAfterSeconds === 86400 ? 'disappear.day' : 'disappear.week'),
              })}
            </p>
            <p className="mt-0.5 text-xs text-gray-600 dark:text-gray-300">{t('disappear.note')}</p>
          </div>
        </div>
      )}

      {isSallamChat && chat?.pinnedMessageId && (
        <div className="sgo-pinned-message mx-2 my-1 flex items-center justify-between gap-3 rounded-xl border border-white/20 bg-white/70 px-3 py-1.5 shadow-sm backdrop-blur-md dark:border-white/10 dark:bg-black/50">
          <button type="button" onClick={() => scrollToPinnedMessage(chat.pinnedMessageId!)} className="flex min-w-0 flex-1 items-center gap-2 text-left">
            <span className="text-sm text-brand">📌</span>
            <span className="min-w-0 flex-1"><span className="block text-[11px] font-semibold text-brand">Закреплённое сообщение</span><span className="block truncate text-[12px] text-gray-700 dark:text-gray-200">{pinnedMessage?.text || (pinnedMessage?.attachments?.[0]?.mimeType.startsWith('audio/') ? '🎤 Голосовое сообщение' : pinnedMessage?.attachments?.[0]?.fileName || 'Сообщение')}</span></span>
          </button>
          <button type="button" onClick={() => { void unpinSallamMessage().catch((error) => window.alert(error instanceof Error ? error.message : 'Не удалось открепить сообщение.')) }} className="rounded-full p-1 text-gray-400 hover:bg-black/5 hover:text-gray-600 dark:hover:bg-white/10" title="Открепить" aria-label="Открепить"><X size={15} /></button>
        </div>
      )}

      {isSallamChat && !chat?.isGroup && chat?.e2eeConsentRequestedBy && chat.encryptionMode !== 'E2EE' && (
        <div className="mx-3 mt-2 flex flex-wrap items-center gap-2 rounded-2xl border border-emerald-500/25 bg-emerald-500/10 px-3 py-3 text-sm">
          <Lock size={16} className="shrink-0 text-emerald-600" />
          <span className="min-w-0 flex-1 text-gray-800 dark:text-gray-100">{t('chat.e2ee.consentRequested')}</span>
          <button
            disabled={e2eeBusy}
            onClick={() => {
              if (!chat?.id) return
              setE2eeBusy(true)
              setE2eeFeedback('')
              void enableSallamConversationE2EE(chat.id).then((result) => {
                setE2eeFeedback(result.enabled
                  ? t('chat.e2ee.enabled')
                  : result.missingDeviceCount > 0
                    ? t('chat.e2ee.devices')
                    : t('chat.e2ee.waiting'))
              }).catch((error) => {
                console.warn('Could not accept SALLAM E2EE request:', error)
                setE2eeFeedback(error instanceof Error ? error.message : t('chat.e2ee.failed'))
              }).finally(() => setE2eeBusy(false))
            }}
            className="rounded-xl bg-emerald-600 px-3 py-2 font-semibold text-white disabled:opacity-50"
          >{e2eeBusy ? t('common.loading') : t('chat.e2ee.accept')}</button>
          <button
            disabled={e2eeBusy}
            onClick={() => {
              if (!chat?.id) return
              setE2eeBusy(true)
              void declineSallamConversationE2EE(chat.id).then(() => setE2eeFeedback(t('chat.e2ee.declined')))
                .catch((error) => setE2eeFeedback(error instanceof Error ? error.message : t('chat.e2ee.failed')))
                .finally(() => setE2eeBusy(false))
            }}
            className="rounded-xl px-3 py-2 font-medium text-gray-600 hover:bg-black/5 dark:text-gray-300 dark:hover:bg-white/10 disabled:opacity-50"
          >{t('chat.e2ee.decline')}</button>
        </div>
      )}

      {chatMenuOpen && (
        <div className="absolute right-3 top-[68px] z-40 min-w-[240px] rounded-2xl border border-white/15 bg-white/95 p-2 shadow-2xl backdrop-blur-xl dark:bg-surface-dark/95">
          {isSallamChat && !chat?.isGroup && <>
            <div className="px-3 py-2">
              <div className="flex items-center gap-2 text-sm font-semibold text-gray-800 dark:text-gray-100">
                <Lock size={15} className={chat?.encryptionMode === 'E2EE' ? 'text-emerald-500' : 'text-gray-500'} />
                {chat?.encryptionMode === 'E2EE' ? t('chat.e2ee.enabled') : (chat?.e2eeAcceptedByMe ? t('chat.e2ee.waiting') : t('chat.e2ee.enable'))}
              </div>
              {chat?.encryptionMode === 'E2EE' && (
                <button
                  disabled={e2eeBusy}
                  onClick={() => {
                    if (!chat?.id) return
                    const confirmed = window.confirm(t('chat.e2ee.disableConfirm'))
                    if (!confirmed) return
                    setE2eeBusy(true)
                    setE2eeFeedback('')
                    void disableSallamConversationE2EE(chat.id).then(() => {
                      setE2eeFeedback(t('chat.e2ee.disable'))
                    }).catch((error) => {
                      console.warn('Could not disable SALLAM E2EE:', error)
                      setE2eeFeedback(error instanceof Error ? error.message : t('chat.e2ee.disableFailed'))
                    }).finally(() => setE2eeBusy(false))
                  }}
                  className="mt-2 block w-full rounded-xl bg-amber-500/10 px-3 py-2 text-left text-sm font-medium text-amber-700 hover:bg-amber-500/15 disabled:opacity-50 dark:text-amber-300"
                >
                  {e2eeBusy ? t('common.loading') : t('chat.e2ee.disable')}
                </button>
              )}
              {chat?.encryptionMode !== 'E2EE' && (
                <button
                  disabled={e2eeBusy}
                  onClick={() => {
                    if (!chat?.id) return
                    setE2eeBusy(true)
                    setE2eeFeedback('')
                    void enableSallamConversationE2EE(chat.id).then((result) => {
                      setE2eeFeedback(result.enabled
                        ? t('chat.e2ee.enabled')
                        : result.missingDeviceCount > 0
                          ? t('chat.e2ee.devices')
                          : t('chat.e2ee.waiting'))
                    }).catch((error) => {
                      console.warn('Could not enable SALLAM end-to-end encryption:', error)
                      setE2eeFeedback(error instanceof Error ? error.message : t('chat.e2ee.failed'))
                    }).finally(() => setE2eeBusy(false))
                  }}
                  className="mt-2 block w-full rounded-xl bg-black/5 px-3 py-2 text-left text-sm font-medium hover:bg-black/10 disabled:opacity-50 dark:bg-white/10 dark:hover:bg-white/15"
                >
                  {e2eeBusy ? t('common.loading') : t('chat.e2ee.enable')}
                </button>
              )}
              {chat?.encryptionMode !== 'E2EE' && e2eeFeedback && <p className="mt-2 text-xs text-gray-500">{e2eeFeedback}</p>}
            </div>
            <div className="my-1 border-t border-black/10 dark:border-white/10" />
          </>}
          {isSallamChat && chat?.encryptionMode !== 'E2EE' && <>
            <p className="px-3 py-2 text-xs font-semibold uppercase tracking-wide text-gray-500">{t('translation.auto')}</p>
            <button onClick={() => saveTranslationPrefs({ ...translationPrefs, enabled: !translationPrefs.enabled })} className="block w-full rounded-xl px-3 py-2 text-left text-sm hover:bg-black/5 dark:hover:bg-white/10">{translationPrefs.enabled ? t('translation.autoOn') : t('translation.autoOff')}</button>
            <label className="block px-3 py-2 text-xs text-gray-500">{t('translation.sourceLanguage')}
              <select value={translationPrefs.sourceLanguage} onChange={(event) => saveTranslationPrefs({ ...translationPrefs, sourceLanguage: event.target.value as TranslationLanguage })} className="mt-1 block w-full rounded-lg border border-black/10 bg-transparent px-2 py-2 text-sm text-gray-900 dark:text-gray-100">
                {supportedTranslationLanguages.map((value) => <option key={value} value={value}>{value.toUpperCase()}</option>)}
              </select>
            </label>
            <label className="block px-3 py-2 text-xs text-gray-500">{t('translation.recipientLanguage')}
              <select value={translationPrefs.targetLanguage} onChange={(event) => saveTranslationPrefs({ ...translationPrefs, targetLanguage: event.target.value as TranslationLanguage })} className="mt-1 block w-full rounded-lg border border-black/10 bg-transparent px-2 py-2 text-sm text-gray-900 dark:text-gray-100">
                {supportedTranslationLanguages.map((value) => <option key={value} value={value}>{value.toUpperCase()}</option>)}
              </select>
            </label>
            <div className="my-1 border-t border-black/10 dark:border-white/10" />
          </>}
          {isSallamChat && !chat.isGroup && chat.peerId && <>
            <p className="px-3 py-2 text-xs font-semibold uppercase tracking-wide text-gray-500">{t('disappear.title')}</p>
            {([{ value: null, key: 'disappear.off' }, { value: 86400, key: 'disappear.day' }, { value: 604800, key: 'disappear.week' }] as const).map((option) => {
              const selected = (chat.disappearAfterSeconds ?? null) === option.value
              return (
                <button
                  key={option.key}
                  type="button"
                  disabled={disappearBusy}
                  aria-pressed={selected}
                  onClick={() => {
                    setDisappearBusy(true)
                    setDisappearFeedback('')
                    setDisappearFeedbackIsError(false)
                    void setSallamDisappearing(chat.id, option.value)
                      .then((updated) => {
                        useChatStore.setState((state) => ({
                          chats: state.chats.map((item) => item.id === chat.id
                            ? { ...item, disappearAfterSeconds: updated.disappearAfterSeconds }
                            : item),
                        }))
                        setDisappearFeedback(t(option.key))
                      })
                      .catch((error) => {
                        console.warn('Could not update disappearing timer:', error)
                        setDisappearFeedbackIsError(true)
                        setDisappearFeedback(error instanceof Error ? error.message : 'Could not save disappearing-message setting.')
                      })
                      .finally(() => setDisappearBusy(false))
                  }}
                  className={`block w-full rounded-xl px-3 py-2 text-left text-sm hover:bg-black/5 dark:hover:bg-white/10 disabled:opacity-50 ${selected ? 'bg-brand/10 font-semibold text-brand dark:bg-brand/20' : ''}`}
                >
                  <span className="flex items-center justify-between gap-3">
                    <span>{t(option.key)}</span>
                    {selected && <span aria-hidden="true">✓</span>}
                  </span>
                </button>
              )
            })}
            {disappearFeedback && (
              <p role={disappearFeedbackIsError ? "alert" : "status"} aria-live={disappearFeedbackIsError ? "assertive" : "polite"} className={`px-3 py-2 text-xs ${disappearFeedbackIsError ? "text-red-600 dark:text-red-400" : "text-gray-600 dark:text-gray-300"}`}>
                {disappearFeedback}
              </p>
            )}
            <div className="my-1 border-t border-black/10 dark:border-white/10" />
            <button type="button" disabled={blockBusy} onClick={() => {
              if (!chat.peerId || blockBusy) return
              if (!chat.blockedByMe && !window.confirm(t('privacy.blockConfirm', { name: chat.name }))) return
              setBlockBusy(true)
              setBlockFeedback('')
              const wasBlocked = !!chat.blockedByMe
              void (wasBlocked ? unblockSallamUser(chat.peerId) : blockSallamUser(chat.peerId))
                .then(() => {
                  useChatStore.setState((state) => ({ chats: state.chats.map((item) => item.id === chat.id ? { ...item, blockedByMe: !wasBlocked } : item) }))
                  setBlockFeedback('')
                })
                .catch((error) => {
                  console.warn('Could not update block:', error)
                  setBlockFeedback(error instanceof Error ? error.message : 'Не удалось изменить блокировку.')
                })
                .finally(() => setBlockBusy(false))
              setChatMenuOpen(false)
            }} className="block w-full rounded-xl px-3 py-2 text-left text-sm text-red-500 hover:bg-red-500/10 disabled:opacity-50">{blockBusy ? t('common.loading') : t(chat.blockedByMe ? 'privacy.unblock' : 'privacy.block')}</button>
          </>}
          {chat.isGroup && <button onClick={() => { openGroupSettingsModal(chat.id); setChatMenuOpen(false) }} className="block w-full rounded-xl px-3 py-2 text-left text-sm">{t('chat.groupSettings')}</button>}
          <div className="my-1 border-t border-black/10 dark:border-white/10" />
          {hiddenChats.isChatHidden(chat.id) ? (
            hiddenState.unlocked && <button onClick={() => {
              hiddenChats.unhideChat(chat.id)
              setChatMenuOpen(false)
            }} className="block w-full rounded-xl px-3 py-2 text-left text-sm hover:bg-black/5 dark:hover:bg-white/10"><Lock size={15} className="mr-2 inline" />{t('hiddenChats.unhide')}</button>
          ) : (
            <button onClick={async () => {
              setChatMenuOpen(false)
              if (hiddenChats.hasPin()) {
                if (appLock.isEnabled()) {
                  const entered = window.prompt(t('hiddenChats.setPinTitle'))
                  if (entered === null || !(await appLock.verify(entered))) return
                }
                hiddenChats.hideChat(chat.id)
                goBack()
              } else {
                setNewHiddenPin('')
                setConfirmHiddenPin('')
                setPinError('')
                setPinDialogOpen(true)
              }
            }} className="block w-full rounded-xl px-3 py-2 text-left text-sm hover:bg-black/5 dark:hover:bg-white/10"><EyeOff size={15} className="mr-2 inline" />{t('hiddenChats.hide')}</button>
          )}
        </div>
      )}

      {pinDialogOpen && (
        <div className="absolute inset-0 z-50 flex items-center justify-center bg-black/45 px-5 backdrop-blur-sm">
          <div className="sgo-glass w-full max-w-sm rounded-3xl p-5 shadow-2xl">
            <h3 className="text-base font-bold text-gray-900 dark:text-gray-100">{t('hiddenChats.setPinTitle')}</h3>
            <input
              type="password"
              inputMode="numeric"
              autoComplete="new-password"
              maxLength={4}
              value={newHiddenPin}
              onChange={(event) => setNewHiddenPin(event.target.value.replace(/\D/g, '').slice(0, 4))}
              placeholder="••••"
              aria-label={t('hiddenChats.setPinTitle')}
              className="mt-4 h-12 w-full rounded-xl border border-black/10 bg-white/60 px-4 text-center text-xl tracking-[0.5em] text-gray-900 outline-none dark:border-white/10 dark:bg-black/20 dark:text-white"
            />
            <input
              type="password"
              inputMode="numeric"
              autoComplete="new-password"
              maxLength={4}
              value={confirmHiddenPin}
              onChange={(event) => setConfirmHiddenPin(event.target.value.replace(/\D/g, '').slice(0, 4))}
              placeholder="••••"
              aria-label={t('hiddenChats.confirmPin')}
              className="mt-2 h-12 w-full rounded-xl border border-black/10 bg-white/60 px-4 text-center text-xl tracking-[0.5em] text-gray-900 outline-none dark:border-white/10 dark:bg-black/20 dark:text-white"
            />
            {pinError && <p className="mt-2 text-sm text-red-500">{pinError}</p>}
            <div className="mt-4 flex gap-2">
              <button type="button" onClick={() => setPinDialogOpen(false)} className="flex-1 rounded-xl px-3 py-2.5 text-sm font-semibold text-gray-600 hover:bg-black/5 dark:text-gray-300 dark:hover:bg-white/10">{t('common.cancel')}</button>
              <button type="button" onClick={() => {
                if (!/^\d{4}$/.test(newHiddenPin)) { setPinError(t('hiddenChats.invalidPin')); return }
                if (newHiddenPin !== confirmHiddenPin) { setPinError(t('hiddenChats.pinMismatch')); return }
                void hiddenChats.setPin(newHiddenPin).then(() => {
                  if (chat?.id) hiddenChats.hideChat(chat.id)
                  setPinDialogOpen(false)
                  goBack()
                }).catch(() => setPinError(t('hiddenChats.invalidPin')))
              }} className="flex-1 rounded-xl bg-brand px-3 py-2.5 text-sm font-semibold text-white">{t('common.save')}</button>
            </div>
          </div>
        </div>
      )}

      {searchOpen && (
        <div className="sticky top-0 z-20 border-b border-black/5 px-3 py-2 glass-strong dark:glass-strong-dark">
          <div className="flex h-10 items-center gap-2">
            <Search size={16} className="shrink-0 text-gray-400" />
            <input ref={searchInputRef} type="text" value={searchQuery} autoFocus
              onChange={(event) => { setSearchQuery(event.target.value); setCurrentMatchIndex(0) }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') { event.preventDefault(); goToMatch(event.shiftKey ? -1 : 1) }
                else if (event.key === 'Escape') closeSearch()
              }}
              placeholder={t('chat.searchInConversation')}
              className="min-w-0 flex-1 bg-transparent text-[14px] text-gray-900 outline-none placeholder:text-gray-400 dark:text-gray-100"
            />
            <span className="whitespace-nowrap text-[12px] font-medium text-gray-500 dark:text-gray-400">
              {searchQuery.trim() ? matchedMessageIds.length ? t('chat.searchCount', { current: currentMatchIndex + 1, total: matchedMessageIds.length }) : t('chat.searchNoMatches') : ''}
            </span>
            <div className="flex items-center gap-0.5 border-l border-gray-300 pl-1 dark:border-gray-700">
              <button type="button" onClick={() => goToMatch(-1)} disabled={!matchedMessageIds.length} aria-label={t('chat.searchPrevious')} className="flex h-8 w-8 items-center justify-center rounded-lg hover:bg-black/5 disabled:opacity-30 dark:hover:bg-white/10"><ChevronUp size={18} /></button>
              <button type="button" onClick={() => goToMatch(1)} disabled={!matchedMessageIds.length} aria-label={t('chat.searchNext')} className="flex h-8 w-8 items-center justify-center rounded-lg hover:bg-black/5 disabled:opacity-30 dark:hover:bg-white/10"><ChevronDown size={18} /></button>
            </div>
            <button type="button" onClick={closeSearch} aria-label={t('common.cancel')} className="flex h-8 w-8 items-center justify-center rounded-lg text-gray-500 hover:bg-black/5 dark:hover:bg-white/10"><X size={16} /></button>
          </div>
        </div>
      )}

      {/* Messages */}
      <div ref={scrollRef} className="sgo-chat-messages flex-1 overflow-y-auto px-3 pt-4 py-3 pb-4 space-y-1 overscroll-contain">
        {visibleMessages.map((msg, idx) => {
          const prev = visibleMessages[idx - 1]
          const showTail = !prev || prev.senderId !== msg.senderId
          const isOwn = msg.senderId === CURRENT_USER_ID
          const curDay = new Date(msg.ts.getFullYear(), msg.ts.getMonth(), msg.ts.getDate()).getTime()
          const prevDay = prev
            ? new Date(prev.ts.getFullYear(), prev.ts.getMonth(), prev.ts.getDate()).getTime()
            : null
          const showDateSeparator = idx === 0 || curDay !== prevDay

          return (
            <div key={msg.id} className="space-y-1">
              {showDateSeparator && (
                <div className="flex items-center justify-center py-2">
                  <span className="sgo-chat-date-chip px-3 py-1 rounded-full bg-white/60 dark:bg-surface-variant-dark/60 text-[12px] text-gray-500 dark:text-gray-400 font-medium backdrop-blur-sm">
                    {formatDayLabel(msg.ts)}
                  </span>
                </div>
              )}

              {/* Grouped sender name for first message in group */}
              {!isOwn && showTail && chat.isGroup && (
                <p className="sgo-group-sender-name text-[12px] font-semibold text-brand ml-1">
                  {msg.senderName}
                </p>
              )}

              <MessageBubble
                message={msg}
                highlightQuery={searchOpen ? searchQuery : ''}
                highlighted={highlightedMessageId === msg.id}
                isOwn={isOwn}
                showTail={showTail}
                onLongPress={() => {
                  if (isSallamChat && (msg.deleted || msg.id.startsWith('pending:'))) return
                  // Show context menu at message position
                  setContextMenu({ messageId: msg.id, x: 0, y: 0 })
                }}
                menuOnTap={isSallamChat}
                {...(isSallamChat && !msg.deleted && !msg.id.startsWith('pending:')
                  ? { onSwipeReply: () => startReply(msg.id) }
                  : {})}
                onReactionSelect={(emoji) => {
                  if (isSallamChat) return
                  const exists = msg.reactions?.some(
                    (r) => r.emoji === emoji && r.userId === CURRENT_USER_ID
                  )
                  if (exists) {
                    removeReaction(msg.id, emoji)
                  } else {
                    addReaction(msg.id, emoji)
                  }
                }}
              />

              {/* Reactions */}
              {msg.reactions && msg.reactions.length > 0 && (!isSallamChat || !msg.deleted) && (
                <div className={isOwn ? 'flex justify-end' : 'flex justify-start'}>
                  <ReactionsBar
                    reactions={msg.reactions}
                    currentUserId={CURRENT_USER_ID}
                    onReactionClick={(emoji) => {
                      if (isSallamChat) { void reactSallamMessage(msg.id, emoji); return }
                      const exists = msg.reactions?.some(
                        (r) => r.emoji === emoji && r.userId === CURRENT_USER_ID
                      )
                      if (exists) {
                        removeReaction(msg.id, emoji)
                      } else {
                        addReaction(msg.id, emoji)
                      }
                    }}
                  />
                </div>
              )}
            </div>
          )
        })}
      </div>

      {/* Context menu for messages */}
      {contextMenu && (
        <div
          className="sgo-message-action-backdrop fixed inset-0 z-50"
          onClick={() => setContextMenu(null)}
        >
          <div
            className="sgo-message-action-menu absolute bg-white dark:bg-surface-dark rounded-2xl shadow-2xl border border-gray-200/50 dark:border-gray-700/50 py-2 min-w-[200px]"
            style={{
              right: '12px',
              top: '50%',
              transform: 'translateY(-50%)',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            {isSallamChat && menuMessage && !menuMessage.deleted && (
              <div className="sgo-message-action-reactions flex justify-between gap-1 px-3 pb-2 mb-1 border-b border-gray-200/60 dark:border-gray-700/60">
                {QUICK_REACTIONS.map((emoji) => {
                  const chosen = !!menuMessage.reactions?.some((r) => r.emoji === emoji && r.userId === CURRENT_USER_ID)
                  return (
                    <button
                      key={emoji}
                      type="button"
                      aria-label={emoji}
                      aria-pressed={chosen}
                      onClick={() => {
                        void reactSallamMessage(contextMenu.messageId, emoji)
                        setContextMenu(null)
                      }}
                      className={`sgo-message-action-reaction w-9 h-9 rounded-full text-[22px] leading-none flex items-center justify-center transition-transform active:scale-125 ${chosen ? 'bg-brand/15 ring-1 ring-brand/40' : 'hover:bg-gray-100 dark:hover:bg-surface-variant-dark'}`}
                    >
                      {emoji}
                    </button>
                  )
                })}
              </div>
            )}
            {isSallamChat && menuMessage && !menuMessage.deleted && (
              <>
                <button type="button" onClick={() => { setForwardMessageId(menuMessage.id); setSelectedForwardChatIds([]); setForwardSearchQuery(''); setContextMenu(null) }} className="sgo-message-action-item w-full px-4 py-3 text-left text-[14px] text-gray-900 dark:text-gray-100 hover:bg-gray-100 dark:hover:bg-surface-variant-dark flex items-center gap-3">
                  <Forward size={17} /> Переслать
                </button>
                <button type="button" onClick={() => { void shareMessage(menuMessage) }} className="sgo-message-action-item w-full px-4 py-3 text-left text-[14px] text-gray-900 dark:text-gray-100 hover:bg-gray-100 dark:hover:bg-surface-variant-dark flex items-center gap-3">
                  <Share2 size={17} /> Поделиться
                </button>
              </>
            )}
            {chat?.encryptionMode !== 'E2EE' && <button
              onClick={() => {
                startReply(contextMenu.messageId)
                setContextMenu(null)
              }}
              className="sgo-message-action-item w-full px-4 py-3 text-left text-[14px] text-gray-900 dark:text-gray-100 hover:bg-gray-100 dark:hover:bg-surface-variant-dark transition-colors flex items-center gap-3"
            >
              <span className="text-lg">↩️</span>
              {t('chat.reply')}
            </button>}
            {menuCanEdit && <button
              onClick={() => {
                const msg = messages[activeChatId!]?.find((m) => m.id === contextMenu.messageId)
                if (msg?.senderId === CURRENT_USER_ID) {
                  startEdit(contextMenu.messageId)
                }
                setContextMenu(null)
              }}
              className="sgo-message-action-item w-full px-4 py-3 text-left text-[14px] text-gray-900 dark:text-gray-100 hover:bg-gray-100 dark:hover:bg-surface-variant-dark transition-colors flex items-center gap-3"
            >
              <span className="text-lg">✏️</span>
              {t('chat.edit')}
            </button>}
            {menuCanDelete && <button
              onClick={() => {
                void deleteMessage(contextMenu.messageId)
                setContextMenu(null)
              }}
              className="sgo-message-action-item w-full px-4 py-3 text-left text-[14px] text-red-500 hover:bg-red-50 dark:hover:bg-red-900/20 transition-colors flex items-center gap-3"
            >
              <span className="text-lg">🗑️</span>
              {isSallamChat ? t('chat.deleteForAll') : t('chat.remove')}
            </button>}
            {isSallamChat && menuMessage && !menuMessage.deleted && <button type="button" onClick={() => { void pinSallamMessage(menuMessage.id).catch((error) => window.alert(error instanceof Error ? error.message : 'Не удалось закрепить сообщение.')); setContextMenu(null) }} className="sgo-message-action-item w-full px-4 py-3 text-left text-[14px] text-gray-900 dark:text-gray-100 hover:bg-gray-100 dark:hover:bg-surface-variant-dark flex items-center gap-3"><span className="text-lg">📌</span>Закрепить</button>}
            {isSallamChat && <button
              onClick={() => {
                void hideSallamMessageForMe(contextMenu.messageId)
                setContextMenu(null)
              }}
              className="sgo-message-action-item w-full px-4 py-3 text-left text-[14px] text-gray-900 dark:text-gray-100 hover:bg-gray-100 dark:hover:bg-surface-variant-dark transition-colors flex items-center gap-3"
            >
              <span className="text-lg">🙈</span>
              {t('chat.deleteForMe')}
            </button>}
          </div>
        </div>
      )}

      {forwardMessageId && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 px-4 backdrop-blur-sm" onClick={() => { if (!forwardBusy) setForwardMessageId(null) }}>
          <div className="w-full max-w-sm rounded-2xl border border-gray-200/60 bg-white p-4 shadow-2xl dark:border-gray-700/60 dark:bg-surface-dark" onClick={(event) => event.stopPropagation()}>
            <div className="mb-3 flex items-center justify-between">
              <h3 className="text-base font-semibold text-gray-900 dark:text-gray-100">Переслать сообщение</h3>
              <button type="button" disabled={forwardBusy} onClick={() => { setForwardMessageId(null); setSelectedForwardChatIds([]) }} aria-label="Закрыть"><X size={20} /></button>
            </div>
            <input value={forwardSearchQuery} onChange={(event) => setForwardSearchQuery(event.target.value)} placeholder="Поиск чата" className="mb-2 w-full rounded-xl border border-gray-200 bg-gray-50 px-3 py-2 text-sm outline-none focus:border-brand dark:border-gray-700 dark:bg-white/5 dark:text-white" />
            <div className="sgo-viewport-scroll max-h-[48vh] overflow-y-auto">
              {forwardTargets.length ? forwardTargets.map((target) => {
                const checked = selectedForwardChatIds.includes(target.id)
                return <label key={target.id} className="flex cursor-pointer items-center gap-3 rounded-xl px-3 py-3 text-sm text-gray-900 hover:bg-gray-100 dark:text-gray-100 dark:hover:bg-white/10">
                  <input type="checkbox" checked={checked} disabled={forwardBusy} onChange={(event) => setSelectedForwardChatIds((current) => event.target.checked ? [...current, target.id] : current.filter((id) => id !== target.id))} className="h-4 w-4 accent-[var(--brand)]" />
                  <span className="flex h-9 w-9 items-center justify-center rounded-full bg-brand/15 font-semibold text-brand">{target.name.slice(0, 1).toUpperCase()}</span>
                  <span className="min-w-0 flex-1 truncate">{target.name}</span>
                </label>
              }) : <p className="py-5 text-center text-sm text-gray-500">Нет доступных чатов для пересылки.</p>}
            </div>
            <button type="button" disabled={forwardBusy || !selectedForwardChatIds.length} onClick={() => { void forwardMessage() }} className="mt-3 w-full rounded-xl bg-brand px-4 py-3 text-sm font-semibold text-white disabled:opacity-40">{forwardBusy ? 'Отправка…' : `Отправить (${selectedForwardChatIds.length})`}</button>
          </div>
        </div>
      )}

      {showProfileModal && (
        <ChatProfileModal
          chat={chat}
          messages={chatMessages}
          onClose={() => setShowProfileModal(false)}
          onSearch={() => { setShowProfileModal(false); setSearchOpen(true); window.setTimeout(() => searchInputRef.current?.focus(), 50) }}
          onToggleMute={() => useChatStore.setState((state) => ({ chats: state.chats.map((item) => item.id === chat.id ? { ...item, muted: !item.muted } : item) }))}
          onOpenGroupSettings={chat.isGroup ? () => { setShowProfileModal(false); openGroupSettingsModal(chat.id) } : undefined}
          onBlock={async () => {
            if (!chat.peerId) return
            if (!window.confirm(t('privacy.blockConfirm', { name: chat.name }))) return
            await blockSallamUser(chat.peerId)
            useChatStore.setState((state) => ({ chats: state.chats.map((item) => item.id === chat.id ? { ...item, blockedByMe: true } : item) }))
          }}
        />
      )}

      {isSallamChat && !chat.isGroup && chat.blockedByMe ? (
        <div className="mx-3 mb-3 flex items-center justify-between gap-3 rounded-xl border border-red-500/15 bg-red-500/5 px-3 py-2 text-xs text-gray-600 dark:text-gray-300" role="status" aria-live="polite">
          <span className="min-w-0">Вы не сможете писать этому человеку, пока не снимете блокировку.</span>
          <button type="button" disabled={blockBusy} onClick={() => {
            if (!chat.peerId || blockBusy) return
            setBlockBusy(true)
            void unblockSallamUser(chat.peerId)
              .then(() => useChatStore.setState((state) => ({ chats: state.chats.map((item) => item.id === chat.id ? { ...item, blockedByMe: false } : item) })))
              .catch((error) => setBlockFeedback(error instanceof Error ? error.message : 'Не удалось разблокировать пользователя.'))
              .finally(() => setBlockBusy(false))
          }} className="shrink-0 font-semibold text-brand disabled:opacity-50">{blockBusy ? t('common.loading') : t('privacy.unblock')}</button>
          {blockFeedback && <span className="basis-full text-red-600 dark:text-red-400">{blockFeedback}</span>}
        </div>
      ) : isSallamChat ? <MessageInput sallamMode /> : <MessageInput />}
      <GroupSettingsModal />
    </div>
  )
}