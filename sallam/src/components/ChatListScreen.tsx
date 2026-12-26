import { useEffect, useMemo, useRef, useState } from 'react'
import { useChatStore } from '@/store/chatStore'
import { Search, MessageCircle, Settings, Users, Plus, X, Globe, Loader2, UserPlus, ContactRound } from 'lucide-react'
import ChatItem from './ChatItem'
import CreateGroupModal from './CreateGroupModal'
import { useT } from '@/lib/i18n'
import { hiddenChats, useHiddenChatsState } from '@/lib/hidden-chats'
import { Lock } from 'lucide-react'
import { discoverSallamPublicGroups, joinSallamPublicGroup, readSallamSession, type SallamPublicGroup } from '@/lib/sallam-api'

interface ChatListScreenProps {
  isDesktop?: boolean
}

export default function ChatListScreen({ isDesktop = false }: ChatListScreenProps) {
  const {
    chats,
    searchQuery,
    setSearchQuery,
    setActiveChat,
    openSearch,
    openProfile,
    openCreateGroupModal,
    searchUsers,
    searchResults,
    searchError,
    isSearching,
    openSallamUserChat,
  } = useChatStore()
  const t = useT()
  const [publicGroupsOpen, setPublicGroupsOpen] = useState(false)
  const [publicGroups, setPublicGroups] = useState<SallamPublicGroup[]>([])
  const [publicGroupsQuery, setPublicGroupsQuery] = useState('')
  const [publicGroupsLoading, setPublicGroupsLoading] = useState(false)
  const [joiningGroupId, setJoiningGroupId] = useState<string | null>(null)
  const [publicGroupsError, setPublicGroupsError] = useState<string | null>(null)
  const hiddenState = useHiddenChatsState()
  const pinAttempt = useRef('')
  const chatListScrollRef = useRef<HTMLDivElement>(null)
  const scrollStorageKey = `sallam-chat-list-scroll:${readSallamSession()?.userId || 'anonymous'}`
  const query = searchQuery.trim()

  const openChatFromList = (chatId: string) => {
    const element = chatListScrollRef.current
    if (element) {
      try { sessionStorage.setItem(scrollStorageKey, String(element.scrollTop)) } catch { /* Storage is optional. */ }
    }
    setActiveChat(chatId)
  }

  useEffect(() => {
    const element = chatListScrollRef.current
    if (!element) return
    try {
      const saved = Number(sessionStorage.getItem(scrollStorageKey))
      if (Number.isFinite(saved) && saved >= 0) element.scrollTop = saved
    } catch { /* Storage is optional. */ }
    return () => {
      try { sessionStorage.setItem(scrollStorageKey, String(element.scrollTop)) } catch { /* Storage is optional. */ }
    }
  }, [scrollStorageKey])

  useEffect(() => {
    if (!/^\d{4}$/.test(query) || !hiddenState.hasPin || hiddenState.unlocked || pinAttempt.current === query) return
    pinAttempt.current = query
    let active = true
    void hiddenChats.verifyPin(query).then((valid) => {
      if (active && valid) {
        hiddenChats.unlock()
        setSearchQuery('')
      }
    }).finally(() => {
      if (active) pinAttempt.current = ''
    })
    return () => { active = false; if (pinAttempt.current === query) pinAttempt.current = '' }
  }, [query, hiddenState.hasPin, hiddenState.unlocked, setSearchQuery])
  const searchingPeople = query.length >= 2

  useEffect(() => {
    if (!publicGroupsOpen) return
    let active = true
    setPublicGroupsLoading(true)
    setPublicGroupsError(null)
    const timer = window.setTimeout(() => {
      void discoverSallamPublicGroups(publicGroupsQuery).then((groups) => {
        if (active) setPublicGroups(groups)
      }).catch((error) => {
        if (active) setPublicGroupsError(error instanceof Error ? error.message : 'Не удалось загрузить открытые группы')
      }).finally(() => { if (active) setPublicGroupsLoading(false) })
    }, 250)
    return () => { active = false; window.clearTimeout(timer) }
  }, [publicGroupsOpen, publicGroupsQuery])

  const joinPublicGroup = async (group: SallamPublicGroup) => {
    setJoiningGroupId(group.id)
    setPublicGroupsError(null)
    try {
      const result = await joinSallamPublicGroup(group.id)
      await useChatStore.getState().initFromSallam()
      setPublicGroupsOpen(false)
      setPublicGroupsQuery('')
      setSearchQuery('')
      setActiveChat(result.conversationId)
    } catch (error) {
      setPublicGroupsError(error instanceof Error ? error.message : 'Не удалось вступить в группу')
    } finally {
      setJoiningGroupId(null)
    }
  }

  // One field searches both the user's own chats and everyone on SALLAM GO.
  useEffect(() => {
    if (/^\d{4}$/.test(query)) return
    const timer = window.setTimeout(() => { void searchUsers(query) }, 250)
    return () => window.clearTimeout(timer)
  }, [query, searchUsers])

  const visibleChats = useMemo(() => hiddenState.unlocked ? chats : chats.filter((chat) => !hiddenState.ids.includes(chat.id)), [chats, hiddenState.ids, hiddenState.unlocked])

  const filteredChats = useMemo(() => {
    if (!query || /^\d{4}$/.test(query)) return visibleChats
    const q = query.toLowerCase()
    const phoneDigits = q.replace(/\D/g, '')
    return visibleChats.filter((chat) => {
      const byText = [chat.name, chat.login, chat.description, chat.id]
        .filter(Boolean)
        .some((field) => field!.toLowerCase().includes(q))
      const byPhone = phoneDigits.length > 0 && !!chat.phone && chat.phone.replace(/\D/g, '').includes(phoneDigits)
      return byText || byPhone
    })
  }, [visibleChats, query])

  const hiddenPeerIds = useMemo(
    () => new Set(chats.filter((chat) => !hiddenState.unlocked && hiddenState.ids.includes(chat.id)).map((chat) => chat.peerId).filter(Boolean)),
    [chats, hiddenState.ids, hiddenState.unlocked],
  )

  const people = useMemo(() => {
    if (!searchingPeople) return []
    const seen = new Set(filteredChats.map((chat) => chat.id))
    return searchResults.filter((chat) => {
      const searchedUserId = chat.id.startsWith('sallam-user:') ? chat.id.slice('sallam-user:'.length) : ''
      if (!hiddenState.unlocked && (hiddenState.ids.includes(chat.id) || (!!chat.peerId && hiddenPeerIds.has(chat.peerId)) || (!!searchedUserId && hiddenPeerIds.has(searchedUserId)))) return false
      if (seen.has(chat.id)) return false
      seen.add(chat.id)
      return true
    })
  }, [filteredChats, hiddenPeerIds, hiddenState.ids, hiddenState.unlocked, searchResults, searchingPeople])

  const pinned = filteredChats.filter((c) => c.pinned)
  const unpinned = filteredChats.filter((c) => !c.pinned)
  const unreadTotal = visibleChats.reduce((sum, c) => sum + (c.unread || 0), 0)
  const nothingToShow = filteredChats.length === 0 && people.length === 0 && !isSearching

  const iconButton = 'sgo-glass w-10 h-10 rounded-full flex items-center justify-center tap-target transition-transform duration-200 hover:scale-105 active:scale-95'

  return (
    <div className="sgo-screen flex flex-col h-full">
      <header className={clsx(
        'sgo-chat-header flex items-center justify-between gap-3 px-5 pb-4',
        isDesktop ? 'pt-6' : 'sgo-list-header',
      )}>
        <div className="min-w-0">
          <p className="sgo-chat-eyebrow">SALAM-GO</p>
          <h1 className="sgo-chat-heading truncate">Чаты</h1>
          <p className="text-[13px] text-gray-500 dark:text-gray-400 mt-0.5">
            {t('list.unread', { n: unreadTotal })}
          </p>
        </div>
        <div className="flex items-center gap-2 flex-shrink-0">
          <button onClick={() => setPublicGroupsOpen(true)} className={`${iconButton} sgo-chat-icon-button`} title="Открытые группы" aria-label="Открытые группы">
            <Globe size={19} className="text-gray-600 dark:text-gray-300" />
          </button>
          {isDesktop && (
            <button
              type="button"
              onClick={() => useChatStore.setState({ view: 'contacts' })}
              className={`${iconButton} sgo-chat-icon-button`}
              title="Контакты"
              aria-label="Контакты"
            >
              <ContactRound size={19} className="text-gray-600 dark:text-gray-300" />
            </button>
          )}
          <button onClick={openCreateGroupModal} className={`${iconButton} sgo-chat-icon-button`} title={t('list.newGroup')} aria-label={t('list.newGroup')}>
            <span className="relative inline-flex items-center justify-center">
              <Users size={18} className="text-gray-600 dark:text-gray-300" />
              <Plus size={12} className="absolute -right-1 -bottom-1 text-gray-600 dark:text-gray-300" />
            </span>
          </button>
          <button onClick={openProfile} className={`${iconButton} sgo-chat-icon-button`} title={t('list.settings')} aria-label={t('list.settings')}>
            <Settings size={20} className="text-gray-600 dark:text-gray-300" />
          </button>
        </div>
      </header>

      <div className="sgo-chat-search-wrap px-5 pb-4">
        <div className="sgo-glass sgo-glass-focus flex items-center gap-2.5 px-4 h-12 rounded-2xl transition-all duration-200">
          <Search size={18} className="text-gray-400 flex-shrink-0" />
          <input
            type="text"
            role="searchbox"
            enterKeyHint="search"
            placeholder={t('list.search.placeholder')}
            aria-label={t('list.search.placeholder')}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="flex-1 min-w-0 bg-transparent text-[15px] text-gray-900 dark:text-gray-100 placeholder-gray-400 outline-none"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              aria-label={t('list.search.clear')}
              className="w-7 h-7 rounded-full flex items-center justify-center text-gray-500 dark:text-gray-300 hover:bg-black/5 dark:hover:bg-white/10 flex-shrink-0"
            >
              <X size={16} />
            </button>
          )}
        </div>
      </div>

      {hiddenState.unlocked && (
        <div className="mx-4 mb-2 sgo-glass rounded-2xl px-3 py-2.5 flex items-center justify-between gap-3">
          <div className="min-w-0 flex items-center gap-2 text-sm text-gray-700 dark:text-gray-200">
            <Lock size={16} className="shrink-0" />
            <span className="truncate">{t('hiddenChats.unlockedBanner')} ({hiddenState.ids.length})</span>
          </div>
          <button type="button" onClick={() => hiddenChats.lock()} className="shrink-0 rounded-xl px-3 py-1.5 text-sm font-semibold text-brand hover:bg-black/5 dark:hover:bg-white/10">{t('hiddenChats.lock')}</button>
        </div>
      )}

      <div ref={chatListScrollRef} className="sgo-chat-list-scroll flex-1 overflow-y-auto overscroll-contain pb-24 px-3">
        {pinned.length > 0 && (
          <div className="mb-2">
            <p className="px-4 py-2 text-[12px] font-semibold text-muted uppercase tracking-wider">
              {t('list.pinned')}
            </p>
            {pinned.map((chat) => (
              <ChatItem key={chat.id} chat={chat} isHidden={hiddenState.unlocked && hiddenState.ids.includes(chat.id)} onClick={() => openChatFromList(chat.id)} />
            ))}
          </div>
        )}

        {unpinned.length > 0 && (
          <div>
            {pinned.length === 0 && (
              <p className="px-4 py-2 text-[12px] font-semibold text-muted uppercase tracking-wider">
                {query ? t('list.chats') : t('list.all')}
              </p>
            )}
            {unpinned.map((chat) => (
              <ChatItem key={chat.id} chat={chat} isHidden={hiddenState.unlocked && hiddenState.ids.includes(chat.id)} onClick={() => openChatFromList(chat.id)} />
            ))}
          </div>
        )}

        {searchingPeople && (people.length > 0 || isSearching) && (
          <div className="mt-2">
            <p className="px-4 py-2 text-[12px] font-semibold text-muted uppercase tracking-wider">
              {t('list.people')}
            </p>
            {isSearching && people.length === 0 && (
              <p className="px-4 py-2 text-sm text-gray-500 dark:text-gray-400">{t('common.searching')}</p>
            )}
            {people.map((chat) => (
              <ChatItem
                key={`person-${chat.id}`}
                chat={chat}
                onClick={() => {
                  if (chat.id.startsWith('sallam-user:')) {
                    void openSallamUserChat(chat.id.slice('sallam-user:'.length))
                  } else {
                    openChatFromList(chat.id)
                    setSearchQuery('')
                  }
                }}
              />
            ))}
          </div>
        )}

        {searchingPeople && searchError && (
          <div className="mx-4 my-2 rounded-xl border border-amber-300/60 bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
            {t('list.searchError', { error: searchError })}
          </div>
        )}

        {nothingToShow && (
          <div className="flex flex-col items-center justify-center px-8 py-16 text-center">
            <div className="sgo-glass w-20 h-20 rounded-3xl flex items-center justify-center mb-4">
              <MessageCircle size={32} className="text-brand" />
            </div>
            <p className="text-gray-700 dark:text-gray-200 font-medium">
              {query ? t('common.nothingFound') : t('list.empty')}
            </p>
            {!query && (
              <p className="mt-1.5 text-[13px] text-gray-500 dark:text-gray-400">{t('list.empty.hint')}</p>
            )}
          </div>
        )}
      </div>

      <button type="button" onClick={openSearch} className="sgo-chat-compose" title={t('list.newChat')} aria-label={t('list.newChat')}>
        <Plus size={23} />
      </button>

      {publicGroupsOpen && (
        <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/55 p-4" role="dialog" aria-modal="true" aria-label="Открытые группы">
          <section className="sgo-glass w-full max-w-lg sgo-viewport-dialog max-h-[min(80vh,680px)] overflow-hidden rounded-3xl flex flex-col shadow-2xl">
            <header className="flex items-center justify-between gap-3 px-5 py-4 border-b border-black/5 dark:border-white/10">
              <div className="min-w-0"><h2 className="text-lg font-bold text-gray-900 dark:text-white">Открытые группы</h2><p className="text-xs text-gray-500 dark:text-gray-400">Находи сообщества и вступай в них</p></div>
              <button type="button" onClick={() => setPublicGroupsOpen(false)} className="w-9 h-9 rounded-full flex items-center justify-center hover:bg-black/5 dark:hover:bg-white/10" aria-label="Закрыть"><X size={19} /></button>
            </header>
            <div className="px-4 pt-4"><div className="sgo-glass flex items-center gap-2 px-3 h-11 rounded-xl"><Search size={17} className="text-gray-400"/><input autoFocus value={publicGroupsQuery} onChange={(event) => setPublicGroupsQuery(event.target.value)} placeholder="Поиск открытых групп" className="flex-1 min-w-0 bg-transparent outline-none text-sm text-gray-900 dark:text-gray-100"/><button type="button" onClick={() => setPublicGroupsQuery('')} className="text-gray-400" aria-label="Очистить поиск"><X size={15}/></button></div></div>
            <div className="flex-1 min-h-0 overflow-y-auto p-4">
              {publicGroupsLoading && <div className="flex items-center justify-center gap-2 py-8 text-sm text-gray-500"><Loader2 size={18} className="animate-spin"/>Загружаем группы…</div>}
              {!publicGroupsLoading && !publicGroupsError && publicGroups.length === 0 && <p className="py-10 text-center text-sm text-gray-500">Пока открытых групп нет.</p>}
              {publicGroups.map((group) => <article key={group.id} className="flex items-center gap-3 p-3 mb-2 rounded-2xl border border-black/5 dark:border-white/10"><div className="w-11 h-11 rounded-2xl bg-brand/10 text-brand flex items-center justify-center shrink-0"><Users size={21}/></div><div className="min-w-0 flex-1"><h3 className="font-semibold text-sm text-gray-900 dark:text-gray-100 truncate">{group.title}</h3>{group.description && <p className="text-xs text-gray-500 dark:text-gray-400 line-clamp-2">{group.description}</p>}<p className="text-[11px] text-gray-400 mt-1">{group.memberCount} участников</p></div><button type="button" disabled={joiningGroupId !== null} onClick={() => void joinPublicGroup(group)} className="shrink-0 inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold bg-brand text-white disabled:opacity-60">{joiningGroupId === group.id ? <Loader2 size={14} className="animate-spin"/> : <UserPlus size={14}/>}Вступить</button></article>)}
              {publicGroupsError && <div role="alert" className="mt-2 rounded-xl border border-amber-300/60 bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">{publicGroupsError}</div>}
            </div>
          </section>
        </div>
      )}
      <CreateGroupModal />
    </div>
  )
}

function clsx(...classes: (string | false | undefined | null)[]) {
  return classes.filter(Boolean).join(' ')
}
