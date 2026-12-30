import { useEffect, useState, useRef } from 'react'
import { useT } from '@/lib/i18n'
import { useChatStore } from '@/store/chatStore'
import { draftyToMarkdown } from '@/lib/tinode-client'
import { publishSallamTyping } from '@/lib/sallam-realtime'
import { formatVoiceTime } from './VoicePlayer'
import { Send, Smile, Mic, ImagePlus, X, Bold, Italic, Strikethrough, Code, Link, Trash2, Bot, Loader2 } from 'lucide-react'
import EmojiStickerPicker from './EmojiStickerPicker'
import { discoverBots, fetchBotPublicCommands, type BotCommand, type PublicBot } from '@/lib/bot-directory-api'
import { filterBotCommands, parseBotCommandDraft } from '@/lib/bot-commands-mode'
import { createBotInlineQuery, type BotInlineArticle } from '@/lib/bot-api'
import { parseBotInlineQueryDraft, pickInlineResultForSend, botInlineQueryThrottle } from '@/lib/bot-inline-mode'

// в”Ђв”Ђв”Ђ Serialise contentEditable в†’ markdown в”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђ

function normalizeLinkUrl(rawUrl: string): string {
  const url = rawUrl.trim()
  if (!url) return ''
  if (/^(https?:\/\/|mailto:|tel:)/i.test(url)) return url
  return `https://${url}`
}

type DraftyFmt = { at: number; len: number; tp?: string; key?: number }
type DraftyEnt = { tp: string; data?: Record<string, unknown> }

function pushFmt(fmt: DraftyFmt[], span: DraftyFmt) {
  if (span.len <= 0) return
  fmt.push(span)
}

function serializeToDrafty(el: HTMLElement): { txt: string; fmt?: DraftyFmt[]; ent?: DraftyEnt[] } | null {
  const txtParts: string[] = []
  const fmt: DraftyFmt[] = []
  const ent: DraftyEnt[] = []

  const walk = (node: Node, styles: string[], linkKey?: number) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const value = node.textContent ?? ''
      if (!value) return
      const at = txtParts.join('').length
      txtParts.push(value)
      for (const tp of styles) {
        pushFmt(fmt, { at, len: value.length, tp })
      }
      if (typeof linkKey === 'number') {
        pushFmt(fmt, { at, len: value.length, key: linkKey })
      }
      return
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return

    const elNode = node as HTMLElement
    const tag = elNode.tagName.toLowerCase()

    if (tag === 'br') {
      txtParts.push('\n')
      return
    }

    let nextStyles = styles
    let nextLinkKey = linkKey
    if (tag === 'strong' || tag === 'b') nextStyles = [...styles, 'ST']
    if (tag === 'em' || tag === 'i') nextStyles = [...nextStyles, 'EM']
    if (tag === 'del' || tag === 's') nextStyles = [...nextStyles, 'DL']
    if (tag === 'code') nextStyles = [...nextStyles, 'CO']
    if (tag === 'a') {
      const href = normalizeLinkUrl(elNode.getAttribute('href') ?? '')
      if (href) {
        const key = ent.length
        ent.push({ tp: 'LN', data: { url: href } })
        nextLinkKey = key
      }
    }

    for (const child of Array.from(elNode.childNodes)) {
      walk(child, nextStyles, nextLinkKey)
    }
  }

  for (const child of Array.from(el.childNodes)) {
    walk(child, [])
  }

  const txt = txtParts.join('')
  if (!txt.trim()) return null
  return {
    txt,
    ...(fmt.length ? { fmt } : {}),
    ...(ent.length ? { ent } : {}),
  }
}

// в”Ђв”Ђв”Ђ Parse markdown в†’ HTML (for edit-mode prefill) в”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђ

function mdToHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/\*\*([^*\n]+?)\*\*/g, '<strong>$1</strong>')
    .replace(/__([^_\n]+?)__/g, '<strong>$1</strong>')
    .replace(/(?<!\*)\*(?!\*)([^*\n]+?)(?<!\*)\*(?!\*)/g, '<strong>$1</strong>')
    .replace(/(?<!_)_(?!_)([^_\n]+?)(?<!_)_(?!_)/g, '<em>$1</em>')
    .replace(/~~([^~\n]+?)~~/g, '<del>$1</del>')
    .replace(/`([^`\n]+?)`/g, '<code>$1</code>')
    .replace(/\[([^\]\n]*?)\]\(([^)\n]+?)\)/g, '<a href="$2">$1</a>')
    .replace(/\n/g, '<br>')
}

// в”Ђв”Ђв”Ђ Format toolbar button в”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђ

function FmtBtn({
  children,
  onActivate,
  title,
}: {
  children: React.ReactNode
  onActivate: () => void
  title: string
}) {
  return (
    <button
      type="button"
      onMouseDown={(e) => { e.preventDefault(); onActivate() }}
      title={title}
      className="w-7 h-7 rounded flex items-center justify-center text-gray-500 dark:text-gray-400 hover:bg-black/8 dark:hover:bg-white/8 hover:text-gray-700 dark:hover:text-gray-200 transition-colors"
    >
      {children}
    </button>
  )
}

// в”Ђв”Ђв”Ђ MessageInput в”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђ

type FmtType = 'bold' | 'italic' | 'strike' | 'code'

const FMT_TAGS: Record<FmtType, string> = {
  bold: 'strong', italic: 'em', strike: 'del', code: 'code',
}

export default function MessageInput({ sallamMode = false }: { sallamMode?: boolean }) {
  const [isEmpty, setIsEmpty] = useState(true)
  const [isFocused, setIsFocused] = useState(false)
  const [showLinkInput, setShowLinkInput] = useState(false)
  const [linkUrl, setLinkUrl] = useState('')

  const editorRef    = useRef<HTMLDivElement>(null)
  const imageInputRef = useRef<HTMLInputElement>(null)
  const linkInputRef  = useRef<HTMLInputElement>(null)
  const containerRef  = useRef<HTMLDivElement>(null)
  const savedRangeRef = useRef<Range | null>(null)
  const typingTimeoutRef = useRef<number | null>(null)
  const typingActiveRef = useRef(false)
  const lastTypingSentAtRef = useRef(0)

  const {
    sendMessage, replyToMessage, editMessage,
    showEmojiPicker, showStickerPicker,
    setShowEmojiPicker, setShowStickerPicker,
    replyToId, editingMessageId,
    startReply, startEdit,
    messages, activeChatId, chats,
  } = useChatStore()
  const t = useT()
  const isE2EEChat = chats.find((chat) => chat.id === activeChatId)?.encryptionMode === 'E2EE'
  const activeChatMessages = activeChatId ? messages[activeChatId] ?? [] : []
  const replyKeyboardMessage = sallamMode && !isE2EEChat
    ? [...activeChatMessages].reverse().find((message) => message.replyKeyboard !== undefined)
    : undefined
  const replyKeyboard = replyKeyboardMessage?.replyKeyboard ?? null
  const [hiddenReplyKeyboardMessageIds, setHiddenReplyKeyboardMessageIds] = useState<string[]>(() => {
    if (typeof window === 'undefined') return []
    try {
      const stored = JSON.parse(window.localStorage.getItem('sallam:hidden-reply-keyboards') || '[]')
      return Array.isArray(stored) ? stored.filter((id): id is string => typeof id === 'string') : []
    } catch {
      return []
    }
  })
  const [replyKeyboardSending, setReplyKeyboardSending] = useState(false)
  const [replyKeyboardError, setReplyKeyboardError] = useState<string | null>(null)
  const replyKeyboardSendingRef = useRef(false)
  const [inlineDraft, setInlineDraft] = useState('')
  const [inlineState, setInlineState] = useState<{
    username: string
    query: string
    bot: PublicBot | null
    queryId: string | null
    results: BotInlineArticle[]
    loading: boolean
    error: string | null
  } | null>(null)
  const inlineSequenceRef = useRef(0)
  const inlineActiveQueryIdRef = useRef<string | null>(null)
  const inlinePendingEventsRef = useRef(new Map<string, { botId: string; inlineQueryId: string; results: unknown }>())
  const inlineBotCacheRef = useRef(new Map<string, PublicBot>())
  const inlineResponseTimerRef = useRef<number | null>(null)
  const commandCacheRef = useRef(new Map<string, BotCommand[]>())
  const [botCommands, setBotCommands] = useState<BotCommand[]>([])
  const [commandMenuOpen, setCommandMenuOpen] = useState(false)
  const [selectedCommandIndex, setSelectedCommandIndex] = useState(0)
  const activeBotId = chats.find((chat) => chat.id === activeChatId)?.botId ?? null
  const commandQuery = parseBotCommandDraft(inlineDraft)
  const filteredCommands = commandMenuOpen && commandQuery !== null
    ? filterBotCommands(botCommands, commandQuery)
    : []
  const commandsMenuVisible = sallamMode && !isE2EEChat && !editingMessageId && !!activeBotId && filteredCommands.length > 0


  // ── Voice messages ───────────────────────────────────────
  // Hold the microphone to record and release to send; slide left to cancel.
  // A short tap keeps recording with explicit cancel and send buttons.
  const [recording, setRecording] = useState<{ locked: boolean } | null>(null)
  const [recordSeconds, setRecordSeconds] = useState(0)
  const [cancelArmed, setCancelArmed] = useState(false)
  const recorderRef = useRef<MediaRecorder | null>(null)
  const recordStartedAtRef = useRef(0)
  const recordActionRef = useRef<'send' | 'cancel'>('cancel')
  const pressRef = useRef<{ x: number; down: boolean }>({ x: 0, down: false })
  const cancelArmedRef = useRef(false)

  const finishRecording = (action: 'send' | 'cancel') => {
    recordActionRef.current = action
    const recorder = recorderRef.current
    if (recorder && recorder.state !== 'inactive') recorder.stop()
  }

  const startRecording = async () => {
    if (recorderRef.current) return
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      window.alert(t('voice.unsupported'))
      return
    }
    let stream: MediaStream
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true })
    } catch {
      window.alert(t('voice.micDenied'))
      return
    }
    const mimeType = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus']
      .find((type) => MediaRecorder.isTypeSupported(type))
    const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined)
    const chunks: Blob[] = []
    recorder.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data) }
    recorder.onstop = () => {
      stream.getTracks().forEach((track) => track.stop())
      const elapsed = Date.now() - recordStartedAtRef.current
      recorderRef.current = null
      setRecording(null)
      setRecordSeconds(0)
      setCancelArmed(false)
      cancelArmedRef.current = false
      if (recordActionRef.current !== 'send' || elapsed < 700 || chunks.length === 0) return
      const type = (recorder.mimeType || mimeType || 'audio/webm').split(';')[0] || 'audio/webm'
      const extension = type === 'audio/mp4' ? 'm4a' : type === 'audio/ogg' ? 'ogg' : 'webm'
      const file = new File(chunks, `voice-${Date.now()}.${extension}`, { type })
      void handleAttachmentSend(file)
    }
    recordActionRef.current = 'cancel'
    recordStartedAtRef.current = Date.now()
    recorderRef.current = recorder
    recorder.start()
    // The permission prompt can outlast the press; then recording continues hands-free.
    setRecording({ locked: !pressRef.current.down })
  }

  const handleMicDown = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (!sallamMode || recorderRef.current) return
    pressRef.current = { x: event.clientX, down: true }
    try { event.currentTarget.setPointerCapture(event.pointerId) } catch { /* not supported */ }
    void startRecording()
  }

  const handleMicMove = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (!pressRef.current.down || !recorderRef.current) return
    const armed = event.clientX - pressRef.current.x < -70
    if (armed !== cancelArmedRef.current) { cancelArmedRef.current = armed; setCancelArmed(armed) }
  }

  const handleMicUp = () => {
    if (!pressRef.current.down) return
    pressRef.current.down = false
    if (!recorderRef.current) return
    if (cancelArmedRef.current) finishRecording('cancel')
    else if (Date.now() - recordStartedAtRef.current < 600) setRecording({ locked: true })
    else finishRecording('send')
  }

  useEffect(() => {
    if (!recording) return
    const tick = () => {
      const seconds = (Date.now() - recordStartedAtRef.current) / 1000
      setRecordSeconds(seconds)
      // Voice messages stop by themselves after five minutes.
      if (seconds >= 300) finishRecording('send')
    }
    const timer = window.setInterval(tick, 250)
    return () => window.clearInterval(timer)
  }, [recording])

  useEffect(() => () => finishRecording('cancel'), [activeChatId])

  const replyMessage = !isE2EEChat && replyToId && activeChatId
    ? messages[activeChatId]?.find((m) => m.id === replyToId)
    : null

  useEffect(() => {
    if (isE2EEChat) {
      startReply(null)
      startEdit(null)
      setShowStickerPicker(false)
    }
  }, [isE2EEChat, startReply, startEdit, setShowStickerPicker])

  // в”Ђв”Ђ Helpers в”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђ

  const stopSallamTyping = () => {
    if (typingTimeoutRef.current !== null) {
      window.clearTimeout(typingTimeoutRef.current)
      typingTimeoutRef.current = null
    }
    if (typingActiveRef.current && activeChatId) {
      typingActiveRef.current = false
      lastTypingSentAtRef.current = 0
      publishSallamTyping(activeChatId, false)
    }
  }

  const updateSallamTyping = (hasText: boolean) => {
    if (!sallamMode || !activeChatId) return
    if (!hasText) {
      stopSallamTyping()
      return
    }

    const now = Date.now()
    // Refresh the 7-second server TTL at most once every 3 seconds,
    // instead of writing to PostgreSQL for every keystroke.
    if (!typingActiveRef.current || now - lastTypingSentAtRef.current >= 3000) {
      typingActiveRef.current = true
      lastTypingSentAtRef.current = now
      publishSallamTyping(activeChatId, true)
    }

    if (typingTimeoutRef.current !== null) window.clearTimeout(typingTimeoutRef.current)
    typingTimeoutRef.current = window.setTimeout(() => {
      typingTimeoutRef.current = null
      if (typingActiveRef.current) {
        typingActiveRef.current = false
        lastTypingSentAtRef.current = 0
        publishSallamTyping(activeChatId, false)
      }
    }, 4000)
  }

  useEffect(() => {
    return () => {
      if (typingTimeoutRef.current !== null) window.clearTimeout(typingTimeoutRef.current)
      if (typingActiveRef.current && activeChatId) {
        publishSallamTyping(activeChatId, false)
      }
      typingActiveRef.current = false
      lastTypingSentAtRef.current = 0
    }
  }, [activeChatId, sallamMode])

  useEffect(() => {
    const handleInlineResults = (event: Event) => {
      const detail = (event as CustomEvent<{ botId: string; inlineQueryId: string; results: unknown }>).detail
      if (!detail || typeof detail.inlineQueryId !== 'string' || typeof detail.botId !== 'string') return
      if (detail.inlineQueryId !== inlineActiveQueryIdRef.current) {
        inlinePendingEventsRef.current.set(detail.inlineQueryId, detail)
        while (inlinePendingEventsRef.current.size > 10) {
          const oldest = inlinePendingEventsRef.current.keys().next().value
          if (oldest) inlinePendingEventsRef.current.delete(oldest)
        }
        return
      }
      if (inlineResponseTimerRef.current !== null) {
        window.clearTimeout(inlineResponseTimerRef.current)
        inlineResponseTimerRef.current = null
      }
      const results = Array.isArray(detail.results)
        ? detail.results.filter((item): item is BotInlineArticle =>
            !!item && typeof item === 'object' &&
            (item as BotInlineArticle).type === 'article' &&
            typeof (item as BotInlineArticle).id === 'string' &&
            typeof (item as BotInlineArticle).title === 'string' &&
            typeof (item as BotInlineArticle).input_message_content?.message_text === 'string')
        : []
      setInlineState((current) => current && (!current.queryId || current.queryId === detail.inlineQueryId)
        ? { ...current, queryId: detail.inlineQueryId, results, loading: false, error: null }
        : current)
    }
    window.addEventListener('sallam-bot-inline-results', handleInlineResults)
    return () => window.removeEventListener('sallam-bot-inline-results', handleInlineResults)
  }, [])

  // Public commands are fetched once per bot and cached for the lifetime of this composer.
  useEffect(() => {
    setBotCommands([])
    setCommandMenuOpen(false)
    if (!sallamMode || isE2EEChat || !activeBotId) return
    const cached = commandCacheRef.current.get(activeBotId)
    if (cached) { setBotCommands(cached); return }
    let active = true
    void fetchBotPublicCommands(activeBotId).then((commands) => {
      commandCacheRef.current.set(activeBotId, commands)
      if (active) setBotCommands(commands)
    }).catch(() => {
      if (active) setBotCommands([])
    })
    return () => { active = false }
  }, [activeBotId, sallamMode, isE2EEChat])

  useEffect(() => {
    if (commandQuery === null || editingMessageId || !activeBotId) setCommandMenuOpen(false)
    else setCommandMenuOpen(true)
    setSelectedCommandIndex(0)
  }, [commandQuery, editingMessageId, activeBotId])

  // Inline Mode is intentionally limited to ordinary SALLAM chats. It uses the
  // existing authenticated bot discovery/query APIs and the existing message send path.
  useEffect(() => {
    const parsed = sallamMode && !isE2EEChat && !editingMessageId && !replyToId
      ? parseBotInlineQueryDraft(inlineDraft)
      : null
    if (!parsed) {
      inlineSequenceRef.current += 1
      inlineActiveQueryIdRef.current = null
      if (inlineResponseTimerRef.current !== null) {
        window.clearTimeout(inlineResponseTimerRef.current)
        inlineResponseTimerRef.current = null
      }
      setInlineState(null)
      return
    }

    const sequence = ++inlineSequenceRef.current
    inlineActiveQueryIdRef.current = null
    if (inlineResponseTimerRef.current !== null) {
      window.clearTimeout(inlineResponseTimerRef.current)
      inlineResponseTimerRef.current = null
    }
    setInlineState({
      username: parsed.username, query: parsed.query, bot: null,
      queryId: null, results: [], loading: !!parsed.query.trim(), error: null,
    })

    let throttleTimer: number | null = null
    let responseTimer: number | null = null
    const debounceTimer = window.setTimeout(() => {
      void (async () => {
        try {
          let bot = inlineBotCacheRef.current.get(parsed.username) || null
          if (!bot) {
            const matches = await discoverBots(parsed.username)
            bot = matches.find((item) => item.username.toLowerCase() === parsed.username) || null
            if (bot) inlineBotCacheRef.current.set(parsed.username, bot)
          }
          if (sequence !== inlineSequenceRef.current) return
          if (!bot) {
            setInlineState((current) => current ? { ...current, loading: false, error: 'not-found' } : current)
            return
          }
          setInlineState((current) => current ? { ...current, bot } : current)
          if (!parsed.query.trim()) {
            setInlineState((current) => current ? { ...current, loading: false } : current)
            return
          }

          // The server rate limit is 20 queries per bot per minute. Coalesce
          // rapid typing so the latest stable query is sent at most every 3s.
          const wait = botInlineQueryThrottle.waitMs()
          if (wait > 0) await new Promise<void>((resolve) => {
            throttleTimer = window.setTimeout(resolve, wait)
          })
          if (sequence !== inlineSequenceRef.current) return

          botInlineQueryThrottle.markSent()
          const receipt = await createBotInlineQuery(bot.id, parsed.query)
          if (sequence !== inlineSequenceRef.current) return
          inlineActiveQueryIdRef.current = receipt.inline_query_id
          const early = inlinePendingEventsRef.current.get(receipt.inline_query_id)
          if (early) {
            inlinePendingEventsRef.current.delete(receipt.inline_query_id)
            const results = Array.isArray(early.results)
              ? early.results.filter((item): item is BotInlineArticle =>
                  !!item && typeof item === 'object' &&
                  (item as BotInlineArticle).type === 'article' &&
                  typeof (item as BotInlineArticle).id === 'string' &&
                  typeof (item as BotInlineArticle).title === 'string' &&
                  typeof (item as BotInlineArticle).input_message_content?.message_text === 'string')
              : []
            setInlineState((current) => current ? {
              ...current, bot, queryId: receipt.inline_query_id, results, loading: false, error: null,
            } : current)
          } else {
            setInlineState((current) => current ? { ...current, bot, queryId: receipt.inline_query_id, loading: true } : current)
            responseTimer = window.setTimeout(() => {
              if (inlineActiveQueryIdRef.current === receipt.inline_query_id) {
                setInlineState((current) => current?.queryId === receipt.inline_query_id
                  ? { ...current, loading: false, error: 'timeout' }
                  : current)
              }
            }, 12000)
            inlineResponseTimerRef.current = responseTimer
          }
        } catch (error) {
          if (sequence === inlineSequenceRef.current) {
            setInlineState((current) => current ? {
              ...current, loading: false,
              error: error instanceof Error ? error.message : 'request-failed',
            } : current)
          }
        }
      })()
    }, 450)

    return () => {
      window.clearTimeout(debounceTimer)
      if (throttleTimer !== null) window.clearTimeout(throttleTimer)
      if (responseTimer !== null) window.clearTimeout(responseTimer)
      if (sequence === inlineSequenceRef.current) {
        inlineSequenceRef.current += 1
        inlineActiveQueryIdRef.current = null
      }
    }
  }, [inlineDraft, sallamMode, isE2EEChat, editingMessageId, replyToId])

  const checkEmpty = () => {
    const draft = editorRef.current?.textContent ?? ''
    const hasText = !!draft.trim()
    setInlineDraft(draft)
    setIsEmpty(!hasText)
    updateSallamTyping(hasText)
  }

  const clearEditor = () => {
    if (editorRef.current) editorRef.current.innerHTML = ''
    setInlineDraft('')
    setIsEmpty(true)
  }

  const focusEnd = (el: HTMLElement) => {
    el.focus()
    const range = document.createRange()
    range.selectNodeContents(el)
    range.collapse(false)
    const sel = window.getSelection()
    sel?.removeAllRanges()
    sel?.addRange(range)
  }

  // в”Ђв”Ђ Edit mode: prefill editor в”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђ
  useEffect(() => {
    const editor = editorRef.current
    if (!editor || !editingMessageId) return
    const msg = activeChatId
      ? messages[activeChatId]?.find((m) => m.id === editingMessageId)
      : undefined
    if (!msg) return
    editor.innerHTML = mdToHtml(msg.text)
    setIsEmpty(false)
    requestAnimationFrame(() => focusEnd(editor))
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editingMessageId])

  // в”Ђв”Ђ Send в”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђ
  const handleReplyKeyboardPress = async (text: string) => {
    if (replyKeyboardSendingRef.current) return
    replyKeyboardSendingRef.current = true
    setReplyKeyboardSending(true)
    setReplyKeyboardError(null)
    try {
      await sendMessage(text)
      if (replyKeyboardMessage?.replyKeyboardOneTime) {
        setHiddenReplyKeyboardMessageIds((current) => {
          const next = [...new Set([...current, replyKeyboardMessage.id])].slice(-500)
          try { window.localStorage.setItem('sallam:hidden-reply-keyboards', JSON.stringify(next)) } catch { /* Storage is optional. */ }
          return next
        })
      }
    } catch (error) {
      console.error('Reply keyboard send failed:', error)
      setReplyKeyboardError(error instanceof Error ? error.message : t('input.replySendFailed'))
    } finally {
      replyKeyboardSendingRef.current = false
      setReplyKeyboardSending(false)
    }
  }

  const handleSelectInlineResult = async (result: BotInlineArticle) => {
    const text = result.input_message_content.message_text
    clearEditor()
    setInlineState(null)
    inlineActiveQueryIdRef.current = null
    if (sallamMode) stopSallamTyping()
    try {
      await sendMessage(text)
    } catch (error) {
      console.error('Inline result send failed:', error)
      if (editorRef.current && !editorRef.current.textContent?.trim()) {
        editorRef.current.innerHTML = mdToHtml(text)
        checkEmpty()
      }
    } finally {
      editorRef.current?.focus()
    }
  }

  const handleSend = async () => {
    const editor = editorRef.current
    if (!editor) return
    const inlineDraftValue = editor.textContent ?? ''
    // Only a bot result that is on screen for this exact draft replaces the send.
    // Any other text starting with @name (a mention, a reply, an edit, a bot that
    // was not found or returned nothing) is sent as an ordinary message.
    const inlineResult = sallamMode && !isE2EEChat && !editingMessageId && !replyToId
      ? pickInlineResultForSend(inlineDraftValue, inlineState)
      : null
    if (inlineResult) {
      await handleSelectInlineResult(inlineResult)
      return
    }
    const drafty = serializeToDrafty(editor)
    const text = draftyToMarkdown(drafty || '').trim()
    if (!text) return

    // Snapshot the action before clearing so the user can immediately compose again.
    const editId = editingMessageId
    const replyId = replyToId
    const isEditing = !isE2EEChat && !!editId
    const isReplying = !isE2EEChat && !editId && !!replyId

    clearEditor()
    if (sallamMode) stopSallamTyping()
    if (isEditing) startEdit(null)
    if (isReplying) startReply(null)

    try {
      if (isE2EEChat) {
        await sendMessage(text, undefined, undefined, drafty)
      } else if (isEditing && editId) {
        await editMessage(editId, text, drafty)
      } else if (isReplying && replyId) {
        await replyToMessage(replyId, text, drafty)
      } else {
        await sendMessage(text, undefined, undefined, drafty)
      }
    } catch (error) {
      console.error('Message send failed:', error)
      const currentEditor = editorRef.current
      if (!currentEditor?.textContent?.trim()) {
        if (currentEditor) currentEditor.innerHTML = mdToHtml(text)
        checkEmpty()
        if (isEditing && editId) startEdit(editId)
        if (isReplying && replyId) startReply(replyId)
      }
    } finally {
      editorRef.current?.focus()
    }
  }

  // в”Ђв”Ђ Image в”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђ
  const selectBotCommand = (command: BotCommand) => {
    const editor = editorRef.current
    if (!editor) return
    const current = editor.textContent ?? ''
    const lineStart = current.lastIndexOf('\n') + 1
    const prefix = current.slice(0, lineStart)
    const lastLine = current.slice(lineStart)
    const commandDraft = /\/[^\s/]*$/.test(lastLine)
      ? lastLine.replace(/\/[^\s/]*$/, `/${command.command} `)
      : `${lastLine}${lastLine.trim() ? ' ' : ''}/${command.command} `
    editor.textContent = `${prefix}${commandDraft}`
    setInlineDraft(editor.textContent)
    setIsEmpty(false)
    setCommandMenuOpen(false)
    requestAnimationFrame(() => focusEnd(editor))
  }

  const openBotCommands = () => {
    const editor = editorRef.current
    if (!editor) return
    const current = editor.textContent ?? ''
    editor.textContent = current.trim() ? `${current.replace(/\s+$/, '')}\n/` : '/'
    setInlineDraft(editor.textContent)
    setIsEmpty(false)
    setCommandMenuOpen(true)
    editor.focus()
    requestAnimationFrame(() => focusEnd(editor))
  }
  const handlePickImage = () => imageInputRef.current?.click()

  const handleAttachmentSend = async (file: File) => {
    clearEditor()
    imageInputRef.current && (imageInputRef.current.value = '')
    const localPreviewUrl = URL.createObjectURL(file)
    const localAttachment = {
      blobUrl: localPreviewUrl,
      fileName: file.name,
      mimeType: file.type || 'application/octet-stream',
      sizeBytes: file.size,
    }
    // The store inserts the local media bubble synchronously before starting the R2 upload.
    void sendMessage('', file, undefined, undefined, undefined, localAttachment).catch((error) => {
      console.error('Attachment send failed:', error)
    })
  }

  const handleImageChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || [])
    if (!files.length) return

    const maxFiles = 10
    const maxFileSize = 20 * 1024 * 1024
    if (files.length > maxFiles) {
      window.alert('За одну отправку можно выбрать не более 10 файлов')
      e.target.value = ''
      return
    }

    const validFiles = files.filter((file) => {
      if (file.size > maxFileSize) {
        window.alert(`Файл «${file.name}» превышает лимит 20 МБ`)
        return false
      }
      if (!sallamMode && !file.type.startsWith('image/')) {
        window.alert(`Формат файла «${file.name}» не поддерживается`)
        return false
      }
      return true
    })

    e.target.value = ''
    if (!validFiles.length) return

    // Start all selected uploads together; each attachment keeps its own send lifecycle.
    await Promise.all(validFiles.map((file) => handleAttachmentSend(file)))
  }

  // в”Ђв”Ђ Paste в”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђ
  const handlePaste = (e: React.ClipboardEvent<HTMLDivElement>) => {
    const items = e.clipboardData?.items
    const imageItem = items ? Array.from(items).find((i) => i.type.startsWith('image/')) : null
    if (imageItem && !sallamMode) {
      e.preventDefault()
      const file = imageItem.getAsFile()
      if (file) void sendMessage('', file)
      return
    }

    // Plain text paste only (no HTML bleed-in)
    e.preventDefault()
    const text = e.clipboardData?.getData('text/plain') ?? ''
    if (!text) return

    const sel = window.getSelection()
    if (!sel?.rangeCount) return
    const range = sel.getRangeAt(0)
    range.deleteContents()

    const lines = text.split('\n')
    lines.forEach((line, i) => {
      if (i > 0) {
        const br = document.createElement('br')
        range.insertNode(br)
        range.setStartAfter(br)
      }
      if (line) {
        const tn = document.createTextNode(line)
        range.insertNode(tn)
        range.setStartAfter(tn)
      }
    })
    range.collapse(true)
    sel.removeAllRanges()
    sel.addRange(range)
    checkEmpty()
  }

  // в”Ђв”Ђ Keyboard shortcuts в”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђ
  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (commandsMenuVisible) {
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        setSelectedCommandIndex((index) => (index + 1) % filteredCommands.length)
        return
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        setSelectedCommandIndex((index) => (index - 1 + filteredCommands.length) % filteredCommands.length)
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        setCommandMenuOpen(false)
        return
      }
      if (e.key === 'Tab') {
        e.preventDefault()
        const item = filteredCommands[selectedCommandIndex]
        if (item) selectBotCommand(item)
        return
      }
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      handleSend()
      return
    }
    // Shift+Enter в†’ explicit <br> (prevents browser from inserting <div>)
    if (e.key === 'Enter' && e.shiftKey) {
      e.preventDefault()
      const sel = window.getSelection()
      if (sel?.rangeCount) {
        const range = sel.getRangeAt(0)
        range.deleteContents()
        const br = document.createElement('br')
        range.insertNode(br)
        range.setStartAfter(br)
        range.collapse(true)
        sel.removeAllRanges()
        sel.addRange(range)
      }
      checkEmpty()
      return
    }
    if (e.ctrlKey || e.metaKey) {
      if (e.key === 'b' || e.key === 'B') { e.preventDefault(); applyFormat('bold') }
      if (e.key === 'i' || e.key === 'I') { e.preventDefault(); applyFormat('italic') }
      if (e.key === 'u' || e.key === 'U') { e.preventDefault(); applyFormat('strike') }
    }
  }

  // в”Ђв”Ђ Format в”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђ
  const applyFormat = (type: FmtType) => {
    const editor = editorRef.current
    if (!editor) return
    editor.focus()

    // Use browser's built-in toggle behavior for common inline formats.
    if (type === 'bold' || type === 'italic' || type === 'strike') {
      const cmd = type === 'bold' ? 'bold' : type === 'italic' ? 'italic' : 'strikeThrough'
      document.execCommand(cmd)
      checkEmpty()
      return
    }

    const sel = window.getSelection()
    if (!sel || sel.rangeCount === 0) return
    const range = sel.getRangeAt(0)
    const selectedText = range.toString()

    const el = document.createElement(FMT_TAGS[type])

    if (selectedText) {
      try {
        range.surroundContents(el)
      } catch {
        // Selection spans multiple nodes вЂ” extract and wrap
        el.appendChild(range.extractContents())
        range.insertNode(el)
      }
      range.selectNodeContents(el)
      sel.removeAllRanges()
      sel.addRange(range)
    } else {
      // No selection вЂ” insert placeholder and select it
      el.textContent = t('input.sampleText')
      range.insertNode(el)
      range.selectNodeContents(el)
      sel.removeAllRanges()
      sel.addRange(range)
    }
    checkEmpty()
  }

  const handleLinkButton = () => {
    const sel = window.getSelection()
    if (sel?.rangeCount) savedRangeRef.current = sel.getRangeAt(0).cloneRange()
    setShowLinkInput(true)
    requestAnimationFrame(() => linkInputRef.current?.focus())
  }

  const applyLink = () => {
    const normalizedUrl = normalizeLinkUrl(linkUrl)
    if (!normalizedUrl) return
    const editor = editorRef.current
    if (!editor) return
    editor.focus()

    const sel = window.getSelection()
    if (!sel) return

    if (savedRangeRef.current) {
      sel.removeAllRanges()
      sel.addRange(savedRangeRef.current)
    }

    const range = sel.getRangeAt(0)
    const selectedText = range.toString()

    const a = document.createElement('a')
    a.href = normalizedUrl
    a.textContent = selectedText || normalizedUrl
    if (selectedText) range.deleteContents()
    range.insertNode(a)
    range.setStartAfter(a)
    range.collapse(true)
    sel.removeAllRanges()
    sel.addRange(range)

    setShowLinkInput(false)
    setLinkUrl('')
    savedRangeRef.current = null
    checkEmpty()
  }

  const cancelLink = () => {
    setShowLinkInput(false)
    setLinkUrl('')
    savedRangeRef.current = null
  }

  // в”Ђв”Ђ Pickers close on outside click в”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђ
  const isPickerOpen = showEmojiPicker || showStickerPicker

  useEffect(() => {
    if (!isPickerOpen) return
    const close = () => { setShowEmojiPicker(false); setShowStickerPicker(false) }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close() }
    const onPtr = (e: MouseEvent | TouchEvent) => {
      if (!containerRef.current?.contains(e.target as Node)) close()
    }
    document.addEventListener('keydown', onKey)
    document.addEventListener('mousedown', onPtr)
    document.addEventListener('touchstart', onPtr, { passive: true })
    return () => {
      document.removeEventListener('keydown', onKey)
      document.removeEventListener('mousedown', onPtr)
      document.removeEventListener('touchstart', onPtr)
    }
  }, [isPickerOpen, setShowEmojiPicker, setShowStickerPicker])

  // в”Ђв”Ђ Auto-focus on reply/edit в”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђ
  useEffect(() => {
    if (replyToId || editingMessageId) editorRef.current?.focus()
  }, [replyToId, editingMessageId])

  // в”Ђв”Ђв”Ђ Render в”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђ
  return (
    <div ref={containerRef} className={`safe-bottom ${sallamMode ? "bg-white/95 dark:bg-[#111b27] border-t border-slate-200 dark:border-slate-700/70 px-2 pt-2" : ""}`}>
      {(showEmojiPicker || showStickerPicker) && <EmojiStickerPicker onSelectEmoji={(emoji) => {
        const editor = editorRef.current
        if (!editor) return
        editor.focus()
        document.execCommand('insertText', false, emoji)
        checkEmpty()
      }} />}

      {/* Reply bar */}
      {replyMessage && (
        <div className="sgo-reply-preview flex items-center gap-2 px-3 py-2 glass-strong dark:glass-strong-dark border-t border-gray-200/30 dark:border-gray-700/20">
          <div className="flex-1 min-w-0">
            <p className="text-[12px] font-semibold text-brand truncate">
              {t('input.replyTo', { name: replyMessage.senderName || t('input.user') })}
            </p>
            <p className="text-[11px] text-gray-500 dark:text-gray-400 truncate">
              {replyMessage.text}
            </p>
          </div>
          <button type="button" onClick={() => startReply(null)}
            className="w-8 h-8 rounded-full flex items-center justify-center hover:bg-black/5 dark:hover:bg-white/5 transition-all">
            <X size={16} className="text-gray-500 dark:text-gray-400" />
          </button>
        </div>
      )}

      {/* Editing bar */}
      {editingMessageId && (
        <div className="sgo-edit-preview flex items-center gap-2 px-3 py-2 glass-strong dark:glass-strong-dark border-t border-gray-200/30 dark:border-gray-700/20">
          <div className="flex-1 min-w-0">
            <p className="text-[12px] font-semibold text-brand truncate">{t('input.editing')}</p>
          </div>
          <button type="button" onClick={() => startEdit(null)}
            className="w-8 h-8 rounded-full flex items-center justify-center hover:bg-black/5 dark:hover:bg-white/5 transition-all">
            <X size={16} className="text-gray-500 dark:text-gray-400" />
          </button>
        </div>
      )}

      {/* Bot reply keyboard stays above the composer until replaced or removed by the bot. */}
      {sallamMode && !isE2EEChat && replyKeyboard?.keyboard?.length &&
        !hiddenReplyKeyboardMessageIds.includes(replyKeyboardMessage?.id ?? '') && (
        <div className={`mb-2 grid gap-1.5 rounded-xl border border-slate-200 bg-slate-50/90 p-2 dark:border-slate-700 dark:bg-slate-900/60 ${replyKeyboardMessage?.replyKeyboardResize ? 'max-w-xl' : ''}`}>
          {replyKeyboard.keyboard.map((row, rowIndex) => (
            <div key={rowIndex} className="grid gap-1.5" style={{ gridTemplateColumns: `repeat(${row.length}, minmax(0, 1fr))` }}>
              {row.map((buttonText, buttonIndex) => (
                <button
                  key={`${rowIndex}:${buttonIndex}`}
                  type="button"
                  onClick={() => { void handleReplyKeyboardPress(buttonText) }}
                  disabled={replyKeyboardSending}
                  className="min-h-10 rounded-lg border border-brand/15 bg-white px-3 py-2 text-sm font-medium text-gray-800 shadow-sm transition-colors hover:bg-brand/5 active:bg-brand/10 disabled:cursor-wait disabled:opacity-60 dark:border-slate-600 dark:bg-slate-800 dark:text-gray-100 dark:hover:bg-slate-700"
                  aria-label={buttonText}
                >
                  {buttonText}
                </button>
              ))}
            </div>
          ))}
          {replyKeyboardError && (
            <p role="status" className="px-1 pt-1 text-xs text-red-600 dark:text-red-400">{replyKeyboardError}</p>
          )}
        </div>
      )}

      {/* Formatting toolbar */}
      {isFocused && !showLinkInput && !sallamMode && (
        <div className="flex items-center gap-0.5 px-3 py-1 glass-strong dark:glass-strong-dark border-t border-gray-200/30 dark:border-gray-700/20">
          <FmtBtn onActivate={() => applyFormat('bold')}   title={t('input.bold')}><Bold         size={14} /></FmtBtn>
          <FmtBtn onActivate={() => applyFormat('italic')} title={t('input.italic')}><Italic        size={14} /></FmtBtn>
          <FmtBtn onActivate={() => applyFormat('strike')} title={t('input.strike')}><Strikethrough size={14} /></FmtBtn>
          <FmtBtn onActivate={() => applyFormat('code')}   title={t('input.code')}><Code          size={14} /></FmtBtn>
          <div className="w-px h-4 bg-gray-200/60 dark:bg-gray-600/40 mx-1" />
          <FmtBtn onActivate={handleLinkButton} title={t('input.link')}><Link size={14} /></FmtBtn>
          <div className="flex-1" />
          <span className="text-[10px] text-gray-400/60 dark:text-gray-600/60 pr-1 select-none">{t('input.newLine')}</span>
        </div>
      )}

      {/* Link URL input */}
      {isFocused && showLinkInput && (
        <div className="flex items-center gap-2 px-3 py-1.5 glass-strong dark:glass-strong-dark border-t border-gray-200/30 dark:border-gray-700/20">
          <Link size={13} className="text-gray-400 shrink-0" />
          <input
            ref={linkInputRef}
            type="url"
            placeholder="https://..."
            value={linkUrl}
            onChange={(e) => setLinkUrl(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') { e.preventDefault(); applyLink() }
              if (e.key === 'Escape') cancelLink()
            }}
            className="flex-1 bg-transparent text-[13px] text-gray-900 dark:text-gray-100 placeholder-gray-400 outline-none"
          />
          <button type="button" onClick={applyLink} disabled={!linkUrl.trim()}
            className="text-[13px] font-semibold text-brand disabled:opacity-30 transition-opacity">{t('common.ok')}</button>
          <button type="button" onClick={cancelLink}>
            <X size={14} className="text-gray-400" />
          </button>
        </div>
      )}

      {commandsMenuVisible && (
        <div className="mx-3 mb-2 max-h-52 overflow-y-auto rounded-2xl border border-brand/20 bg-white/95 p-1 shadow-xl dark:border-brand/25 dark:bg-[#172331]" role="listbox" aria-label={t('bot.commands.title')}>
          {filteredCommands.map((command, index) => (
            <button key={command.command} type="button" role="option" aria-selected={index === selectedCommandIndex}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => selectBotCommand(command)}
              className={`flex w-full items-start gap-2 rounded-xl px-3 py-2 text-left ${index === selectedCommandIndex ? 'bg-brand/10' : 'hover:bg-brand/5'}`}>
              <span className="shrink-0 text-sm font-semibold text-brand">/{command.command}</span>
              <span className="min-w-0 text-xs text-gray-500 dark:text-gray-400">{command.description}</span>
            </button>
          ))}
        </div>
      )}

      {sallamMode && inlineState && (
        <div className="mx-3 mb-2 overflow-hidden rounded-2xl border border-brand/20 bg-white/95 shadow-xl dark:border-brand/25 dark:bg-[#172331]" role="region" aria-label={t('bot.inline.title')}>
          <div className="flex items-center gap-2 border-b border-black/5 px-3 py-2 dark:border-white/10">
            <Bot size={16} className="shrink-0 text-brand" />
            <span className="text-xs font-semibold text-brand">@{inlineState.username}</span>
            {inlineState.query && <span className="min-w-0 truncate text-xs text-gray-500 dark:text-gray-400">{inlineState.query}</span>}
            <span className="ml-auto text-[10px] text-gray-400">{t('bot.inline.title')}</span>
          </div>
          {inlineState.query.trim() === '' ? (
            <p className="px-3 py-3 text-xs text-gray-500 dark:text-gray-400">{t('bot.inline.enterQuery')}</p>
          ) : inlineState.loading ? (
            <div className="flex items-center gap-2 px-3 py-3 text-xs text-gray-500 dark:text-gray-400"><Loader2 size={15} className="animate-spin" />{t('bot.inline.searching')}</div>
          ) : inlineState.error ? (
            <p role="status" className="px-3 py-3 text-xs text-gray-500 dark:text-gray-400">
              {inlineState.error === 'not-found' ? t('bot.inline.notFound') : inlineState.error === 'timeout' ? t('bot.inline.timeout') : inlineState.error}
            </p>
          ) : inlineState.results.length ? (
            <div className="max-h-56 overflow-y-auto p-1">
              {inlineState.results.map((result) => (
                <button key={result.id} type="button" onClick={() => void handleSelectInlineResult(result)}
                  className="flex w-full flex-col items-start rounded-xl px-3 py-2.5 text-left transition-colors hover:bg-brand/8 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand">
                  <span className="text-sm font-semibold text-gray-900 dark:text-gray-100">{result.title}</span>
                  {result.description && <span className="mt-0.5 line-clamp-2 text-xs text-gray-500 dark:text-gray-400">{result.description}</span>}
                </button>
              ))}
            </div>
          ) : (
            <p className="px-3 py-3 text-xs text-gray-500 dark:text-gray-400">{t('bot.inline.noResults')}</p>
          )}
        </div>
      )}

      {/* Input row */}
      <div className={`flex items-end gap-2 px-2 py-2 ${sallamMode ? "sgo-chat-composer bg-transparent" : "glass-strong dark:glass-strong-dark border-t border-gray-200/30 dark:border-gray-700/20"}`}>
        <input ref={imageInputRef} type="file" accept={sallamMode ? '*/*' : 'image/*'} multiple className="hidden" onChange={handleImageChange} />

        <button type="button" onPointerDown={(event) => event.preventDefault()} onClick={() => setShowEmojiPicker(!showEmojiPicker)}
          aria-label={t('input.emoji')}
          aria-expanded={showEmojiPicker}
          className={`w-10 h-10 rounded-full flex items-center justify-center transition-all duration-200 tap-target shadow-sm ${
            showEmojiPicker
              ? 'bg-gradient-to-br from-brand/25 to-brand/15 text-brand ring-1 ring-brand/30'
              : 'bg-white/70 dark:bg-surface-variant-dark/60 text-gray-500 dark:text-gray-300 hover:bg-white dark:hover:bg-surface-dark'
          }`}>
          <Smile size={22} />
        </button>

        {sallamMode && !isE2EEChat && activeBotId && botCommands.length > 0 && (
          <button type="button" onPointerDown={(event) => event.preventDefault()} onClick={openBotCommands}
            aria-label={t('bot.commands.open')} title={t('bot.commands.open')}
            className="w-10 h-10 rounded-full flex items-center justify-center bg-white/70 dark:bg-surface-variant-dark/60 text-brand hover:bg-white dark:hover:bg-surface-dark transition-all tap-target shadow-sm">
            <span className="text-lg font-semibold">/</span>
          </button>
        )}

        <button type="button" onClick={handlePickImage}
          className="sgo-attachment-trigger w-10 h-10 rounded-full flex items-center justify-center bg-white/70 dark:bg-surface-variant-dark/60 text-gray-500 dark:text-gray-300 hover:bg-white dark:hover:bg-surface-dark transition-all duration-200 tap-target shadow-sm"
          title={sallamMode ? t('input.attach') : t('input.pickImage')}>
          <ImagePlus size={22} />
        </button>

        {/* Rich text editor */}
        <div className={`relative flex-1 rounded-[24px] px-4 py-2.5 min-h-[46px] flex items-start ${sallamMode ? "bg-slate-100 dark:bg-[#1d2a38] border border-slate-200 dark:border-slate-600/70 shadow-inner" : "bg-white/80 dark:bg-surface-variant-dark/80"}`}>
          {recording && (
            <div role="status" className="absolute inset-0 z-10 flex items-center gap-2.5 rounded-[24px] bg-slate-100 px-4 dark:bg-[#1d2a38]">
              <span className="h-2.5 w-2.5 shrink-0 animate-pulse rounded-full bg-red-500" />
              <span className="shrink-0 text-[15px] font-medium tabular-nums text-gray-900 dark:text-gray-100">{formatVoiceTime(recordSeconds)}</span>
              <span className={`min-w-0 flex-1 truncate text-[13px] ${cancelArmed ? 'font-medium text-red-500' : 'text-gray-500 dark:text-gray-400'}`}>
                {recording.locked ? t('voice.recording') : cancelArmed ? t('voice.releaseCancel') : t('voice.hold')}
              </span>
              {recording.locked && (
                <button type="button" onClick={() => finishRecording('cancel')} aria-label={t('voice.cancel')}
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-red-500 hover:bg-red-500/10">
                  <Trash2 size={18} />
                </button>
              )}
            </div>
          )}

          {/* Placeholder */}
          {isEmpty && (
            <span className="absolute top-2.5 left-4 text-[15px] text-gray-400 pointer-events-none select-none leading-relaxed">
              {t('input.placeholder')}
            </span>
          )}
          <div
            ref={editorRef}
            contentEditable
            suppressContentEditableWarning
            onInput={checkEmpty}
            onPaste={handlePaste}
            onKeyDown={handleKeyDown}
            onFocus={() => setIsFocused(true)}
            onBlur={(e) => {
              if (sallamMode && activeChatId) publishSallamTyping(activeChatId, false)
              const next = e.relatedTarget as Node | null
              if (next && containerRef.current?.contains(next)) return
              setTimeout(() => {
                const active = document.activeElement
                if (active && containerRef.current?.contains(active)) return
                if (showLinkInput) return
                setIsFocused(false)
              }, 0)
            }}
            className="rich-editor flex-1 min-w-0 min-h-[24px] max-h-[120px] overflow-y-auto bg-transparent text-[15px] text-gray-900 dark:text-gray-100 outline-none leading-relaxed whitespace-pre-wrap break-words [overflow-wrap:anywhere]"
          />
        </div>

        {recording?.locked ? (
          <button type="button" onClick={() => finishRecording('send')} aria-label={t('voice.send')}
            className="w-10 h-10 rounded-full bg-brand hover:bg-brand-dark text-white flex items-center justify-center transition-all duration-200 hover:scale-105 active:scale-95 tap-target shadow-lg shadow-brand/25">
            <Send size={18} />
          </button>
        ) : !isEmpty && !recording ? (
          <button type="button" onPointerDown={(event) => event.preventDefault()} onClick={handleSend}
            className="w-10 h-10 rounded-full bg-brand hover:bg-brand-dark text-white flex items-center justify-center transition-all duration-200 hover:scale-105 active:scale-95 tap-target shadow-lg shadow-brand/25">
            <Send size={18} />
          </button>
        ) : (
          <button type="button"
            aria-label={t('voice.record')}
            title={t('voice.record')}
            onPointerDown={handleMicDown}
            onPointerMove={handleMicMove}
            onPointerUp={handleMicUp}
            onPointerCancel={handleMicUp}
            onContextMenu={(event) => event.preventDefault()}
            style={{ touchAction: 'none' }}
            className={`w-10 h-10 rounded-full flex items-center justify-center transition-all tap-target select-none ${
              recording
                ? (cancelArmed ? 'bg-gray-400 text-white scale-110' : 'bg-red-500 text-white scale-125 shadow-lg shadow-red-500/30')
                : 'text-gray-500 dark:text-gray-400 hover:bg-black/5 dark:hover:bg-white/5'
            }`}>
            <Mic size={22} />
          </button>
        )}
      </div>
    </div>
  )
}



