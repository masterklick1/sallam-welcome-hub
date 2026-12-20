import { useEffect, useMemo } from 'react'
import { useChatStore } from '@/store/chatStore'
import { Search, MessageCircle, Settings, Users, Plus, SquarePen, X } from 'lucide-react'
import ChatItem from './ChatItem'
import CreateGroupModal from './CreateGroupModal'
import { useT } from '@/lib/i18n'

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
  const query = searchQuery.trim()
  const searchingPeople = query.length >= 2

  // One field searches both the user's own chats and everyone on SALLAM GO.
  useEffect(() => {
    const timer = window.setTimeout(() => { void searchUsers(query) }, 250)
    return () => window.clearTimeout(timer)
  }, [query, searchUsers])

  const filteredChats = useMemo(() => {
    if (!query) return chats
    const q = query.toLowerCase()
    const phoneDigits = q.replace(/\D/g, '')
    return chats.filter((chat) => {
      const byText = [chat.name, chat.login, chat.description, chat.id]
        .filter(Boolean)
        .some((field) => field!.toLowerCase().includes(q))
      const byPhone = phoneDigits.length > 0 && !!chat.phone && chat.phone.replace(/\D/g, '').includes(phoneDigits)
      return byText || byPhone
    })
  }, [chats, query])

  const people = useMemo(() => {
    if (!searchingPeople) return []
    const seen = new Set(filteredChats.map((chat) => chat.id))
    return searchResults.filter((chat) => {
      if (seen.has(chat.id)) return false
      seen.add(chat.id)
      return true
    })
  }, [filteredChats, searchResults, searchingPeople])

  const pinned = filteredChats.filter((c) => c.pinned)
  const unpinned = filteredChats.filter((c) => !c.pinned)
  const unreadTotal = chats.reduce((sum, c) => sum + (c.unread || 0), 0)
  const nothingToShow = filteredChats.length === 0 && people.length === 0 && !isSearching

  const iconButton = 'sgo-glass w-10 h-10 rounded-full flex items-center justify-center tap-target transition-transform duration-200 hover:scale-105 active:scale-95'

  return (
    <div className="sgo-screen flex flex-col h-full">
      <header className={clsx(
        'flex items-center justify-between gap-3 px-4 pb-3',
        isDesktop ? 'pt-6' : 'sgo-list-header',
      )}>
        <div className="min-w-0">
          <h1 className="sgo-title text-[26px] font-extrabold leading-[1.25] truncate">SALLAM GO</h1>
          <p className="text-[13px] text-gray-500 dark:text-gray-400 mt-0.5">
            {t('list.unread', { n: unreadTotal })}
          </p>
        </div>
        <div className="flex items-center gap-2 flex-shrink-0">
          <button onClick={openCreateGroupModal} className={iconButton} title={t('list.newGroup')} aria-label={t('list.newGroup')}>
            <span className="relative inline-flex items-center justify-center">
              <Users size={18} className="text-gray-600 dark:text-gray-300" />
              <Plus size={12} className="absolute -right-1 -bottom-1 text-gray-600 dark:text-gray-300" />
            </span>
          </button>
          <button onClick={openProfile} className={iconButton} title={t('list.settings')} aria-label={t('list.settings')}>
            <Settings size={20} className="text-gray-600 dark:text-gray-300" />
          </button>
        </div>
      </header>

      <div className="px-4 pb-3">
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

      <div className="flex-1 overflow-y-auto overscroll-contain pb-24">
        {pinned.length > 0 && (
          <div className="mb-2">
            <p className="px-4 py-2 text-[12px] font-semibold text-muted uppercase tracking-wider">
              {t('list.pinned')}
            </p>
            {pinned.map((chat) => (
              <ChatItem key={chat.id} chat={chat} onClick={() => setActiveChat(chat.id)} />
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
              <ChatItem key={chat.id} chat={chat} onClick={() => setActiveChat(chat.id)} />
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
                    setActiveChat(chat.id)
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

      <button type="button" onClick={openSearch} className="sgo-fab" title={t('list.newChat')} aria-label={t('list.newChat')}>
        <SquarePen size={24} />
      </button>

      <CreateGroupModal />
    </div>
  )
}

function clsx(...classes: (string | false | undefined | null)[]) {
  return classes.filter(Boolean).join(' ')
}
