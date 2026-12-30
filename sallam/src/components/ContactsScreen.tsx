import { useEffect, useMemo, useState } from 'react'
import { ArrowLeft, Search, Users, Loader2, MessageCircle, UserRound, Bot, UsersRound } from 'lucide-react'
import { listSallamContacts, searchSallamUsers, type SallamContact, type SallamUser } from '@/lib/sallam-api'
import { discoverBots, type PublicBot } from '@/lib/bot-directory-api'
import { useChatStore } from '@/store/chatStore'
import type { Chat } from '@/types'

type Category = 'all' | 'people' | 'groups' | 'bots'

export default function ContactsScreen() {
  const [contacts, setContacts] = useState<SallamContact[]>([])
  const [peopleResults, setPeopleResults] = useState<SallamUser[]>([])
  const [bots, setBots] = useState<PublicBot[]>([])
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState<Category>('all')
  const [loading, setLoading] = useState(true)
  const [searching, setSearching] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [openingId, setOpeningId] = useState<string | null>(null)
  const chats = useChatStore((state) => state.chats)
  const openSallamUserChat = useChatStore((state) => state.openSallamUserChat)
  const openSallamBotChat = useChatStore((state) => state.openSallamBotChat)
  const close = () => useChatStore.setState({ view: 'chatList' })
  const groups = useMemo(() => chats.filter((chat) => chat.isGroup), [chats])
  const normalizedQuery = query.trim().toLocaleLowerCase()

  useEffect(() => {
    let active = true
    setLoading(true)
    setError(null)
    void Promise.all([listSallamContacts(), discoverBots('')])
      .then(([contactRows, botRows]) => {
        if (!active) return
        setContacts(contactRows)
        setBots(botRows)
      })
      .catch((reason) => {
        if (active) setError(reason instanceof Error ? reason.message : 'Не удалось загрузить контакты')
      })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [])

  useEffect(() => {
    let active = true
    const value = query.trim()
    if (value.length < 2) {
      setPeopleResults([])
      setSearching(false)
      void discoverBots('').then((foundBots) => { if (active) setBots(foundBots) })
        .catch((reason) => { if (active) setError(reason instanceof Error ? reason.message : 'Не удалось загрузить ботов') })
      return
    }
    const timer = window.setTimeout(() => {
      setSearching(true)
      setError(null)
      void Promise.all([searchSallamUsers(value), discoverBots(value)])
        .then(([people, foundBots]) => {
          if (!active) return
          setPeopleResults(people)
          setBots(foundBots)
        })
        .catch((reason) => {
          if (active) setError(reason instanceof Error ? reason.message : 'Не удалось выполнить поиск')
        })
        .finally(() => { if (active) setSearching(false) })
    }, 250)
    return () => { active = false; window.clearTimeout(timer) }
  }, [query])

  const people = useMemo(() => {
    if (normalizedQuery.length >= 2) {
      const byId = new Map<string, SallamUser>()
      for (const person of peopleResults) byId.set(person.id, person)
      return [...byId.values()]
    }
    return contacts.filter((contact) => !normalizedQuery || [
      contact.alias, contact.displayName, contact.username, contact.sallamGoNumber,
    ].filter(Boolean).some((field) => field!.toLocaleLowerCase().includes(normalizedQuery)))
  }, [contacts, normalizedQuery, peopleResults])

  const filteredGroups = useMemo(() => groups.filter((group) =>
    !normalizedQuery || [group.name, group.description].filter(Boolean)
      .some((field) => field!.toLocaleLowerCase().includes(normalizedQuery))),
  [groups, normalizedQuery])

  const filteredBots = useMemo(() => bots.filter((bot) =>
    !normalizedQuery || [bot.display_name, bot.username, bot.about].filter(Boolean)
      .some((field) => field!.toLocaleLowerCase().includes(normalizedQuery))),
  [bots, normalizedQuery])

  const visiblePeople = category === 'all' || category === 'people'
  const visibleGroups = category === 'all' || category === 'groups'
  const visibleBots = category === 'all' || category === 'bots'
  const hasResults = (visiblePeople && people.length > 0) || (visibleGroups && filteredGroups.length > 0) || (visibleBots && filteredBots.length > 0)

  async function openPerson(userId: string) {
    setOpeningId(userId)
    setError(null)
    try { await openSallamUserChat(userId) }
    catch (reason) { setError(reason instanceof Error ? reason.message : 'Не удалось открыть диалог') }
    finally { setOpeningId(null) }
  }

  async function openBot(botId: string) {
    setOpeningId(botId)
    setError(null)
    try { await openSallamBotChat(botId) }
    catch (reason) { setError(reason instanceof Error ? reason.message : 'Не удалось открыть диалог с ботом') }
    finally { setOpeningId(null) }
  }

  function openGroup(group: Chat) {
    useChatStore.getState().setActiveChat(group.id)
  }

  const filters: { id: Category; label: string }[] = [
    { id: 'all', label: 'Все' },
    { id: 'people', label: 'Люди' },
    { id: 'groups', label: 'Группы' },
    { id: 'bots', label: 'Боты' },
  ]

  return (
    <section className="sgo-screen sgo-tab-screen flex h-full min-h-0 flex-col">
      <header className="sgo-tab-header flex items-center gap-3 px-5">
        <button type="button" onClick={close} className="sgo-tab-back" aria-label="Назад"><ArrowLeft size={20}/></button>
        <div className="min-w-0 flex-1"><p className="sgo-chat-eyebrow">SALLAM GO</p><h1 className="sgo-chat-heading">Контакты</h1></div>
        <span className="sgo-tab-count">{contacts.length + groups.length + bots.length}</span>
      </header>

      <div className="px-5 pb-3">
        <label className="sgo-glass sgo-tab-search flex h-12 items-center gap-2.5 rounded-2xl px-4">
          <Search size={18} className="shrink-0 opacity-65"/>
          <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Поиск людей, групп и ботов" aria-label="Поиск людей, групп и ботов" className="min-w-0 flex-1 bg-transparent text-sm outline-none"/>
          {(loading || searching) && <Loader2 size={16} className="animate-spin opacity-60"/>}
        </label>
        <div className="mt-3 flex gap-2 overflow-x-auto pb-1" role="tablist" aria-label="Категории контактов">
          {filters.map((filter) => <button key={filter.id} type="button" role="tab" aria-selected={category === filter.id} onClick={() => setCategory(filter.id)} className={`shrink-0 rounded-full px-4 py-2 text-xs font-semibold transition-colors ${category === filter.id ? 'bg-brand text-white' : 'sgo-glass opacity-75'}`}>{filter.label}</button>)}
        </div>
      </div>

      <div className="sgo-tab-scroll flex-1 overflow-y-auto px-4 pb-24">
        {error && <div role="alert" className="sgo-tab-message mb-3">{error}</div>}
        {loading && <div className="flex items-center justify-center gap-2 py-10 text-sm opacity-70"><Loader2 size={18} className="animate-spin"/>Загружаем контакты…</div>}

        {!loading && visiblePeople && people.length > 0 && <>
          <h2 className="px-2 pb-2 pt-2 text-xs font-semibold uppercase tracking-wider opacity-60">Люди · {people.length}</h2>
          {people.map((person) => {
            const name = (person as SallamContact).alias?.trim() || person.displayName || person.username
            const initials = name.split(/\s+/).map((part) => part[0]).join('').slice(0, 2).toUpperCase()
            // A saved contact's `id` is the contact record; the person is `userId`.
            const personUserId = (person as SallamContact).userId ?? person.id
            return <button key={person.id} type="button" className="sgo-tab-person" disabled={openingId !== null} onClick={() => void openPerson(personUserId)}>
              <span className="sgo-tab-avatar">{initials || <UserRound size={20}/>}</span>
              <span className="min-w-0 flex-1 text-left"><span className="block truncate text-sm font-semibold">{name}</span><span className="block truncate text-xs opacity-65">@{person.username} · {person.sallamGoNumber}</span></span>
              {openingId === personUserId ? <Loader2 size={17} className="animate-spin"/> : <MessageCircle size={18} className="shrink-0 opacity-65"/>}
            </button>
          })}
        </>}

        {!loading && visibleGroups && filteredGroups.length > 0 && <>
          <h2 className="px-2 pb-2 pt-4 text-xs font-semibold uppercase tracking-wider opacity-60">Группы · {filteredGroups.length}</h2>
          {filteredGroups.map((group) => <button key={group.id} type="button" className="sgo-tab-person" onClick={() => openGroup(group)}>
            <span className="sgo-tab-avatar"><UsersRound size={20}/></span>
            <span className="min-w-0 flex-1 text-left"><span className="block truncate text-sm font-semibold">{group.name}</span><span className="block truncate text-xs opacity-65">{group.membersCount ? `${group.membersCount} участников` : 'Групповой чат'}</span></span>
            <MessageCircle size={18} className="shrink-0 opacity-65"/>
          </button>)}
        </>}

        {!loading && visibleBots && filteredBots.length > 0 && <>
          <h2 className="px-2 pb-2 pt-4 text-xs font-semibold uppercase tracking-wider opacity-60">Боты · {filteredBots.length}</h2>
          {filteredBots.map((bot) => <article key={bot.id} className="sgo-tab-person gap-3">
            <span className="sgo-tab-avatar"><Bot size={21}/></span>
            <span className="min-w-0 flex-1 text-left"><span className="block truncate text-sm font-semibold">{bot.display_name}</span><span className="block truncate text-xs opacity-65">@{bot.username}</span><span className="mt-1 block text-xs opacity-75">{bot.about || 'Помощник SALLAM'}</span></span>
            <button type="button" disabled={openingId !== null} onClick={() => void openBot(bot.id)} className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-brand px-3 py-2 text-xs font-semibold text-white disabled:opacity-60">{openingId === bot.id ? <Loader2 size={14} className="animate-spin"/> : <MessageCircle size={14}/>}Начать</button>
          </article>)}
        </>}

        {!loading && !searching && !hasResults && <div className="flex flex-col items-center gap-3 py-14 text-center opacity-70">
          {category === 'groups' ? <Users size={36}/> : category === 'bots' ? <Bot size={36}/> : <UsersRound size={36}/>}
          <p className="text-sm font-semibold">{normalizedQuery ? 'Ничего не найдено' : category === 'groups' ? 'Пока нет групп' : category === 'bots' ? 'Пока нет доступных ботов' : 'Пока нет контактов'}</p>
          <p className="text-xs">{normalizedQuery ? 'Попробуй изменить запрос или выбрать другую категорию.' : 'Люди, группы и опубликованные боты собраны в одном месте.'}</p>
        </div>}
      </div>
    </section>
  )
}
