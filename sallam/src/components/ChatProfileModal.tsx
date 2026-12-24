import { useEffect, useMemo, useState } from 'react'
import { Bell, BellOff, Download, ExternalLink, FileText, Image as ImageIcon, Link2, Mic, Search, ShieldBan, Users, X } from 'lucide-react'
import type { Chat, Message } from '@/types'
import { downloadSallamAttachment } from '@/lib/sallam-api'
import { useT } from '@/lib/i18n'
import VoicePlayer from './VoicePlayer'

type Tab = 'media' | 'files' | 'voice' | 'links'
type Attachment = NonNullable<Message['attachments']>[number]
type SharedItem = { message: Message; attachment: Attachment }

function formatSize(bytes: number) {
  if (!Number.isFinite(bytes) || bytes < 0) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}
function formatDate(date: Date) {
  return new Date(date).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
}

export default function ChatProfileModal({ chat, messages, onClose, onSearch, onToggleMute, onOpenGroupSettings, onBlock }: {
  chat: Chat
  messages: Message[]
  onClose: () => void
  onSearch: () => void
  onToggleMute: () => void
  onOpenGroupSettings?: () => void
  onBlock: () => Promise<void>
}) {
  const t = useT()
  const [tab, setTab] = useState<Tab>('media')
  const [mediaUrls, setMediaUrls] = useState<Record<string, string>>({})
  const [previewUrl, setPreviewUrl] = useState<string | null>(null)
  const [blockBusy, setBlockBusy] = useState(false)

  const shared = useMemo<SharedItem[]>(() => messages.flatMap((message) => {
    const attachments = [...(message.attachments || [])]
    if (message.imageUrl && !attachments.some((item) => item.localUrl === message.imageUrl)) {
      attachments.push({ id: `image:${message.id}`, fileName: 'image', mimeType: 'image/*', sizeBytes: 0, localUrl: message.imageUrl })
    }
    return attachments.map((attachment) => ({ message, attachment }))
  }), [messages])
  const media = useMemo(() => shared.filter(({ attachment }) => attachment.mimeType?.startsWith('image/') || attachment.mimeType?.startsWith('video/')), [shared])
  const files = useMemo(() => shared.filter(({ attachment }) => !attachment.mimeType?.startsWith('image/') && !attachment.mimeType?.startsWith('video/') && !attachment.mimeType?.startsWith('audio/')), [shared])
  const voice = useMemo(() => shared.filter(({ attachment }) => attachment.mimeType?.startsWith('audio/')), [shared])
  // Extract only from text already held locally, including text decrypted on this device.
  const links = useMemo(() => {
    const found = new Map<string, { url: string; message: Message }>()
    for (const message of messages) {
      for (const match of message.text.matchAll(/https?:\/\/[^\s<>"']+/gi)) {
        const url = match[0].replace(/[),.!?]+$/, '')
        if (url && !found.has(url)) found.set(url, { url, message })
      }
    }
    return [...found.values()].sort((a, b) => b.message.ts.getTime() - a.message.ts.getTime())
  }, [messages])

  useEffect(() => {
    let cancelled = false
    const created: string[] = []
    if (tab === 'media') {
      void Promise.all(media.map(async ({ attachment }) => {
        if (attachment.localUrl) return null
        if (!attachment.id || attachment.id.startsWith('local:')) return null
        try {
          const blob = await downloadSallamAttachment(attachment.id)
          const url = URL.createObjectURL(blob)
          created.push(url)
          return [attachment.id, url] as const
        } catch { return null }
      })).then((entries) => {
        if (cancelled) created.forEach(URL.revokeObjectURL)
        else setMediaUrls(Object.fromEntries(entries.filter((entry): entry is readonly [string, string] => !!entry)))
      })
    }
    return () => { cancelled = true; created.forEach(URL.revokeObjectURL) }
  }, [media, tab])

  useEffect(() => () => {
    Object.values(mediaUrls).forEach((url) => { if (url.startsWith('blob:')) URL.revokeObjectURL(url) })
  }, [mediaUrls])

  const download = async (attachment: Attachment) => {
    try {
      const blob = attachment.localUrl
        ? await fetch(attachment.localUrl).then((response) => response.blob())
        : await downloadSallamAttachment(attachment.id)
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = attachment.fileName || 'SALLAM-file'
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 60000)
    } catch (error) {
      console.error('Shared media download failed:', error)
      window.alert('Не удалось скачать файл.')
    }
  }

  const tabs: Array<{ id: Tab; label: string; count: number; icon: typeof ImageIcon }> = [
    { id: 'media', label: t('chat.profile.media'), count: media.length, icon: ImageIcon },
    { id: 'files', label: t('chat.profile.files'), count: files.length, icon: FileText },
    { id: 'voice', label: t('chat.profile.voice'), count: voice.length, icon: Mic },
    { id: 'links', label: t('chat.profile.links'), count: links.length, icon: Link2 },
  ]
  const initials = chat.name.split(' ').map((part) => part[0]).join('').toUpperCase().slice(0, 2)
  const avatarColor = `hsl(${(chat.id.charCodeAt(2) * 37) % 360}, 50%, 55%)`

  return (
    <div className="fixed inset-0 z-[70] flex items-end justify-center bg-black/45 backdrop-blur-sm sm:items-center sm:p-4" onClick={onClose}>
      <section role="dialog" aria-modal="true" aria-label={t('chat.profile.open')} className="sgo-chat-profile-dialog flex w-full max-w-2xl flex-col overflow-hidden rounded-t-3xl border border-black/5 glass-strong shadow-2xl dark:border-white/5 dark:glass-strong-dark sm:rounded-2xl" onClick={(event) => event.stopPropagation()}>
        <header className="flex items-center justify-between border-b border-black/5 px-4 py-3 dark:border-white/5">
          <h2 className="text-base font-semibold text-gray-900 dark:text-gray-100">{t('chat.profile.open')}</h2>
          <button type="button" onClick={onClose} aria-label={t('common.cancel')} className="flex h-9 w-9 items-center justify-center rounded-full hover:bg-black/5 dark:hover:bg-white/10"><X size={19} /></button>
        </header>
        <div className="flex flex-col items-center px-5 pb-4 pt-5 text-center">
          <div className="relative flex h-[84px] w-[84px] items-center justify-center overflow-hidden rounded-full text-xl font-semibold text-white" style={{ background: chat.avatar ? undefined : avatarColor }}>
            {chat.avatar ? <img src={chat.avatar} alt="" className="h-full w-full object-cover" /> : initials}
            {chat.online && <span className="absolute bottom-1 right-1 h-4 w-4 rounded-full border-2 border-white bg-emerald-500 dark:border-surface-dark" />}
          </div>
          <h3 className="mt-3 text-lg font-semibold text-gray-900 dark:text-gray-100">{chat.name}</h3>
          <p className="mt-0.5 text-sm text-gray-500 dark:text-gray-400">{chat.login ? `@${chat.login.replace(/^@/, '')}` : chat.sallamGoNumber || t('chat.profile.noUsername')}</p>
          {chat.phone && <p className="mt-1 text-xs text-gray-500">{chat.phone}</p>}
          <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">{chat.online ? t('chat.online') : chat.lastSeenText || t('chat.lastSeenRecently')}</p>
          {chat.isGroup && onOpenGroupSettings && <button type="button" onClick={onOpenGroupSettings} className="mt-2 inline-flex items-center gap-1.5 rounded-full bg-brand/10 px-3 py-1.5 text-xs font-medium text-brand hover:bg-brand/15"><Users size={14} />{t('group.members', { n: chat.membersCount || 0 })}</button>}
          <div className="mt-4 flex flex-wrap justify-center gap-2">
            <button type="button" onClick={onSearch} className="flex items-center gap-2 rounded-xl border border-black/5 bg-white/45 px-3 py-2 text-xs font-medium text-gray-700 hover:bg-white/70 dark:border-white/5 dark:bg-white/5 dark:text-gray-200"><Search size={15} />{t('chat.profile.search')}</button>
            <button type="button" onClick={onToggleMute} className="flex items-center gap-2 rounded-xl border border-black/5 bg-white/45 px-3 py-2 text-xs font-medium text-gray-700 hover:bg-white/70 dark:border-white/5 dark:bg-white/5 dark:text-gray-200">{chat.muted ? <Bell size={15} /> : <BellOff size={15} />}{t(chat.muted ? 'chat.profile.notificationsOff' : 'chat.profile.notificationsOn')}</button>
            {chat.isGroup && onOpenGroupSettings && <button type="button" onClick={onOpenGroupSettings} className="flex items-center gap-2 rounded-xl border border-brand/15 bg-brand/5 px-3 py-2 text-xs font-medium text-brand"><Users size={15} />{t('chat.groupSettings')}</button>}
            {!chat.isGroup && chat.peerId && <button type="button" disabled={blockBusy || chat.blockedByMe} onClick={() => { setBlockBusy(true); void onBlock().finally(() => setBlockBusy(false)) }} className="flex items-center gap-2 rounded-xl border border-red-500/15 bg-red-500/5 px-3 py-2 text-xs font-medium text-red-500 disabled:opacity-50"><ShieldBan size={15} />{t('chat.profile.block')}</button>}
          </div>
        </div>
        <nav className="grid grid-cols-4 gap-1 border-y border-black/5 px-2 py-2 dark:border-white/5">
          {tabs.map(({ id, label, count, icon: Icon }) => <button key={id} type="button" onClick={() => setTab(id)} className={`flex min-w-0 flex-col items-center gap-1 rounded-xl px-1 py-2 text-xs transition-colors ${tab === id ? 'bg-brand/10 text-brand' : 'text-gray-500 hover:bg-black/5 dark:hover:bg-white/5'}`}><span className="flex items-center gap-1"><Icon size={16} /><span className="truncate">{label}</span></span><span className="text-[10px] opacity-75">{count}</span></button>)}
        </nav>
        <div className="min-h-[180px] flex-1 overflow-y-auto p-3">
          {tab === 'media' && (media.length ? <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
            {media.map(({ message, attachment }) => {
              const src = attachment.localUrl || mediaUrls[attachment.id]
              return <button key={attachment.id} type="button" onClick={() => src && setPreviewUrl(src)} className="relative aspect-square overflow-hidden rounded-xl bg-black/5 text-left dark:bg-white/5">
                {src ? attachment.mimeType.startsWith('video/') ? <video src={src} className="h-full w-full object-cover" muted playsInline /> : <img src={src} alt={attachment.fileName} loading="lazy" className="h-full w-full object-cover" /> : <span className="flex h-full items-center justify-center text-xs text-gray-400">…</span>}
                <span className="absolute bottom-1 right-1 rounded bg-black/55 px-1.5 py-0.5 text-[10px] text-white">{formatDate(message.ts)}</span>
              </button>
            })}
          </div> : <Empty text={t('chat.profile.emptyMedia')} />)}
          {tab === 'files' && (files.length ? <div className="space-y-2">{files.map(({ message, attachment }) => <div key={attachment.id} className="flex items-center gap-3 rounded-xl border border-black/5 bg-white/35 p-3 dark:border-white/5 dark:bg-white/5"><FileText size={22} className="shrink-0 text-brand" /><div className="min-w-0 flex-1"><p className="truncate text-sm font-medium text-gray-800 dark:text-gray-100">{attachment.fileName}</p><p className="text-[11px] text-gray-500">{formatSize(attachment.sizeBytes)} · {formatDate(message.ts)}</p></div><button type="button" onClick={() => void download(attachment)} aria-label={t('chat.profile.files')} className="rounded-lg p-2 text-brand hover:bg-brand/10"><Download size={18} /></button></div>)}</div> : <Empty text={t('chat.profile.emptyFiles')} />)}
          {tab === 'voice' && (voice.length ? <div className="space-y-2">{voice.map(({ message, attachment }) => <div key={attachment.id} className="flex items-center justify-between gap-3 rounded-xl border border-black/5 bg-white/35 p-3 dark:border-white/5 dark:bg-white/5"><div className="min-w-0 flex-1"><VoicePlayer attachmentId={attachment.id.startsWith('local:') ? undefined : attachment.id} directUrl={attachment.localUrl} isOwn={message.senderId === 'usr_me'} /><p className="mt-1 text-[11px] text-gray-500">{formatDate(message.ts)}</p></div><button type="button" onClick={() => void download(attachment)} aria-label={t('chat.profile.voice')} className="rounded-lg p-2 text-brand hover:bg-brand/10"><Download size={17} /></button></div>)}</div> : <Empty text={t('chat.profile.emptyVoice')} />)}
          {tab === 'links' && (links.length ? <div className="space-y-2">{links.map(({ url, message }) => { let domain = url; try { domain = new URL(url).hostname } catch { /* Keep the original URL visible. */ } return <a key={url} href={url} target="_blank" rel="noopener noreferrer" className="flex items-center gap-3 rounded-xl border border-black/5 bg-white/35 p-3 text-left hover:bg-white/60 dark:border-white/5 dark:bg-white/5 dark:hover:bg-white/10"><Link2 size={19} className="shrink-0 text-brand" /><span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium text-gray-800 dark:text-gray-100">{domain}</span><span className="block truncate text-xs text-gray-500">{url}</span><span className="mt-1 block text-[10px] text-gray-400">{formatDate(message.ts)}</span></span><ExternalLink size={15} className="shrink-0 text-gray-400" /></a> })}</div> : <Empty text={t('chat.profile.emptyLinks')} />)}
        </div>
      </section>
      {previewUrl && <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/90 p-4" onClick={() => setPreviewUrl(null)}><button type="button" onClick={() => setPreviewUrl(null)} className="absolute right-4 top-4 rounded-full bg-white/10 p-2 text-white"><X size={22} /></button><img src={previewUrl} alt="" className="max-h-full max-w-full object-contain" /></div>}
    </div>
  )
}

function Empty({ text }: { text: string }) {
  return <div className="flex min-h-[180px] flex-col items-center justify-center gap-3 text-center text-sm text-gray-400"><ImageIcon size={28} className="opacity-50" /><p>{text}</p></div>
}
