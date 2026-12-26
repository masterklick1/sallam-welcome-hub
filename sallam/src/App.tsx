import { useEffect, useState } from 'react'
import { useT } from '@/lib/i18n'
import { useUserSettingsStore } from '@/store/userSettingsStore'
import { useChatStore } from '@/store/chatStore'
import { useAuthStore } from '@/store/auth'
import ChatListScreen from '@/components/ChatListScreen'
import ChatScreen from '@/components/ChatScreen'
import CallsScreen from '@/components/CallsScreen'
import ContactsScreen from '@/components/ContactsScreen'
import BottomNavigation from '@/components/BottomNavigation'
import SettingsScreen from '@/components/SettingsScreen'
import SearchScreen from '@/components/SearchScreen'
import BotsScreen from '@/components/BotsScreen'
import BotDirectoryScreen from '@/components/BotDirectoryScreen'
import FullscreenImageViewer from '@/components/FullscreenImageViewer'
import { MessageCircle } from 'lucide-react'
import LoginScreen from '@/components/auth/LoginScreen'
import AppLockOverlay from '@/components/AppLockOverlay'
import CallOverlay from '@/components/CallOverlay'
import { sallamCallManager } from '@/lib/sallam-call-manager'
import { heartbeatSallamPresence, readSallamSession, joinSallamGroupByInvite } from '@/lib/sallam-api'
import { isRealtimeConnected, startSallamRealtime, stopSallamRealtime } from '@/lib/sallam-realtime'

export default function App() {
  const { view, darkMode, fullscreenImage, activeChatId } = useChatStore()
  const { isAuthenticated, isLoading, tryAutoLogin } = useAuthStore()
  const isDesktop = useDesktopLayout()
  const language = useUserSettingsStore((state) => state.language)

  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode)
  }, [darkMode])

  // Android/browser system Back is delivered as a history pop. Keep one
  // in-app guard while a nested screen is open so Back returns to the previous
  // SALLAM screen instead of leaving the app.
  useEffect(() => {
    const backGuardKey = '__sallamBackGuard'
    const pushBackGuard = () => {
      const currentState = window.history.state
      const nextState = currentState && typeof currentState === 'object'
        ? { ...currentState, [backGuardKey]: true }
        : { [backGuardKey]: true }
      window.history.pushState(nextState, '', window.location.href)
    }

    const ensureBackGuard = () => {
      const currentState = window.history.state
      if (!currentState || typeof currentState !== 'object' || currentState[backGuardKey] !== true) {
        pushBackGuard()
      }
    }

    const handleSystemBack = () => {
      const state = useChatStore.getState()
      const hasInAppScreen = state.view !== 'chatList' || !!state.activeChatId
      if (!hasInAppScreen && !state.fullscreenImage) return

      // Re-arm synchronously before changing React state; this prevents the
      // WebView/browser from navigating away while the screen transition renders.
      pushBackGuard()
      if (state.fullscreenImage) {
        state.setFullscreenImage(null)
        return
      }
      state.goBack()
    }

    ensureBackGuard()
    window.addEventListener('popstate', handleSystemBack)
    return () => window.removeEventListener('popstate', handleSystemBack)
  }, [view, activeChatId, fullscreenImage])


  useEffect(() => {
    document.documentElement.lang = language
  }, [language])

  useEffect(() => {
    void tryAutoLogin()
    const restoreWhenOnline = () => {
      if (!useAuthStore.getState().isAuthenticated && readSallamSession()) {
        void tryAutoLogin()
      }
    }
    window.addEventListener('online', restoreWhenOnline)
    return () => window.removeEventListener('online', restoreWhenOnline)
  }, [tryAutoLogin])

  useEffect(() => {
    if (!isAuthenticated) return
    startSallamRealtime()
    return () => stopSallamRealtime()
  }, [isAuthenticated])

  // Call signaling shares the authenticated realtime socket but owns a separate
  // WebRTC lifecycle. It never changes the message/E2EE transport.
  useEffect(() => {
    if (!isAuthenticated) return
    return sallamCallManager.start()
  }, [isAuthenticated])

  // Invite links are resolved only after the user has authenticated.
  useEffect(() => {
    if (!isAuthenticated) return
    const match = window.location.pathname.match(/^\/invite\/([A-Za-z0-9_-]{16,64})\/?$/)
    if (!match) return
    let cancelled = false
    void (async () => {
      try {
        const joined = await joinSallamGroupByInvite(match[1])
        await useChatStore.getState().initFromSallam()
        if (cancelled) return
        useChatStore.setState({ activeChatId: joined.conversationId, view: 'chat' })
        await useChatStore.getState().loadSallamMessages(joined.conversationId)
        window.history.replaceState(null, '', '/')
      } catch (error) {
        console.error('SALLAM group invite could not be opened:', error)
        window.alert(error instanceof Error ? error.message : 'Ссылка-приглашение недействительна.')
        window.history.replaceState(null, '', '/')
      }
    })()
    return () => { cancelled = true }
  }, [isAuthenticated])

  // Heartbeat the active device so online/last-seen reflects real activity.
  useEffect(() => {
    if (!isAuthenticated) return
    let sending = false
    const heartbeat = async () => {
      if (sending || document.visibilityState !== 'visible' || !navigator.onLine) return
      sending = true
      try { await heartbeatSallamPresence() }
      catch (error) { console.warn('SALLAM presence heartbeat failed:', error) }
      finally { sending = false }
    }
    void heartbeat()
    const timer = window.setInterval(() => { void heartbeat() }, 20000)
    window.addEventListener('online', heartbeat)
    document.addEventListener('visibilitychange', heartbeat)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('online', heartbeat)
      document.removeEventListener('visibilitychange', heartbeat)
    }
  }, [isAuthenticated])

  // Realtime updates the inbox; HTTP polling runs only while the socket is unavailable.
  useEffect(() => {
    if (!isAuthenticated) return

    let refreshing = false
    let intervalId: number | null = null
    const refreshConversations = async () => {
      if (refreshing || document.visibilityState !== 'visible' || isRealtimeConnected()) return
      refreshing = true
      try {
        await useChatStore.getState().initFromSallam()
      } catch (error) {
        console.warn('SALLAM inbox refresh failed; keeping the current chat list:', error)
      } finally {
        refreshing = false
      }
    }
    const updateFallbackPolling = () => {
      if (isRealtimeConnected()) {
        if (intervalId !== null) window.clearInterval(intervalId)
        intervalId = null
      } else if (intervalId === null) {
        intervalId = window.setInterval(() => { void refreshConversations() }, 3500)
        void refreshConversations()
      }
    }
    const refreshWhenVisible = () => { if (document.visibilityState === 'visible' && !isRealtimeConnected()) void refreshConversations() }
    updateFallbackPolling()
    window.addEventListener('sallam-realtime-status', updateFallbackPolling)
    window.addEventListener('online', refreshWhenVisible)
    document.addEventListener('visibilitychange', refreshWhenVisible)
    return () => {
      if (intervalId !== null) window.clearInterval(intervalId)
      window.removeEventListener('sallam-realtime-status', updateFallbackPolling)
      window.removeEventListener('online', refreshWhenVisible)
      document.removeEventListener('visibilitychange', refreshWhenVisible)
    }
  }, [isAuthenticated])

  useEffect(() => {
    if (!isAuthenticated) return

    let cancelled = false
    const initializeChats = async () => {
      try {
        await useChatStore.getState().initFromSallam()
      } catch (error) {
        if (cancelled || !useAuthStore.getState().isAuthenticated) return
        console.error('SALLAM chat initialization failed; keeping the current SALLAM session active:', error)
      }
    }

    void initializeChats()
    return () => {
      cancelled = true
    }
  }, [isAuthenticated])

  if (isLoading && !isAuthenticated) {
    return (
      <div className="h-full w-full flex items-center justify-center">
        <div className="w-10 h-10 border-4 border-brand border-t-transparent rounded-full animate-spin" />
      </div>
    )
  }

  if (!isAuthenticated) {
    return <LoginScreen />
  }

  const showSettings = view === 'settings' || view === 'profile'
  const showSearch = view === 'search'
  const showBots = view === 'bots'
  const showBotDirectory = view === 'botDirectory'
  const showCalls = view === 'calls'
  const showContacts = view === 'contacts'

  if (showSettings || showSearch || showBots || showBotDirectory || showCalls || showContacts) {
    const standalone = showSearch ? <SearchScreen /> : showBots ? <BotsScreen /> : showBotDirectory ? <BotDirectoryScreen /> : showCalls ? <CallsScreen /> : showContacts ? <ContactsScreen /> : <SettingsScreen />
    return (
      <div className="sgo-app h-full w-full overflow-hidden relative">
        {isDesktop ? (
          <div className="h-full w-full max-w-[1600px] mx-auto p-3 md:p-4 lg:p-6">
            <div className="h-full rounded-3xl overflow-hidden shadow-2xl shadow-black/10 dark:shadow-black/30 border border-white/50 dark:border-white/10">
              {standalone}
            </div>
          </div>
        ) : (
          <>{standalone}{!showSearch && !showBots && <BottomNavigation />}</>
        )}
      </div>
    )
  }

  return (
    <div className="sgo-app h-full w-full overflow-hidden relative">
      {isDesktop ? (
        <div className="h-full w-full max-w-[1600px] mx-auto p-3 md:p-4 lg:p-6">
          <div className="h-full grid grid-cols-[360px_1fr] gap-4">
            <div className="h-full rounded-3xl overflow-hidden shadow-2xl shadow-black/10 dark:shadow-black/30 border border-white/50 dark:border-white/10">
              <ChatListScreen isDesktop />
            </div>
            <div className="h-full rounded-3xl overflow-hidden shadow-2xl shadow-black/10 dark:shadow-black/30 border border-white/50 dark:border-white/10">
              {activeChatId ? (
                <ChatScreen isDesktop />
              ) : (
                <EmptyDesktopState />
              )}
            </div>
          </div>
        </div>
      ) : (
        <div className="relative h-full w-full">
          {view === 'chatList' && <ChatListScreen />}
          {view === 'chat' && <ChatScreen />}
          {view !== 'chat' && <BottomNavigation />}
        </div>
      )}

      {fullscreenImage && <FullscreenImageViewer />}
      <CallOverlay />
      <AppLockOverlay />
    </div>
  )
}

function useDesktopLayout(): boolean {
  const [isDesktop, setIsDesktop] = useState(() => window.matchMedia('(min-width: 1024px)').matches)

  useEffect(() => {
    const media = window.matchMedia('(min-width: 1024px)')
    const onChange = (event: MediaQueryListEvent) => {
      setIsDesktop(event.matches)
    }
    media.addEventListener('change', onChange)
    return () => media.removeEventListener('change', onChange)
  }, [])

  return isDesktop
}

function EmptyDesktopState() {
  const t = useT()
  return (
    <div className="sgo-screen h-full flex flex-col items-center justify-center text-center px-6">
      <div className="w-20 h-20 rounded-3xl bg-gradient-to-br from-cyan-400/20 to-violet-500/20 border border-white/20 flex items-center justify-center mb-5 shadow-lg shadow-indigo-500/10">
        <MessageCircle size={36} className="text-cyan-300" />
      </div>
      <h2 className="text-2xl font-bold text-gray-900 dark:text-gray-100 mb-2">SALLAM GO</h2>
      <p className="text-sm text-gray-600 dark:text-gray-400 max-w-sm">
        {t('empty.desktop')}
      </p>
    </div>
  )
}
