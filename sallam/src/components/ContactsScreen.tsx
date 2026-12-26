import { useEffect, useMemo, useState } from 'react'
import { ArrowLeft, Search, Users, Loader2, MessageCircle, UserRound, Bot } from 'lucide-react'
import { listSallamContacts, type SallamContact } from '@/lib/sallam-api'
import { useChatStore } from '@/store/chatStore'

export default function ContactsScreen() {
  const [contacts, setContacts] = useState<SallamContact[]>([])
  const [query, setQuery] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const openSallamUserChat = useChatStore((state) => state.openSallamUserChat)
  const openBotDirectory = useChatStore((state) => state.openBotDirectory)
  const close = () => useChatStore.setState({ view: 'chatList' })

  useEffect(() => {
    let active = true
    setLoading(true)
    setError(null)
    void listSallamContacts().then((result) => {
      if (active) setContacts(result)
    }).catch((reason) => {
      if (active) setError(reason instanceof Error ? reason.message : 'Не удалось загрузить контакты')
    }).finally(() => {
      if (active) setLoading(false)
    })
    return () => { active = false }
  }, [])

  const filtered = useMemo(() => {
    const value = query.trim().toLocaleLowerCase()
    if (!value) return contacts
    return contacts.filter((contact) =>
      [contact.alias, contact.displayName, contact.username, contact.sallamGoNumber]
        .filter(Boolean).some((field) => field!.toLocaleLowerCase().includes(value))
    )
  }, [contacts, query])

  return (
    <section className="sgo-screen sgo-tab-screen flex h-full min-h-0 flex-col">
      <header className="sgo-tab-header flex items-center gap-3 px-5">
        <button type="button" onClick={close} className="sgo-tab-back" aria-label="Назад"><ArrowLeft size={20}/></button>
        <div className="min-w-0 flex-1"><p className="sgo-chat-eyebrow">SALAM-GO</p><h1 className="sgo-chat-heading">Контакты</h1></div>
        <button type="button" onClick={openBotDirectory} className="inline-flex items-center gap-1.5 rounded-xl bg-brand px-3 py-2 text-xs font-semibold text-white"><Bot size={15}/>Боты</button><span className="sgo-tab-count">{contacts.length}</span>
      </header>
      <div className="px-5 pb-4">
        <label className="sgo-glass sgo-tab-search flex h-12 items-center gap-2.5 rounded-2xl px-4">
          <Search size={18} className="shrink-0 opacity-65"/>
          <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Поиск контактов" aria-label="Поиск контактов" className="min-w-0 flex-1 bg-transparent text-sm outline-none"/>
        </label>
      </div>
      <div className="sgo-tab-scroll flex-1 overflow-y-auto px-4 pb-24">
        {loading && <div className="flex items-center justify-center gap-2 py-12 text-sm opacity-70"><Loader2 size={18} className="animate-spin"/>Загружаем контакты…</div>}
        {!loading && error && <div role="alert" className="sgo-tab-message">{error}</div>}
        {!loading && !error && filtered.length === 0 && <div className="flex flex-col items-center gap-3 py-14 text-center opacity-70"><Users size={34}/><p className="text-sm">{query ? 'Контакты не найдены' : 'Пока нет сохранённых контактов'}</p><p className="text-xs">Найди человека через поиск и начни с ним чат.</p></div>}
        {filtered.map((contact) => {
          const name = contact.alias?.trim() || contact.displayName || contact.username
          const initials = name.split(/\s+/).map((part) => part[0]).join('').slice(0, 2).toUpperCase()
          return <button key={contact.userId} type="button" className="sgo-tab-person" onClick={() => { void openSallamUserChat(contact.userId).catch((reason) => setError(reason instanceof Error ? reason.message : 'Не удалось открыть чат')) }}>
            <span className="sgo-tab-avatar">{initials || <UserRound size={20}/>}</span>
            <span className="min-w-0 flex-1 text-left"><span className="block truncate text-sm font-semibold">{name}</span><span className="block truncate text-xs opacity-65">@{contact.username} · {contact.sallamGoNumber}</span></span>
            <MessageCircle size={18} className="shrink-0 opacity-65"/>
          </button>
        })}
      </div>
    </section>
  )
}
