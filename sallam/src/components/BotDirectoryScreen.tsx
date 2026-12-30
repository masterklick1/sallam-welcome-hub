import { useEffect, useState } from 'react'
import { useT } from '@/lib/i18n'
import { ArrowLeft, Bot, Loader2, MessageCircle, Search } from 'lucide-react'
import { discoverBots, type PublicBot } from '@/lib/bot-directory-api'
import { useChatStore } from '@/store/chatStore'

export default function BotDirectoryScreen() {
  const [bots, setBots] = useState<PublicBot[]>([])
  const t = useT()
  const [query, setQuery] = useState('')
  const [loading, setLoading] = useState(true)
  const [opening, setOpening] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const openBot = useChatStore((state) => state.openSallamBotChat)
  const close = () => useChatStore.setState({ view: 'contacts' })
  useEffect(() => {
    let active = true
    const timer = window.setTimeout(() => {
      setLoading(true); setError(null)
      void discoverBots(query).then((result) => { if (active) setBots(result) })
        .catch((reason) => { if (active) setError(reason instanceof Error ? reason.message : t('bots.directory.err.load')) })
        .finally(() => { if (active) setLoading(false) })
    }, 180)
    return () => { active = false; window.clearTimeout(timer) }
  }, [query, t])
  async function startChat(bot: PublicBot) {
    setOpening(bot.id); setError(null)
    try { await openBot(bot.id) }
    catch (reason) { setError(reason instanceof Error ? reason.message : t('bots.directory.err.open')) }
    finally { setOpening(null) }
  }
  return <section className='sgo-screen sgo-tab-screen flex h-full min-h-0 flex-col'>
    <header className='sgo-tab-header flex items-center gap-3 px-5'>
      <button type='button' onClick={close} className='sgo-tab-back' aria-label={t('bots.directory.back')}><ArrowLeft size={20}/></button>
      <div className='min-w-0 flex-1'><p className='sgo-chat-eyebrow'>SALLAM GO</p><h1 className='sgo-chat-heading'>{t('bots.directory.title')}</h1></div>
      <span className='sgo-tab-count'>{bots.length}</span>
    </header>
    <div className='px-5 pb-3'><p className='text-sm opacity-70 mb-3'>{t('bots.directory.subtitle')}</p>
      <label className='sgo-glass sgo-tab-search flex h-12 items-center gap-2.5 rounded-2xl px-4'><Search size={18} className='shrink-0 opacity-65'/><input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('bots.directory.searchPlaceholder')} aria-label={t('bots.directory.searchLabel')} className='min-w-0 flex-1 bg-transparent text-sm outline-none'/></label>
    </div>
    <div className='sgo-tab-scroll flex-1 overflow-y-auto px-4 pb-24'>
      {loading && <div className='flex items-center justify-center gap-2 py-12 text-sm opacity-70'><Loader2 size={18} className='animate-spin'/>{t('bots.directory.loading')}</div>}
      {!loading && error && <div role='alert' className='sgo-tab-message'>{error}</div>}
      {!loading && !error && bots.length === 0 && <div className='flex flex-col items-center gap-3 py-14 text-center opacity-70'><Bot size={38}/><p className='text-sm font-semibold'>{t('bots.directory.emptyTitle')}</p><p className='text-xs'>{t('bots.directory.emptyHint')}</p></div>}
      {!loading && bots.map((bot) => <article key={bot.id} className='sgo-tab-person gap-3'>
        <span className='sgo-tab-avatar'><Bot size={21}/></span>
        <span className='min-w-0 flex-1 text-left'><span className='block truncate text-sm font-semibold'>{bot.display_name}</span><span className='block truncate text-xs opacity-65'>@{bot.username}</span><span className='mt-1 block text-xs opacity-75'>{bot.about || t('bots.directory.defaultAbout')}</span></span>
        <button type='button' disabled={opening !== null} onClick={() => void startChat(bot)} className='inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-brand px-3 py-2 text-xs font-semibold text-white disabled:opacity-60'>{opening === bot.id ? <Loader2 size={14} className='animate-spin'/> : <MessageCircle size={14}/>}{t('bots.directory.start')}</button>
      </article>)}
    </div>
  </section>
}