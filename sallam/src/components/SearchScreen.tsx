import { useEffect, useMemo } from 'react'
import { useT } from '@/lib/i18n'
import { ArrowLeft, Search } from 'lucide-react'
import { useChatStore } from '@/store/chatStore'
import ChatItem from './ChatItem'
import { useHiddenChatsState } from '@/lib/hidden-chats'

export default function SearchScreen() {
  const {
    closeSearch,
    searchQuery,
    setSearchQuery,
    searchUsers,
    searchResults,
    chats,
    searchError,
    isSearching,
    setActiveChat,
    openSallamUserChat,
    openSallamBotChat,
  } = useChatStore()
  const t = useT()
  const hiddenState = useHiddenChatsState()

  useEffect(() => {
    const query = searchQuery.trim()
    const timer = window.setTimeout(() => {
      void searchUsers(query)
    }, 250)
    return () => window.clearTimeout(timer)
  }, [searchQuery, searchUsers])

  const hiddenPeerIds = useMemo(
    () => new Set(chats.filter((chat) => !hiddenState.unlocked && hiddenState.ids.includes(chat.id)).map((chat) => chat.peerId).filter(Boolean)),
    [chats, hiddenState.ids, hiddenState.unlocked],
  )

  const results = useMemo(() => {
    const seen = new Set<string>()
    return searchResults.filter((chat) => {
      const searchedUserId = chat.id.startsWith('sallam-user:') ? chat.id.slice('sallam-user:'.length) : ''
      if (!hiddenState.unlocked && (hiddenState.ids.includes(chat.id) || (!!chat.peerId && hiddenPeerIds.has(chat.peerId)) || (!!searchedUserId && hiddenPeerIds.has(searchedUserId)))) return false
      if (seen.has(chat.id)) return false
      seen.add(chat.id)
      return true
    })
  }, [hiddenPeerIds, hiddenState.ids, hiddenState.unlocked, searchResults])

  return (
    <div className="flex flex-col h-full sgo-screen sgo-search-screen">
      <header className="sgo-search-header flex items-center gap-3 px-3 pt-12 pb-3 safe-top glass-strong dark:glass-strong-dark z-10">
        <button
          onClick={() => {
            setSearchQuery('')
            closeSearch()
          }}
          className="w-10 h-10 rounded-full flex items-center justify-center hover:bg-black/5 dark:hover:bg-white/5 transition-all tap-target"
        >
          <ArrowLeft size={22} className="text-gray-700 dark:text-gray-300" />
        </button>
        <h1 className="text-[20px] font-bold text-gray-900 dark:text-gray-100">{t('search.title')}</h1>
      </header>

      <div className="px-4 pt-[15px] pb-2">
        <p className="text-[13px] text-gray-600 dark:text-gray-300">
          {t('search.hint')}
        </p>
      </div>

      <div className="px-4 pb-3">
        <div className="sgo-search-field sgo-glass sgo-glass-focus flex items-center gap-2.5 px-4 h-12 rounded-2xl">
          <Search size={18} className="text-gray-400 flex-shrink-0" />
          <input
            type="text"
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
            placeholder={t('search.placeholder')}
            className="flex-1 bg-transparent text-[15px] text-gray-900 dark:text-gray-100 placeholder-gray-400 outline-none"
            autoFocus
          />
        </div>
      </div>

      <div className="sgo-search-results flex-1 overflow-y-auto overscroll-contain">
        {searchError && searchQuery.trim().length >= 2 && (
          <div className="mx-4 my-2 rounded-xl border border-amber-300/60 bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
            {t('list.searchError', { error: searchError })}
          </div>
        )}

        {isSearching && (
          <div className="px-4 py-2 text-sm text-gray-500 dark:text-gray-400">{t('common.searching')}</div>
        )}

        {!isSearching && searchQuery.trim().length >= 2 && results.length === 0 && (
          <div className="px-4 py-2 text-sm text-gray-500 dark:text-gray-400">{t('common.nothingFound')}</div>
        )}

        {!isSearching && results.map((chat) => (
          <ChatItem
            key={`result-${chat.id}`}
            chat={chat}
            onClick={() => {
              if (chat.botId) {
                void openSallamBotChat(chat.botId)
              } else if (chat.id.startsWith('sallam-user:')) {
                void openSallamUserChat(chat.id.slice('sallam-user:'.length))
              } else {
                setActiveChat(chat.id)
                setSearchQuery('')
              }
            }}
          />
        ))}

        {!isSearching && searchQuery.trim().length < 2 && (
          <div className="px-4 py-2 text-sm text-gray-500 dark:text-gray-400">
            {t('search.min')}
          </div>
        )}
      </div>
    </div>
  )
}
