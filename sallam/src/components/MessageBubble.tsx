import { format } from 'date-fns'
import { useT } from '@/lib/i18n'
import clsx from 'clsx'
import { Check, CheckCheck, Copy, Download, FileText, Archive, Table, Presentation, Code, Reply, LoaderCircle, Image as ImageIcon, RefreshCw, Users, ArrowRight, Link2, Lock } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { Message, Reaction, ReactionType } from '@/types'
import { useChatStore } from '@/store/chatStore'
import { answerSallamBotCallback, downloadSallamAttachment, joinSallamGroupByInvite, readSallamSession, voteSallamPoll } from '@/lib/sallam-api'
import VoicePlayer from './VoicePlayer'
import { translateSallamText, type TranslationLanguage } from '@/lib/sallam-api'
import { detectLanguage } from '@/lib/language-detector'
import { acquireMediaObjectUrl, peekMediaObjectUrl, releaseMediaObjectUrl, retainMediaObjectUrl } from '@/lib/media-url-cache'
import { useUserSettingsStore } from '@/store/userSettingsStore'
import { isSallamStickerImage } from '@/lib/sallam-sticker'

// в”Ђв”Ђв”Ђ Markdown renderer в”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђ

type AttachmentFileKind = 'PDF' | 'WORD' | 'SHEET' | 'SLIDES' | 'ARCHIVE' | 'CODE' | 'FILE'

function getAttachmentFileKind(fileName: string, mimeType: string): AttachmentFileKind {
  const normalizedName = fileName.toLowerCase()
  const extension = normalizedName.includes('.') ? normalizedName.slice(normalizedName.lastIndexOf('.') + 1) : ''
  if (mimeType === 'application/pdf' || extension === 'pdf') return 'PDF'
  if (['doc', 'docx', 'odt', 'rtf'].includes(extension) || mimeType.includes('word') || mimeType.includes('rtf')) return 'WORD'
  if (['xls', 'xlsx', 'csv', 'ods'].includes(extension) || mimeType.includes('spreadsheet') || mimeType.includes('excel') || mimeType === 'text/csv') return 'SHEET'
  if (['ppt', 'pptx', 'odp'].includes(extension) || mimeType.includes('presentation') || mimeType.includes('powerpoint')) return 'SLIDES'
  if (['zip', 'rar', '7z', 'tar', 'gz', 'bz2'].includes(extension) || mimeType.includes('zip') || mimeType.includes('rar') || mimeType.includes('compressed')) return 'ARCHIVE'
  if (['js', 'ts', 'jsx', 'tsx', 'json', 'xml', 'html', 'css', 'md', 'py', 'java', 'c', 'cpp'].includes(extension) || mimeType.startsWith('text/')) return 'CODE'
  return 'FILE'
}

function formatAttachmentSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

type Seg =
  | { t: 'text'; v: string }
  | { t: 'bold'; v: string }
  | { t: 'italic'; v: string }
  | { t: 'strike'; v: string }
  | { t: 'code'; v: string }
  | { t: 'link'; v: string; url: string }

function normalizeLinkUrl(rawUrl: string): string {
  const url = rawUrl.trim()
  if (!url) return ''
  if (/^(https?:\/\/|mailto:|tel:)/i.test(url)) return url
  return `https://${url}`
}

function parseMarkdown(input: string): Seg[] {
  interface RawSpan { start: number; end: number; seg: Seg }
  const raw: RawSpan[] = []

  const add = (re: RegExp, build: (m: RegExpExecArray) => Seg) => {
    for (const m of input.matchAll(re))
      raw.push({ start: m.index!, end: m.index! + m[0].length, seg: build(m) })
  }

  add(/`([^`\n]+?)`/g,                                              (m) => ({ t: 'code',   v: m[1] }))
  add(/\*\*([^*\n]+?)\*\*/g,                                        (m) => ({ t: 'bold',   v: m[1] }))
  add(/__([^_\n]+?)__/g,                                            (m) => ({ t: 'bold',   v: m[1] }))
  add(/(?<!\*)\*(?!\*)([^*\n]+?)(?<!\*)\*(?!\*)/g,                  (m) => ({ t: 'bold',   v: m[1] }))
  add(/(?<!_)_(?!_)([^_\n]+?)(?<!_)_(?!_)/g,                       (m) => ({ t: 'italic', v: m[1] }))
  add(/~~([^~\n]+?)~~/g,                                            (m) => ({ t: 'strike', v: m[1] }))
  add(/\[([^\]\n]*?)\]\(([^)\n]+?)\)/g, (m) => ({ t: 'link', v: m[1] || m[2], url: m[2] }))

  if (!raw.length) return [{ t: 'text', v: input }]

  raw.sort((a, b) => a.start - b.start || b.end - a.end)
  const spans: RawSpan[] = []
  let cursor = 0
  for (const s of raw) {
    if (s.start >= cursor) { spans.push(s); cursor = s.end }
  }

  const segs: Seg[] = []
  let pos = 0
  for (const s of spans) {
    if (s.start > pos) segs.push({ t: 'text', v: input.slice(pos, s.start) })
    segs.push(s.seg)
    pos = s.end
  }
  if (pos < input.length) segs.push({ t: 'text', v: input.slice(pos) })
  return segs
}

function renderHighlightedText(value: string, query?: string) {
  const needle = query?.trim()
  if (!needle) return value
  const lowerValue = value.toLowerCase()
  const lowerNeedle = needle.toLowerCase()
  const parts: React.ReactNode[] = []
  let cursor = 0
  let matchIndex = 0
  while (cursor < value.length) {
    const found = lowerValue.indexOf(lowerNeedle, cursor)
    if (found < 0) break
    if (found > cursor) parts.push(value.slice(cursor, found))
    parts.push(<mark key={matchIndex++} className="rounded bg-amber-300/60 px-0.5 font-medium text-inherit dark:bg-amber-500/40">{value.slice(found, found + needle.length)}</mark>)
    cursor = found + needle.length
  }
  if (cursor < value.length) parts.push(value.slice(cursor))
  return parts
}

function MarkdownText({
  text,
  className,
  highlightQuery,
  copiedCodeIndex,
  onCopyCode,
}: {
  text: string
  className?: string
  highlightQuery?: string
  copiedCodeIndex: number | null
  onCopyCode: (code: string, index: number) => void
}) {
  const segs = parseMarkdown(text)
  const hasFormatting = segs.some((s) => s.t !== 'text')

  if (!hasFormatting) {
    return <p className={className}>{renderHighlightedText(text, highlightQuery)}</p>
  }

  return (
    <div className={className}>
      {segs.map((seg, i) => {
        if (seg.t === 'text')   return <span key={i}>{renderHighlightedText(seg.v, highlightQuery)}</span>
        if (seg.t === 'bold')   return <strong key={i}>{seg.v}</strong>
        if (seg.t === 'italic') return <em key={i}>{seg.v}</em>
        if (seg.t === 'strike') return <del key={i}>{seg.v}</del>
        if (seg.t === 'code') {
          return (
            <button
              key={i}
              type="button"
              onClick={(event) => {
                event.stopPropagation()
                onCopyCode(seg.v, i)
              }}
              className="group relative my-1 block w-full rounded-lg border border-black/10 dark:border-white/10 bg-black/5 dark:bg-white/10 px-2.5 py-2 text-left"
            >
              <span className="absolute right-2 top-2 text-gray-500 dark:text-gray-400 opacity-0 transition-opacity group-hover:opacity-100">
                {copiedCodeIndex === i ? <Check size={13} /> : <Copy size={13} />}
              </span>
              <code className="block overflow-x-auto whitespace-pre-wrap break-all text-[13px] font-mono">{seg.v}</code>
            </button>
          )
        }
        if (seg.t === 'link') {
          const href = normalizeLinkUrl(seg.url)
          const label = seg.v || href
          return <a key={i} href={href} target="_blank" rel="noopener noreferrer" className="text-brand underline underline-offset-2 hover:opacity-80">{label}</a>
        }
        return null
      })}
    </div>
  )
}

// в”Ђв”Ђв”Ђ Message Bubble в”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђ

function extractGroupInvite(text: string): { code: string; url: string } | null {
  const match = text.match(/https?:\/\/[^\s<>"']+\/invite\/([A-Za-z0-9_-]{16,64})/i)
  if (!match) return null
  try {
    const url = new URL(match[0].replace(/[),.!?;]+$/, ''))
    if (!['sallam-go.lovable.app', 'sallam.lovable.app'].includes(url.hostname.toLowerCase())) return null
    const code = url.pathname.match(/^\/invite\/([A-Za-z0-9_-]{16,64})\/?$/)?.[1]
    return code ? { code, url: url.toString() } : null
  } catch { return null }
}

function GroupInviteCard({ invite }: { invite: { code: string; url: string } }) {
  const [joining, setJoining] = useState(false)
  const [joined, setJoined] = useState(false)
  const [error, setError] = useState('')
  const handleJoin = async (event: React.MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation()
    if (joining || joined) return
    setJoining(true); setError('')
    try {
      const result = await joinSallamGroupByInvite(invite.code)
      await useChatStore.getState().initFromSallam()
      useChatStore.setState({ activeChatId: result.conversationId, view: 'chat' })
      await useChatStore.getState().loadSallamMessages(result.conversationId)
      setJoined(true)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Не удалось вступить в группу. Проверьте ссылку и попробуйте снова.')
    } finally { setJoining(false) }
  }
  const handleCopy = async (event: React.MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation()
    try { await navigator.clipboard.writeText(invite.url) }
    catch { setError('Не удалось скопировать ссылку.') }
  }
  return (
    <div className="my-1 w-[min(280px,70vw)] overflow-hidden rounded-2xl border border-brand/20 bg-white/75 shadow-sm dark:border-brand/25 dark:bg-slate-900/50" onClick={(event) => event.stopPropagation()}>
      <div className="flex items-center gap-3 bg-brand/10 px-3.5 py-3">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-brand text-white"><Users size={20} /></span>
        <span className="min-w-0">
          <span className="block text-sm font-semibold text-gray-900 dark:text-gray-100">Приглашение в группу SALLAM</span>
          <span className="block text-[11px] text-gray-500 dark:text-gray-400">Групповой чат · ссылка-приглашение</span>
        </span>
      </div>
      <div className="px-3.5 py-3">
        <p className="mb-3 break-all text-[11px] leading-relaxed text-gray-500 dark:text-gray-400">{invite.url}</p>
        <div className="flex gap-2">
          <button type="button" onClick={handleJoin} disabled={joining || joined} className="flex min-h-10 flex-1 items-center justify-center gap-2 rounded-xl bg-brand px-3 text-xs font-semibold text-white disabled:opacity-60">
            {joining ? <LoaderCircle size={15} className="animate-spin" /> : joined ? <Check size={15} /> : <ArrowRight size={15} />}
            {joining ? 'Вступаем…' : joined ? 'Группа открыта' : 'Вступить в группу'}
          </button>
          <button type="button" onClick={handleCopy} aria-label="Скопировать ссылку приглашения" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-gray-200 text-gray-600 dark:border-gray-700 dark:text-gray-300"><Link2 size={16} /></button>
        </div>
        {error && <p role="alert" className="mt-2 text-[11px] text-red-600 dark:text-red-400">{error}</p>}
      </div>
    </div>
  )
}

interface MessageBubbleProps {
  highlightQuery?: string
  message: Message
  isOwn: boolean
  showTail: boolean
  onLongPress: () => void
  onReactionSelect: (emoji: ReactionType) => void
  /** Swiping the message to the right starts a reply. */
  onSwipeReply?: () => void
  /** Tapping the message opens its menu instead of the reaction row. */
  menuOnTap?: boolean
  highlighted?: boolean
}

export const QUICK_REACTIONS: ReactionType[] = ['❤️', '🔥', '😂', '👍', '😮', '😢']

function PollCard({ poll, disabled }: { poll: NonNullable<Message['poll']>; disabled?: boolean }) {
  const t = useT()
  const [selected, setSelected] = useState<number[]>([])
  const [currentPoll, setCurrentPoll] = useState(poll)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => setCurrentPoll(poll), [poll])
  const total = currentPoll.totalVoterCount
  const toggle = (index: number) => {
    if (currentPoll.isClosed || busy || disabled) return
    setSelected((value) => currentPoll.allowsMultipleAnswers
      ? value.includes(index) ? value.filter((item) => item !== index) : [...value, index]
      : [index])
  }
  const submit = async () => {
    if (!selected.length || busy || currentPoll.isClosed || disabled) return
    setBusy(true); setError('')
    try {
      const result = await voteSallamPoll(currentPoll.id, selected)
      setCurrentPoll({
        ...currentPoll,
        options: result.options,
        isClosed: result.is_closed,
        totalVoterCount: result.total_voter_count,
      })
      setSelected([])
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('poll.error'))
    } finally { setBusy(false) }
  }
  return (
    <section className="my-2 w-[min(320px,75vw)] rounded-xl border border-brand/20 bg-white/70 p-3 dark:bg-slate-900/50" aria-label={t('poll.title')}>
      <div className="mb-2 flex items-center gap-2 text-xs font-semibold text-brand"><span aria-hidden >📊</span> {t('poll.title')}</div>
      <p className="mb-3 text-sm font-semibold text-gray-900 dark:text-gray-100">{currentPoll.question}</p>
      <div className="space-y-2">
        {currentPoll.options.map((option, index) => {
          const count = option.voter_count || 0
          const percent = total > 0 ? Math.round(count / Math.max(1, total) * 100) : 0
          const chosen = selected.includes(index)
          return (
            <button key={index} type="button" disabled={currentPoll.isClosed || busy || disabled}
              onClick={(event) => { event.stopPropagation(); toggle(index) }}
              className={clsx('relative flex min-h-10 w-full items-center justify-between overflow-hidden rounded-lg border px-3 py-2 text-left text-xs', chosen ? 'border-brand bg-brand/10' : 'border-gray-200 dark:border-gray-700', (currentPoll.isClosed || total > 0) && 'cursor-default')}>
              {(currentPoll.isClosed || total > 0) && <span className="absolute inset-y-0 left-0 bg-brand/10" style={{ width: `${percent}%` }} />}
              <span className="relative z-10 flex items-center gap-2"><span className={clsx('h-3.5 w-3.5 rounded-full border', chosen ? 'border-brand bg-brand' : 'border-gray-400')} />{option.text}</span>
              <span className="relative z-10 text-gray-500">{count} · {percent}%</span>
            </button>
          )
        })}
      </div>
      {!currentPoll.isClosed && !disabled && <button type="button" disabled={!selected.length || busy} onClick={(event) => { event.stopPropagation(); void submit() }} className="mt-3 flex min-h-9 w-full items-center justify-center rounded-lg bg-brand px-3 text-xs font-semibold text-white disabled:opacity-50">{busy ? t('poll.submitting') : t('poll.vote')}</button>}
      <div className="mt-2 flex items-center justify-between text-[10px] text-gray-500"><span>{currentPoll.totalVoterCount} {t('poll.votes')}{currentPoll.allowsMultipleAnswers ? ` · ${t('poll.multiple')}` : ''}</span><span>{currentPoll.isClosed ? t('poll.closed') : t('poll.open')}</span></div>
      {error && <p role="alert" className="mt-2 text-[11px] text-red-600">{error}</p>}
    </section>
  )
}

export default function MessageBubble({
  message,
  isOwn,
  showTail,
  onLongPress,
  onReactionSelect,
  onSwipeReply,
  menuOnTap = false,
  highlighted = false,
  highlightQuery = '',
}: MessageBubbleProps) {
  const { setFullscreenImage, emojiStyle, chats } = useChatStore()
  const isGroupMessage = chats.some((chat) => chat.id === message.chatId && chat.isGroup)
  const t = useT()
  const language = useUserSettingsStore((state) => state.language) as TranslationLanguage
  const [translatedText, setTranslatedText] = useState<string | null>(null)
  const [translationBusy, setTranslationBusy] = useState(false)
  const [showOriginal, setShowOriginal] = useState(false)
  const [showReactionPicker, setShowReactionPicker] = useState(false)
  const [callbackBusy, setCallbackBusy] = useState<string | null>(null)
  const [callbackNotice, setCallbackNotice] = useState<string | null>(null)
  const [copiedCodeIndex, setCopiedCodeIndex] = useState<number | null>(null)

  useEffect(() => {
    const handleCallbackAnswer = (event: Event) => {
      const detail = (event as CustomEvent<{
        messageId?: string; text?: string | null; showAlert?: boolean;
      }>).detail
      if (!detail || detail.messageId !== message.id) return
      const answerText = typeof detail.text === 'string' ? detail.text : ''
      setCallbackNotice(answerText || 'Бот обработал действие')
      setCallbackBusy(null)
      if (detail.showAlert && answerText) window.alert(answerText)
    }
    window.addEventListener('sallam-bot-callback-answer', handleCallbackAnswer)
    return () => window.removeEventListener('sallam-bot-callback-answer', handleCallbackAnswer)
  }, [message.id])
  const [attachmentUrls, setAttachmentUrls] = useState<Record<string, string>>(() => {
    if (message.isEncrypted) return {}
    const userId = readSallamSession()?.userId || 'anonymous'
    return Object.fromEntries((message.attachments || [])
      .filter((item) => !item.localUrl && !item.id.startsWith('local:') && (item.mimeType.startsWith('image/') || item.mimeType.startsWith('video/')))
      .flatMap((item) => {
        const url = peekMediaObjectUrl(`attachment:${userId}:${item.id}`)
        return url ? [[item.id, url]] : []
      }))
  })
  const [attachmentLoadErrors, setAttachmentLoadErrors] = useState<Record<string, boolean>>({})
  const attachmentIdsKey = `${message.isEncrypted ? 'e2ee' : 'plain'}:${(message.attachments || []).filter((item) => !message.isEncrypted && !item.localUrl && !item.id.startsWith('local:') && (item.mimeType.startsWith('image/') || item.mimeType.startsWith('video/'))).map((item) => item.id).join('|')}`

  useEffect(() => {
    let cancelled = false
    const acquiredKeys: string[] = []
    const imageAttachments = message.isEncrypted ? [] : (message.attachments || []).filter((item) => !item.localUrl && !item.id.startsWith('local:') && (item.mimeType.startsWith('image/') || item.mimeType.startsWith('video/')))
    setAttachmentLoadErrors({})
    void Promise.all(imageAttachments.map(async (item) => {
      const cacheKey = `attachment:${readSallamSession()?.userId || 'anonymous'}:${item.id}`
      const retainedUrl = retainMediaObjectUrl(cacheKey)
      if (retainedUrl) {
        acquiredKeys.push(cacheKey)
        return [item.id, retainedUrl] as const
      }
      try {
        const blob = await downloadSallamAttachment(item.id)
        if (cancelled) return null
        const url = acquireMediaObjectUrl(cacheKey, blob)
        acquiredKeys.push(cacheKey)
        return [item.id, url] as const
      } catch (error) {
        console.error('SALLAM attachment download failed:', error)
        if (!cancelled) setAttachmentLoadErrors((current) => ({ ...current, [item.id]: true }))
        return null
      }
    })).then((entries) => {
      // Cleanup owns every acquired reference, including retained URLs. Do not
      // release again here when cancelled: that would decrement the same ref twice.
      if (!cancelled) setAttachmentUrls(Object.fromEntries(entries.filter((entry): entry is readonly [string, string] => !!entry)))
    })
    return () => {
      cancelled = true
      acquiredKeys.forEach(releaseMediaObjectUrl)
    }
  }, [attachmentIdsKey])

  const [downloadingIds, setDownloadingIds] = useState<Record<string, boolean>>({})

  const getAttachmentBlob = async (attachment: { id: string; localUrl?: string; mimeType: string }) => {
    if (attachment.localUrl) return await (await fetch(attachment.localUrl)).blob()
    return await downloadSallamAttachment(attachment.id)
  }

  const handleDownload = async (attachment: { id: string; fileName: string; mimeType: string; localUrl?: string }) => {
    if (downloadingIds[attachment.id]) return
    setDownloadingIds((current) => ({ ...current, [attachment.id]: true }))
    try {
      const rawBlob = await getAttachmentBlob(attachment)
      const blob = new Blob([rawBlob], { type: attachment.mimeType || 'application/octet-stream' })
      const nav = window.navigator as Navigator & { canShare?: (data?: { files?: File[] }) => boolean; share?: (data?: { files?: File[]; title?: string }) => Promise<void> }
      if (typeof nav.canShare === 'function' && typeof nav.share === 'function' && typeof File !== 'undefined') {
        try {
          const file = new File([blob], attachment.fileName, { type: blob.type })
          if (nav.canShare({ files: [file] })) {
            await nav.share({ files: [file], title: attachment.fileName })
            return
          }
        } catch (shareError) {
          if ((shareError as Error)?.name === 'AbortError') return
        }
      }
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = attachment.fileName
      link.rel = 'noopener noreferrer'
      document.body.appendChild(link)
      link.click()
      document.body.removeChild(link)
      window.setTimeout(() => URL.revokeObjectURL(url), 60000)
    } catch (error) {
      console.error('SALLAM attachment download failed:', error)
      window.alert('Не удалось скачать файл. Попробуйте еще раз.')
    } finally {
      setDownloadingIds((current) => ({ ...current, [attachment.id]: false }))
    }
  }

  const handleOpenPdf = async (attachment: { id: string; fileName: string; mimeType: string; localUrl?: string }) => {
    const popup = window.open('about:blank', '_blank')
    try {
      const blob = await getAttachmentBlob(attachment)
      const url = URL.createObjectURL(new Blob([blob], { type: 'application/pdf' }))
      if (popup) popup.location.href = url
      else window.open(url, '_blank', 'noopener,noreferrer')
      window.setTimeout(() => URL.revokeObjectURL(url), 60000)
    } catch (error) {
      popup?.close()
      console.error('SALLAM PDF preview failed:', error)
      window.alert('Не удалось открыть PDF. Попробуйте скачать файл.')
    }
  }

  const copyText = async (value: string) => {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value)
      return
    }
    const ta = document.createElement('textarea')
    ta.value = value
    ta.style.position = 'fixed'
    ta.style.opacity = '0'
    document.body.appendChild(ta)
    ta.focus()
    ta.select()
    document.execCommand('copy')
    document.body.removeChild(ta)
  }

  const handleCopyCode = (code: string, index: number) => {
    void copyText(code).then(() => {
      setCopiedCodeIndex(index)
      window.setTimeout(() => setCopiedCodeIndex((current) => (current === index ? null : current)), 1200)
    }).catch(() => {})
  }

  // Quick reaction handlers
  const [swipeOffset, setSwipeOffset] = useState(0)
  const touchRef = useRef<{ x: number; y: number; timer: number | null; swiping: boolean } | null>(null)
  const SWIPE_REPLY_PX = 56

  const clearLongPress = () => {
    const touch = touchRef.current
    if (touch?.timer != null) { window.clearTimeout(touch.timer); touch.timer = null }
  }

  const handleTouchStart = (event: React.TouchEvent) => {
    const point = event.touches[0]
    if (!point) return
    touchRef.current = {
      x: point.clientX, y: point.clientY, swiping: false,
      timer: window.setTimeout(() => { if (touchRef.current) touchRef.current.timer = null; onLongPress() }, 500),
    }
  }

  const handleTouchMove = (event: React.TouchEvent) => {
    const touch = touchRef.current
    const point = event.touches[0]
    if (!touch || !point) return
    const dx = point.clientX - touch.x
    const dy = point.clientY - touch.y
    if (Math.abs(dx) > 8 || Math.abs(dy) > 8) clearLongPress()
    if (!onSwipeReply) return
    // Only a clearly horizontal move to the right counts; vertical moves scroll the chat.
    if (!touch.swiping && dx > 12 && Math.abs(dx) > Math.abs(dy) * 1.5) touch.swiping = true
    if (touch.swiping) setSwipeOffset(Math.max(0, Math.min(72, dx)))
  }

  const handleTouchEnd = () => {
    clearLongPress()
    const reached = swipeOffset >= SWIPE_REPLY_PX
    touchRef.current = null
    setSwipeOffset(0)
    if (reached) onSwipeReply?.()
  }

  if (message.kind === 'SYSTEM') {
    return (
      <div className="sgo-system-message flex w-full justify-center py-1.5" aria-live="polite">
        <div className="sgo-system-message-chip max-w-[88%] rounded-full border border-black/5 dark:border-white/10 bg-black/5 dark:bg-white/10 px-3.5 py-1.5 text-center text-[11px] leading-relaxed text-gray-600 dark:text-gray-300 shadow-sm">
          {message.text}
        </div>
      </div>
    )
  }

  return (
    <div
      className={clsx('relative flex', isOwn ? 'justify-end' : 'justify-start', 'animate-slide-up')}
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
      onTouchCancel={handleTouchEnd}
      onContextMenu={(event) => { if (menuOnTap) { event.preventDefault(); onLongPress() } }}
      style={swipeOffset ? { transform: `translateX(${swipeOffset}px)` } : { transition: 'transform 160ms ease-out' }}
    >
      {swipeOffset > 0 && (
        <span
          aria-hidden
          className="absolute left-0 flex h-8 w-8 -translate-x-10 items-center justify-center self-center rounded-full bg-brand/15 text-brand"
          style={{ opacity: Math.min(1, swipeOffset / SWIPE_REPLY_PX) }}
        >
          <Reply size={16} />
        </span>
      )}
      <div
        id={`msg-${message.id}`}
        className={clsx(
          'sgo-message-bubble relative max-w-[78%] px-3.5 pt-2.5 pb-2 transition-all duration-500',
          highlighted && 'ring-2 ring-brand/50 bg-brand/10 shadow-[0_0_0_5px_rgba(59,130,246,0.10)]',
          isOwn
            ? 'sgo-message-bubble-own bg-gradient-to-br from-bubble-own to-[#e0e7ff] dark:from-bubble-own-dark dark:to-[#234365] rounded-bubble rounded-br-[6px]'
            : 'sgo-message-bubble-peer bg-white dark:bg-bubble-peer-dark rounded-bubble rounded-bl-[6px] shadow-bubble border border-gray-100/40 dark:border-gray-700/20',
          showTail && isOwn && 'rounded-br-[16px]',
          showTail && !isOwn && 'rounded-bl-[16px]'
        )}
        onClick={() => { if (menuOnTap) onLongPress(); else setShowReactionPicker((prev) => !prev) }}
      >
        {showReactionPicker && (
          <div
            className={clsx(
              'sgo-message-reaction-picker absolute -top-12 z-20 rounded-full px-2 py-1.5 bg-white/95 dark:bg-surface-dark/95 border border-gray-200/70 dark:border-gray-700/50 shadow-xl flex items-center gap-1.5',
              isOwn ? 'right-0' : 'left-0',
            )}
            onClick={(event) => event.stopPropagation()}
          >
            {QUICK_REACTIONS.map((emoji) => (
              <button
                key={emoji}
                type="button"
                onClick={() => {
                  onReactionSelect(emoji)
                  setShowReactionPicker(false)
                }}
                className={`w-8 h-8 rounded-full flex items-center justify-center transition-all ${
                  emojiStyle === 'classic'
                    ? 'text-base hover:bg-black/5 dark:hover:bg-white/10'
                    : 'text-sm hover:bg-black/5 dark:hover:bg-white/10'
                }`}
              >
                {emoji}
              </button>
            ))}
          </div>
        )}

        {/* Tail SVG */}
        {showTail && (
          <span
            className={clsx(
              'absolute bottom-0 w-3 h-3',
              isOwn
                ? 'right-[-6px] text-bubble-own dark:text-bubble-own-dark'
                : 'left-[-6px] text-white dark:text-bubble-peer-dark'
            )}
          >
            <svg viewBox="0 0 11 20" fill="currentColor" width="11" height="20" className={clsx(isOwn ? '' : 'scale-x-[-1]')}>
              <path d="M10 0 Q10 20 0 20 Q5 20 10 10 Z" />
            </svg>
          </span>
        )}

        {isGroupMessage && !isOwn && message.senderName && (
          <div className="mb-1 text-[11px] font-semibold tracking-wide text-brand">
            {message.senderName}
          </div>
        )}

        {message.isForwarded && (
          <div className="sgo-forwarded-label mb-1 flex items-center gap-1.5 text-[11px] font-medium italic text-gray-500 dark:text-gray-400 select-none">
            <span className="not-italic text-[12px]">↪️</span><span>Переслано</span>
          </div>
        )}

        {/* Reply */}
        {message.replyTo && (
          <div className="sgo-quoted-reply mb-2 pl-2.5 py-1.5 pr-1.5 rounded-lg border-l-[3px] border-brand/50 bg-brand/5 dark:bg-brand/10">
            <p className="text-[11px] text-brand font-semibold truncate">{message.replyTo.senderName}</p>
            <p className="text-[11px] text-gray-500 dark:text-gray-400 truncate">{message.replyTo.text}</p>
          </div>
        )}

        {/* Sticker */}
        {message.stickerId && (
          <div className="mb-1 flex min-h-16 max-w-[220px] items-center justify-center select-none">
            {isSallamStickerImage(message.stickerId) ? (
              <img
                src={message.stickerId}
                alt="Стикер"
                loading="lazy"
                className="max-h-[180px] max-w-[180px] object-contain"
                draggable={false}
              />
            ) : (
              <span className="text-[64px] leading-none">{message.stickerId}</span>
            )}
          </div>
        )}

        {/* Image */}
        {message.imageUrl && (
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation()
              setFullscreenImage(message.imageUrl || null)
            }}
            className="sgo-media-image mb-2 rounded-xl overflow-hidden cursor-zoom-in block"
          >
            <img
              src={message.imageUrl}
              alt=""
              className="max-w-[260px] max-h-[260px] object-contain rounded-xl"
              loading="lazy"
            />
          </button>
        )}

        {/* SALLAM private attachments */}
        {message.isEncrypted && !!message.attachments?.length && (
          <div className="mb-1 flex items-center gap-1 text-[10px] font-medium text-emerald-600 dark:text-emerald-400">
            <Lock size={11} /> Сквозное шифрование
          </div>
        )}
        {message.attachments?.map((attachment) => {
          // Older or partially synced messages may not include a MIME type.
          // Treat an absent/invalid value as a generic file instead of crashing the whole chat.
          const mimeType = typeof attachment.mimeType === 'string' ? attachment.mimeType : ''
          const imageUrl = attachment.localUrl || attachmentUrls[attachment.id]
          // Never expose the raw R2 ciphertext as a downloadable "file" while an E2EE
          // attachment is waiting for its authenticated Signal payload to be decrypted.
          if (message.isEncrypted && !attachment.localUrl) {
            return (
              <div key={attachment.id} className="mb-2 flex items-center gap-2 rounded-xl border border-emerald-500/20 bg-emerald-500/5 px-3 py-3 text-xs text-emerald-700 dark:text-emerald-300">
                <Lock size={15} />
                <LoaderCircle size={14} className="animate-spin" />
                Расшифровка защищённого вложения…
              </div>
            )
          }
          if (mimeType.startsWith('audio/')) {
            return <VoicePlayer key={attachment.id} attachmentId={attachment.id.startsWith('local:') ? undefined : attachment.id} directUrl={attachment.localUrl} isOwn={isOwn} />
          }
          if (mimeType.startsWith('video/')) {
            const videoUrl = attachment.localUrl || attachmentUrls[attachment.id]
            return videoUrl
              ? <video key={attachment.id} src={videoUrl} controls preload="metadata" playsInline className="sgo-media-video mb-2 max-w-[260px] max-h-[260px] rounded-xl" />
              : <div key={attachment.id} className="mb-2 flex items-center gap-2 rounded-xl bg-black/5 px-3 py-2 text-xs text-gray-500"><LoaderCircle size={14} className="animate-spin" /> Загружается видео</div>
          }
          if (mimeType.startsWith('image/')) {
            if (!imageUrl) return (
              <div key={attachment.id} role="status" aria-live="polite" className="mb-2 w-[min(260px,70vw)] overflow-hidden rounded-xl border border-black/10 bg-black/[0.035] dark:border-white/10 dark:bg-white/[0.045]">
                <div className="relative flex h-[116px] items-center justify-center overflow-hidden bg-slate-200/70 dark:bg-slate-700/40">
                  <div className="absolute inset-0 animate-pulse bg-gradient-to-r from-transparent via-white/35 to-transparent dark:via-white/10" />
                  <ImageIcon size={34} className="relative text-gray-400 dark:text-gray-500" />
                  <span className="absolute bottom-2 right-2 flex items-center gap-1.5 rounded-full bg-black/55 px-2 py-1 text-[10px] font-medium text-white">
                    {attachmentLoadErrors[attachment.id] ? <RefreshCw size={12} /> : <LoaderCircle size={12} className="animate-spin" />}
                    {attachmentLoadErrors[attachment.id] ? 'Не загрузилось' : 'Загружается'}
                  </span>
                </div>
                <div className="flex items-center gap-2 px-3 py-2.5">
                  <ImageIcon size={16} className="shrink-0 text-brand" />
                  <span className="min-w-0 flex-1">
                    <span className="block text-[12px] font-medium text-gray-700 dark:text-gray-200">{attachmentLoadErrors[attachment.id] ? 'Фото не загрузилось' : 'Фото'}</span>
                    <span className="block truncate text-[10px] text-gray-500">{attachment.fileName} · {formatAttachmentSize(attachment.sizeBytes)}</span>
                  </span>
                  {attachmentLoadErrors[attachment.id] ? (
                    <button type="button" onClick={(event) => { event.stopPropagation(); setAttachmentLoadErrors((current) => ({ ...current, [attachment.id]: false })); void downloadSallamAttachment(attachment.id).then((blob) => { const url = URL.createObjectURL(blob); setAttachmentUrls((current) => ({ ...current, [attachment.id]: url })) }).catch(() => setAttachmentLoadErrors((current) => ({ ...current, [attachment.id]: true }))) }} className="shrink-0 rounded-full bg-brand px-2.5 py-1 text-[10px] font-semibold text-white">Повторить</button>
                  ) : <span className="text-[10px] text-gray-500">Откроется автоматически</span>}
                </div>
              </div>
            )
            return (
              <button key={attachment.id} type="button" onClick={(event) => { event.stopPropagation(); setFullscreenImage(imageUrl) }} className="sgo-media-image mb-2 rounded-xl overflow-hidden cursor-zoom-in block">
                <span className="relative block">
                  <img src={imageUrl} alt={attachment.fileName} className="max-w-[260px] max-h-[260px] object-contain rounded-xl" loading="lazy" />
                  {message.deliveryStatus === 'SENDING' && <span className="absolute inset-0 flex items-center justify-center bg-black/20"><LoaderCircle size={24} className="animate-spin text-white" /></span>}
                </span>
                <span className="block px-1 pt-1 text-left text-[10px] text-gray-500">{attachment.fileName} · {formatAttachmentSize(attachment.sizeBytes)}</span>
              </button>
            )
          }
          const fileKind = getAttachmentFileKind(attachment.fileName, mimeType)
          const FileKindIcon = fileKind === 'ARCHIVE' ? Archive
            : fileKind === 'SHEET' ? Table
              : fileKind === 'SLIDES' ? Presentation
                : fileKind === 'CODE' ? Code : FileText
          const fileKindLabel = ({ PDF: 'PDF', WORD: 'ДОКУМЕНТ', SHEET: 'ТАБЛИЦА', SLIDES: 'ПРЕЗЕНТАЦИЯ', ARCHIVE: 'АРХИВ', CODE: 'ТЕКСТ / КОД', FILE: 'ФАЙЛ' } as const)[fileKind]
          return (
            <div key={attachment.id} className="sgo-media-file mb-2 flex items-center gap-3 rounded-xl border border-black/10 dark:border-white/10 bg-black/5 dark:bg-white/5 px-3 py-2.5 text-left">
              <FileKindIcon size={22} className="shrink-0 text-brand" />
              <button type="button" onClick={(event) => { event.stopPropagation(); if (mimeType === 'application/pdf' || fileKind === 'PDF') void handleOpenPdf(attachment); else void handleDownload(attachment) }} className="min-w-0 flex-1 text-left">
                <span className="block truncate text-[13px]">{attachment.fileName}</span>
                <span className="block text-[10px] text-gray-500">{fileKindLabel} · {formatAttachmentSize(attachment.sizeBytes)}</span>
              </button>
              {mimeType === 'application/pdf' && <button type="button" title="Открыть PDF" onClick={(event) => { event.stopPropagation(); void handleOpenPdf(attachment) }} className="shrink-0 text-[11px] font-medium text-brand">Открыть</button>}
              <button type="button" title="Скачать файл" onClick={(event) => { event.stopPropagation(); void handleDownload(attachment) }} disabled={!!downloadingIds[attachment.id] || message.deliveryStatus === 'SENDING'} className="shrink-0 disabled:opacity-50">
                {message.deliveryStatus === 'SENDING' || downloadingIds[attachment.id] ? <LoaderCircle size={17} className="animate-spin text-brand" /> : <Download size={17} className="text-gray-500" />}
              </button>
            </div>
          )
        })}

        {message.poll && <PollCard poll={message.poll} disabled={message.isEncrypted} />}

        {/* Text and optional translation */}
        {message.text && (
          <>
            {(() => {
              const invite = !message.isEncrypted ? extractGroupInvite(message.text) : null
              return invite ? <GroupInviteCard invite={invite} /> : <MarkdownText
              text={
                isOwn
                  ? (message.originalText ?? message.text)
                  : (showOriginal && message.originalText ? message.originalText : (translatedText ?? message.text))
              }
              className="text-[14px] leading-relaxed text-gray-900 dark:text-gray-100 break-words whitespace-pre-wrap"
              highlightQuery={highlightQuery}
              copiedCodeIndex={copiedCodeIndex}
              onCopyCode={handleCopyCode}
            />
            })()}

            {/* Sender: show the translated copy without replacing the author's text. */}
            {isOwn && message.originalText && message.text !== message.originalText && (
              <div className="mt-1 flex items-center gap-1.5 text-[11px] text-gray-500 dark:text-gray-400">
                <span className="opacity-75">🌐 {t('translation.sentAs')}:</span>
                <span className="font-medium text-brand">{message.text}</span>
              </div>
            )}

            {/* Recipient: switch between the translated message and its original. */}
            {!isOwn && message.originalText && (
              <button
                type="button"
                onClick={(event) => { event.stopPropagation(); setShowOriginal((value) => !value) }}
                className="mt-1 block text-[11px] text-brand hover:underline"
              >
                {showOriginal ? t('translation.showTranslated') : t('translation.showOriginal')}
              </button>
            )}

            {/* Manual translation for messages without automatic translation metadata. */}
            {!message.originalText && !translatedText && (
              <button
                type="button"
                disabled={translationBusy}
                onClick={(event) => {
                  event.stopPropagation()
                  const target = (['ru', 'en', 'uz', 'kk', 'ar', 'tr', 'zh', 'de', 'fr', 'es'].includes(language) ? language : 'ru') as TranslationLanguage
                  const source = message.translatedFrom as TranslationLanguage | null || detectLanguage(message.text, target === 'ru' ? 'en' : 'ru')
                  const targetLanguage: TranslationLanguage = source === target ? (target === 'ru' ? 'en' : 'ru') : target
                  setTranslationBusy(true)
                  void translateSallamText(message.text, source, targetLanguage)
                    .then((result) => setTranslatedText(result.text))
                    .catch((error) => console.warn('Message translation failed:', error))
                    .finally(() => setTranslationBusy(false))
                }}
                className="mt-1 block text-[11px] text-brand hover:underline disabled:opacity-50"
              >
                {translationBusy ? t('translation.translating') : t('translation.translate')}
              </button>
            )}

            {/* Toggle a manual translation. */}
            {!isOwn && translatedText && !message.originalText && (
              <button
                type="button"
                onClick={(event) => { event.stopPropagation(); setShowOriginal((value) => !value) }}
                className="mt-1 block text-[11px] text-brand hover:underline"
              >
                {showOriginal ? t('translation.showTranslated') : t('translation.showOriginal')}
              </button>
            )}
          </>
        )}

        {/* Bot inline keyboard: callback actions go through the authenticated SALLAM API. */}
        {!message.deleted && !message.isEncrypted && !!message.inlineKeyboard?.length && (
          <div className="clear-both mt-2 grid gap-1.5" onClick={(event) => event.stopPropagation()}>
            {message.inlineKeyboard.map((row, rowIndex) => (
              <div key={rowIndex} className="grid gap-1.5" style={{ gridTemplateColumns: `repeat(${row.length}, minmax(0, 1fr))` }}>
                {row.map((button, buttonIndex) => {
                  const key = `${rowIndex}:${buttonIndex}`
                  if (button.url) return (
                    <a key={key} href={button.url} target="_blank" rel="noopener noreferrer" className="flex min-h-10 items-center justify-center rounded-lg border border-brand/25 bg-brand/5 px-2 py-2 text-center text-xs font-semibold text-brand hover:bg-brand/10">
                      {button.text}
                    </a>
                  )
                  return (
                    <button key={key} type="button" disabled={callbackBusy === key} onClick={() => {
                      if (!button.callback_data) return
                      setCallbackBusy(key)
                      setCallbackNotice(null)
                      void answerSallamBotCallback(message.id, button.callback_data)
                        .then(() => setCallbackNotice('Действие отправлено боту'))
                        .catch((error) => setCallbackNotice(error instanceof Error ? error.message : 'Не удалось отправить действие'))
                        .finally(() => setCallbackBusy(null))
                    }} className="flex min-h-10 items-center justify-center rounded-lg border border-brand/25 bg-brand/5 px-2 py-2 text-center text-xs font-semibold text-brand hover:bg-brand/10 disabled:cursor-wait disabled:opacity-60">
                      {callbackBusy === key ? <LoaderCircle size={14} className="animate-spin" /> : button.text}
                    </button>
                  )
                })}
              </div>
            ))}
            {callbackNotice && <p role="status" aria-live="polite" className="text-center text-[10px] text-gray-500 dark:text-gray-400">{callbackNotice}</p>}
          </div>
        )}

        {/* Time + Read status */}
        <div className={clsx('flex items-center gap-1 float-right ml-2.5 -mb-0.5 relative top-[2px]')}>
          {message.edited && (
            <span className="text-[10px] text-gray-400/80 dark:text-gray-500/80 mr-0.5 font-medium">{t('chat.edited')}</span>
          )}
          <span className="text-[11px] text-gray-400/80 dark:text-gray-500/80 tabular-nums">
            {format(message.ts, 'HH:mm')}
          </span>
          {isOwn && (
            <span className={clsx('transition-colors', message.deliveryStatus === 'READ' ? 'text-brand' : 'text-gray-300 dark:text-gray-600')}>
              {message.deliveryStatus === 'SENDING'
                ? <LoaderCircle size={14} className="animate-spin" />
                : message.deliveryStatus === 'FAILED'
                  ? <RefreshCw size={14} className="text-red-500" />
                  : message.deliveryStatus === 'READ' || message.deliveryStatus === 'DELIVERED'
                    ? <CheckCheck size={15} />
                    : <Check size={15} />}
            </span>
          )}
        </div>

        {/* Clear float */}
        <div className="clear-both" />
      </div>
    </div>
  )
}

// в”Ђв”Ђв”Ђ Reactions Bar в”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђ

interface ReactionsBarProps {
  reactions: Reaction[]
  currentUserId: string
  onReactionClick: (emoji: ReactionType) => void
}

export function ReactionsBar({ reactions, currentUserId, onReactionClick }: ReactionsBarProps) {
  const { emojiStyle } = useChatStore()
  if (reactions.length === 0) return null

  // Group by emoji
  const grouped = reactions.reduce<Record<string, { count: number; active: boolean }>>((acc, r) => {
    if (!acc[r.emoji]) acc[r.emoji] = { count: 0, active: false }
    acc[r.emoji].count++
    if (r.userId === currentUserId) acc[r.emoji].active = true
    return acc
  }, {})

  return (
    <div className="sgo-message-reactions flex flex-wrap gap-1.5 animate-scale-in">
      {Object.entries(grouped).map(([emoji, data]) => (
        <button
          key={emoji}
          onClick={() => onReactionClick(emoji as ReactionType)}
          className={clsx(
            'flex items-center gap-1 px-2 py-1 rounded-full transition-all duration-200',
            emojiStyle === 'classic' ? 'text-[13px]' : 'text-[12px]',
            data.active
              ? 'bg-brand/15 border border-brand/30'
              : 'bg-white/80 dark:bg-surface-variant-dark/80 border border-gray-200/50 dark:border-gray-600/30 hover:scale-105'
          )}
        >
          <span>{emoji}</span>
          <span className={clsx('font-medium', data.active ? 'text-brand' : 'text-gray-600 dark:text-gray-300')}>
            {data.count}
          </span>
        </button>
      ))}
    </div>
  )
}
