import { useEffect, useMemo, useState } from 'react'
import { ArrowLeft, Phone, PhoneIncoming, PhoneOutgoing, Video, Loader2, PhoneMissed } from 'lucide-react'
import { listSallamCallHistory, type SallamCallHistoryRecord, readSallamSession } from '@/lib/sallam-api'
import { useChatStore } from '@/store/chatStore'

export default function CallsScreen() {
  const chats = useChatStore((state) => state.chats)
  const conversationIds = useChatStore((state) => state.sallamConversationIds)
  const [records, setRecords] = useState<SallamCallHistoryRecord[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const close = () => useChatStore.setState({ view: 'chatList' })

  useEffect(() => {
    let active = true
    const ids = [...new Set(conversationIds)]
    if (!ids.length) {
      setRecords([])
      setLoading(false)
      return () => { active = false }
    }
    setLoading(true)
    setError(null)
    void Promise.all(ids.map((id) => listSallamCallHistory(id).catch(() => []))).then((results) => {
      if (!active) return
      setRecords(results.flat().sort((a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime()))
    }).catch((reason) => {
      if (active) setError(reason instanceof Error ? reason.message : 'Не удалось загрузить историю звонков')
    }).finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [conversationIds])

  const chatById = useMemo(() => new Map(chats.map((chat) => [chat.id, chat])), [chats])
  const currentUserId = readSallamSession()?.userId
  const openChat = (conversationId: string) => useChatStore.setState({ activeChatId: conversationId, view: 'chat' })
  const statusLabel = (record: SallamCallHistoryRecord) => {
    if (record.status === 'MISSED') return 'Пропущенный'
    if (record.status === 'REJECTED') return 'Отклонён'
    if (record.status === 'CANCELLED') return 'Отменён'
    if (record.status === 'FAILED') return 'Не состоялся'
    if (!record.durationSeconds) return 'Завершён'
    return 'Завершён · ' + Math.floor(record.durationSeconds / 60) + ':' + String(record.durationSeconds % 60).padStart(2, '0')
  }

  return (
    <section className="sgo-screen sgo-tab-screen flex h-full min-h-0 flex-col">
      <header className="sgo-tab-header flex items-center gap-3 px-5">
        <button type="button" onClick={close} className="sgo-tab-back" aria-label="Назад"><ArrowLeft size={20}/></button>
        <div className="min-w-0 flex-1"><p className="sgo-chat-eyebrow">SALAM-GO</p><h1 className="sgo-chat-heading">Звонки</h1></div>
        <Phone size={21} className="opacity-70"/>
      </header>
      <div className="sgo-tab-scroll flex-1 overflow-y-auto px-4 pb-24">
        {loading && <div className="flex items-center justify-center gap-2 py-12 text-sm opacity-70"><Loader2 size={18} className="animate-spin"/>Загружаем историю…</div>}
        {!loading && error && <div role="alert" className="sgo-tab-message">{error}</div>}
        {!loading && !error && records.length === 0 && <div className="flex flex-col items-center gap-3 py-14 text-center opacity-70"><Phone size={34}/><p className="text-sm">История звонков пока пуста</p><p className="text-xs">Совершённые и пропущенные звонки появятся здесь.</p></div>}
        {records.map((record) => {
          const chat = chatById.get(record.conversationId)
          const outgoing = record.callerId === currentUserId
          const missed = record.status === 'MISSED'
          const Icon = missed ? PhoneMissed : outgoing ? PhoneOutgoing : PhoneIncoming
          return <button key={record.id} type="button" className="sgo-tab-person" onClick={() => openChat(record.conversationId)} disabled={!chat}>
            <span className={'sgo-tab-call-icon' + (missed ? ' is-missed' : '')}><Icon size={19}/></span>
            <span className="min-w-0 flex-1 text-left"><span className="block truncate text-sm font-semibold">{chat?.name || 'Диалог'}</span><span className="flex items-center gap-1.5 text-xs opacity-65"><Icon size={12}/>{record.mediaType === 'VIDEO' ? 'Видеозвонок' : 'Аудиозвонок'} · {statusLabel(record)}</span></span>
            <span className="flex shrink-0 flex-col items-end gap-1 text-[11px] opacity-60"><span>{new Date(record.startedAt).toLocaleDateString()}</span>{record.mediaType === 'VIDEO' && <Video size={14}/>}</span>
          </button>
        })}
      </div>
    </section>
  )
}
