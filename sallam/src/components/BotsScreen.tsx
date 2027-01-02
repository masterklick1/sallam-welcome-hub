import { useEffect, useMemo, useState } from 'react'
import { ArrowLeft, Bot, BookOpen, Copy, ExternalLink, Info, KeyRound, Plus, RefreshCw, Save, Send, ShieldOff, Trash2, Webhook } from 'lucide-react'
import { useChatStore } from '@/store/chatStore'
import { useAuthStore } from '@/store/auth'
import { t as translateNow, useT } from '@/lib/i18n'
import {
  createBot,
  getBotAnalytics,
  type BotAnalytics,
  getBotUpdateQueueStatus,
  listBotCommands,
  saveBotCommands,
  type BotCommand,
  type BotUpdateQueueStatus,
  createTestUpdate,
  deleteBot,
  deleteBotWebhook,
  listBots,
  listBotKnowledge,
  backfillBotKnowledge,
  uploadBotKnowledge,
  deleteBotKnowledge,
  type BotKnowledgeDocument,
  regenerateBotToken,
  revokeBotToken,
  setBotWebhook,
  updateBot,
  type BotRecord,
} from '@/lib/bot-api'

function provisionStatusLabel(status?: BotRecord['provision_status']): string {
  if (status === 'ready') return translateNow('bots.status.ready')
  if (status === 'failed') return translateNow('bots.status.failed')
  return translateNow('bots.status.pending')
}

function provisionStatusClasses(status?: BotRecord['provision_status']): string {
  if (status === 'ready') return 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300'
  if (status === 'failed') return 'bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300'
  return 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300'
}

interface BotsScreenProps {
  embedded?: boolean
}

export default function BotsScreen({ embedded = false }: BotsScreenProps) {
  const t = useT()
  const { goBack } = useChatStore()
  const { userId } = useAuthStore()
  const [bots, setBots] = useState<BotRecord[]>([])
  const [selectedBotId, setSelectedBotId] = useState<string | null>(null)
  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [isSavingSettings, setIsSavingSettings] = useState(false)
  const [settingsSaved, setSettingsSaved] = useState(false)
  const [tokenPreview, setTokenPreview] = useState<string | null>(null)
  const [knowledgeDocuments, setKnowledgeDocuments] = useState<BotKnowledgeDocument[]>([])
  const [knowledgeLoading, setKnowledgeLoading] = useState(false)
  const [knowledgeUploading, setKnowledgeUploading] = useState(false)
  const [knowledgeBackfilling, setKnowledgeBackfilling] = useState(false)
  const [knowledgeBackfillResult, setKnowledgeBackfillResult] = useState<{ indexed: number; scanned: number; remainingUnknown: boolean } | null>(null)
  const [knowledgeError, setKnowledgeError] = useState<string | null>(null)
  const [botCommands, setBotCommands] = useState<BotCommand[]>([])
  const [commandName, setCommandName] = useState('')
  const [commandDescription, setCommandDescription] = useState('')
  const [commandsLoading, setCommandsLoading] = useState(false)
  const [commandsSaving, setCommandsSaving] = useState(false)
  const [commandsSaved, setCommandsSaved] = useState(false)
  const [commandsError, setCommandsError] = useState<string | null>(null)
  const [analytics, setAnalytics] = useState<BotAnalytics | null>(null)
  const [analyticsDays, setAnalyticsDays] = useState<7 | 30>(7)
  const [analyticsLoading, setAnalyticsLoading] = useState(false)
  const [analyticsError, setAnalyticsError] = useState<string | null>(null)
  const [queueStatus, setQueueStatus] = useState<BotUpdateQueueStatus | null>(null)
  const [queueLoading, setQueueLoading] = useState(false)
  const [queueError, setQueueError] = useState<string | null>(null)
  const [isTestingUpdate, setIsTestingUpdate] = useState(false)
  const [testUpdateResult, setTestUpdateResult] = useState<{ botId: string; updateId: number; createdAt: string } | null>(null)

  const [newName, setNewName] = useState('')
  const [newUsername, setNewUsername] = useState('')
  const [newAbout, setNewAbout] = useState('')

  const selectedBot = useMemo(
    () => bots.find((bot) => bot.id === selectedBotId) ?? null,
    [bots, selectedBotId],
  )

  const [editName, setEditName] = useState('')
  const [editUsername, setEditUsername] = useState('')
  const [editAbout, setEditAbout] = useState('')
  const [welcomeMessage, setWelcomeMessage] = useState('')
  const [botInstructions, setBotInstructions] = useState('')
  const [autoReplyEnabled, setAutoReplyEnabled] = useState(false)
  const [webhookUrl, setWebhookUrl] = useState('')
  const [webhookSecret, setWebhookSecret] = useState('')
  const selectedBotReady = selectedBot?.provision_status === 'ready'

  async function refreshAnalytics(days: 7 | 30 = analyticsDays) {
    if (!selectedBot) return
    setAnalyticsLoading(true)
    setAnalyticsError(null)
    try {
      setAnalytics(await getBotAnalytics(selectedBot.id, days))
    } catch (err) {
      setAnalyticsError(err instanceof Error ? err.message : t('bots.analyticsError'))
    } finally {
      setAnalyticsLoading(false)
    }
  }

  useEffect(() => {
    setAnalytics(null)
    setAnalyticsError(null)
    if (selectedBot) void refreshAnalytics(analyticsDays)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedBot?.id])


  useEffect(() => {
    if (!userId) return
    void reloadBots(userId)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId])

  useEffect(() => {
    let cancelled = false
    setKnowledgeDocuments([])
    setKnowledgeError(null)
    if (!selectedBot) return
    setKnowledgeLoading(true)
    void listBotKnowledge(selectedBot.id)
      .then((documents) => { if (!cancelled) setKnowledgeDocuments(documents) })
      .catch((err) => { if (!cancelled) setKnowledgeError(err instanceof Error ? err.message : 'Не удалось загрузить документы.') })
      .finally(() => { if (!cancelled) setKnowledgeLoading(false) })
    return () => { cancelled = true }
  }, [selectedBot?.id])

  async function handleKnowledgeUpload(file?: File) {
    if (!selectedBot || !file || knowledgeUploading) return
    setKnowledgeError(null)
    setKnowledgeUploading(true)
    try {
      await uploadBotKnowledge(selectedBot.id, file)
      setKnowledgeDocuments(await listBotKnowledge(selectedBot.id))
    } catch (err) {
      setKnowledgeError(err instanceof Error ? err.message : 'Не удалось загрузить документ.')
    } finally {
      setKnowledgeUploading(false)
    }
  }

  async function handleKnowledgeBackfill() {
    if (!selectedBot || knowledgeBackfilling) return
    setKnowledgeError(null)
    setKnowledgeBackfillResult(null)
    setKnowledgeBackfilling(true)
    try {
      const result = await backfillBotKnowledge(selectedBot.id)
      setKnowledgeBackfillResult({ indexed: result.indexed, scanned: result.scanned, remainingUnknown: result.remainingUnknown })
    } catch (err) {
      setKnowledgeError(err instanceof Error ? err.message : t("bots.err.knowledge"))
    } finally {
      setKnowledgeBackfilling(false)
    }
  }

  async function handleKnowledgeDelete(document: BotKnowledgeDocument) {
    if (!selectedBot || !window.confirm(`Удалить документ «${document.file_name}»?`)) return
    setKnowledgeError(null)
    try {
      await deleteBotKnowledge(selectedBot.id, document.id)
      setKnowledgeDocuments((current) => current.filter((item) => item.id !== document.id))
    } catch (err) {
      setKnowledgeError(err instanceof Error ? err.message : 'Не удалось удалить документ.')
    }
  }

  useEffect(() => {
    let cancelled = false
    setBotCommands([])
    setCommandsError(null)
    setCommandsSaved(false)
    if (!selectedBot) return
    setCommandsLoading(true)
    void listBotCommands(selectedBot.id)
      .then((commands) => { if (!cancelled) setBotCommands(commands) })
      .catch((err) => { if (!cancelled) setCommandsError(err instanceof Error ? err.message : t('bots.err.commands')) })
      .finally(() => { if (!cancelled) setCommandsLoading(false) })
    return () => { cancelled = true }
  }, [selectedBot?.id, t])

  function handleAddCommand() {
    const command = commandName.trim()
    const description = commandDescription.trim()
    if (!/^[a-z0-9_]{1,32}$/.test(command) || !description || description.length > 256 ||
        botCommands.some((item) => item.command === command) || botCommands.length >= 100) return
    setBotCommands((current) => [...current, { command, description }])
    setCommandName('')
    setCommandDescription('')
    setCommandsSaved(false)
  }

  async function handleSaveCommands() {
    if (!selectedBot || commandsSaving) return
    setCommandsSaving(true)
    setCommandsError(null)
    setCommandsSaved(false)
    try {
      const saved = await saveBotCommands(selectedBot.id, botCommands)
      setBotCommands(saved)
      setCommandsSaved(true)
    } catch (err) {
      setCommandsError(err instanceof Error ? err.message : t('bots.err.commands'))
    } finally {
      setCommandsSaving(false)
    }
  }
  useEffect(() => {
    let cancelled = false
    setQueueStatus(null)
    setQueueError(null)
    if (!selectedBot) return
    const refresh = async () => {
      try {
        const status = await getBotUpdateQueueStatus(selectedBot.id)
        if (!cancelled) { setQueueStatus(status); setQueueError(null) }
      } catch (err) {
        if (!cancelled) setQueueError(err instanceof Error ? err.message : t('bots.err.queue'))
      } finally {
        if (!cancelled) setQueueLoading(false)
      }
    }
    setQueueLoading(true)
    void refresh()
    const timer = window.setInterval(() => { void refresh() }, 15000)
    return () => { cancelled = true; window.clearInterval(timer) }
  }, [selectedBot?.id, t])
  useEffect(() => {
    setEditName(selectedBot?.display_name ?? '')
    setEditUsername(selectedBot?.username ?? '')
    setEditAbout(selectedBot?.about ?? '')
    setWelcomeMessage(selectedBot?.welcome_message ?? '')
    setBotInstructions(selectedBot?.instructions ?? '')
    setAutoReplyEnabled(selectedBot?.auto_reply_enabled ?? false)
    setSettingsSaved(false)
    setWebhookUrl(selectedBot?.webhook_url ?? '')
    setWebhookSecret('')
  }, [selectedBot])

  useEffect(() => {
    if (!userId || !selectedBot || selectedBot.provision_status !== 'pending') {
      return
    }
    let cancelled = false
    let timer: number | undefined

    const poll = async () => {
      if (cancelled) return
      await reloadBots(userId, true)
      if (cancelled) return
      timer = window.setTimeout(poll, 4000)
    }

    timer = window.setTimeout(poll, 2500)
    return () => {
      cancelled = true
      if (timer !== undefined) {
        window.clearTimeout(timer)
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId, selectedBot?.id, selectedBot?.provision_status])

  async function reloadBots(ownerId: string, silent = false) {
    if (!silent) {
      setIsLoading(true)
      setError(null)
    }
    try {
      const data = await listBots(ownerId)
      setBots(data)
      setSelectedBotId((prev) => prev ?? data[0]?.id ?? null)
    } catch (err) {
      if (!silent) {
        setError(err instanceof Error ? err.message : t('bots.err.load'))
      }
    } finally {
      if (!silent) {
        setIsLoading(false)
      }
    }
  }

  async function handleCreate() {
    if (!userId) return
    setError(null)
    setTokenPreview(null)
    try {
      const data = await createBot(userId, {
        display_name: newName,
        username: newUsername,
        about: newAbout,
      })
      setBots((prev) => [data.bot, ...prev])
      setSelectedBotId(data.bot.id)
      setTokenPreview(data.api_token)
      setNewName('')
      setNewUsername('')
      setNewAbout('')
    } catch (err) {
      setError(err instanceof Error ? err.message : t('bots.err.create'))
    }
  }

  async function handleSave() {
    if (!userId || !selectedBot || isSavingSettings) return
    setError(null)
    setSettingsSaved(false)
    setIsSavingSettings(true)
    try {
      const updated = await updateBot(userId, selectedBot.id, {
        display_name: editName,
        username: editUsername,
        about: editAbout,
        welcome_message: welcomeMessage,
        instructions: botInstructions,
        auto_reply_enabled: autoReplyEnabled,
      })
      setBots((prev) => prev.map((bot) => (bot.id === updated.id ? updated : bot)))
      setSettingsSaved(true)
    } catch (err) {
      setError(err instanceof Error ? err.message : t('bots.err.save'))
    } finally {
      setIsSavingSettings(false)
    }
  }

  async function handleRegenerateToken() {
    if (!userId || !selectedBot) return
    if (!window.confirm(t('bots.confirmRegenerateToken', { name: selectedBot.display_name }))) return
    setError(null)
    try {
      const data = await regenerateBotToken(userId, selectedBot.id)
      setBots((prev) => prev.map((bot) => (bot.id === data.bot.id ? data.bot : bot)))
      setTokenPreview(data.api_token)
    } catch (err) {
      setError(err instanceof Error ? err.message : t('bots.err.newKey'))
    }
  }

  async function handleRevokeToken() {
    if (!userId || !selectedBot) return
    if (!window.confirm(t('bots.confirmRevokeToken', { name: selectedBot.display_name }))) return
    setError(null)
    try {
      const data = await revokeBotToken(userId, selectedBot.id)
      setBots((prev) => prev.map((bot) => (bot.id === data.id ? data : bot)))
      setTokenPreview(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : t('bots.err.revokeKey'))
    }
  }

  async function handleSetWebhook() {
    if (!userId || !selectedBot) return
    setError(null)
    try {
      const updated = await setBotWebhook(userId, selectedBot.id, {
        url: webhookUrl,
        secret: webhookSecret,
      })
      setBots((prev) => prev.map((bot) => (bot.id === updated.id ? updated : bot)))
      setWebhookSecret('')
    } catch (err) {
      setError(err instanceof Error ? err.message : t('bots.err.saveWebhook'))
    }
  }

  async function handleDeleteWebhook() {
    if (!userId || !selectedBot) return
    if (!window.confirm(t('bots.confirmDeleteWebhook', { name: selectedBot.display_name }))) return
    setError(null)
    try {
      const updated = await deleteBotWebhook(userId, selectedBot.id)
      setBots((prev) => prev.map((bot) => (bot.id === updated.id ? updated : bot)))
      setWebhookUrl('')
      setWebhookSecret('')
    } catch (err) {
      setError(err instanceof Error ? err.message : t('bots.err.deleteWebhook'))
    }
  }

  async function handleDeleteBot() {
    if (!userId || !selectedBot) return
    if (!window.confirm(t('bots.deleteConfirm', { name: selectedBot.display_name }))) return
    setError(null)
    setTokenPreview(null)
    try {
      await deleteBot(userId, selectedBot.id)
      const nextBots = bots.filter((bot) => bot.id !== selectedBot.id)
      setBots(nextBots)
      setSelectedBotId((prev) => (prev === selectedBot.id ? (nextBots[0]?.id ?? null) : prev))
    } catch (err) {
      setError(err instanceof Error ? err.message : t('bots.err.delete'))
    }
  }

  async function handleTestUpdate() {
    if (!userId || !selectedBot || isTestingUpdate) return
    setError(null)
    setQueueError(null)
    setTestUpdateResult(null)
    setIsTestingUpdate(true)
    try {
      const chatId = `bot:${selectedBot.id}`
      const update = await createTestUpdate(userId, selectedBot.id, {
        chat_id: chatId,
        text: `Manual test at ${new Date().toISOString()}`,
      })
      setTestUpdateResult({ botId: selectedBot.id, updateId: update.update_id, createdAt: update.created_at })
      try {
        const status = await getBotUpdateQueueStatus(selectedBot.id)
        setQueueStatus(status)
      } catch (statusError) {
        setQueueError(statusError instanceof Error ? statusError.message : t('bots.err.queue'))
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t('bots.err.test'))
    } finally {
      setIsTestingUpdate(false)
    }
  }

  return (
    <div className={embedded ? 'h-full' : 'flex flex-col h-full sgo-screen'}>
      {!embedded && (
        <header className="flex items-center gap-3 px-3 pt-12 pb-3 safe-top glass-strong dark:glass-strong-dark z-10">
          <button onClick={goBack} aria-label={t('common.back')} className="w-10 h-10 rounded-full flex items-center justify-center hover:bg-black/5 dark:hover:bg-white/5 transition-all tap-target">
            <ArrowLeft size={22} className="text-gray-700 dark:text-gray-300" />
          </button>
          <div className="min-w-0">
            <h1 className="text-[20px] font-bold text-gray-900 dark:text-gray-100">{t('bots.pageTitle')}</h1>
            <p className="text-xs text-gray-500 dark:text-gray-400">{t('bots.pageSubtitle')}</p>
          </div>
        </header>
      )}

      <div className={embedded ? 'p-4 space-y-5' : 'flex-1 overflow-y-auto overscroll-contain p-4 space-y-5'}>
        <section className="rounded-2xl border border-brand/20 bg-brand/5 dark:bg-brand/10 p-4 space-y-3">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-brand/10 flex items-center justify-center shrink-0"><Bot size={21} className="text-brand" /></div>
            <div className="min-w-0">
              <h2 className="font-semibold text-gray-900 dark:text-gray-100">{t('bots.welcomeTitle')}</h2>
              <p className="text-sm text-gray-600 dark:text-gray-300 mt-1">{t('bots.welcomeText')}</p>
            </div>
          </div>
          <div className="grid gap-2 sm:grid-cols-3">
            <div className="rounded-xl bg-white/70 dark:bg-black/10 p-3"><span className="text-xs font-semibold text-brand">1.</span><p className="text-sm font-medium mt-1">{t('bots.stepCreate')}</p><p className="text-xs text-gray-500 mt-1">{t('bots.stepCreateDesc')}</p></div>
            <div className="rounded-xl bg-white/70 dark:bg-black/10 p-3"><span className="text-xs font-semibold text-brand">2.</span><p className="text-sm font-medium mt-1">{t('bots.stepConnect')}</p><p className="text-xs text-gray-500 mt-1">{t('bots.stepConnectDesc')}</p></div>
            <div className="rounded-xl bg-white/70 dark:bg-black/10 p-3"><span className="text-xs font-semibold text-brand">3.</span><p className="text-sm font-medium mt-1">{t('bots.stepLaunch')}</p><p className="text-xs text-gray-500 mt-1">{t('bots.stepLaunchDesc')}</p></div>
          </div>
          <p className="text-xs text-gray-500 dark:text-gray-400 flex items-start gap-2"><Info size={14} className="shrink-0 mt-0.5" />{t('bots.currentLimit')}</p>
        </section>

        <a href="/bot-api/" target="_blank" rel="noopener noreferrer" className="flex items-center justify-between gap-3 rounded-xl border border-brand/20 bg-white/70 dark:bg-white/5 px-4 py-3 text-sm font-medium text-brand hover:bg-brand/5 transition">
          <span className="flex items-center gap-2"><BookOpen size={17} />{t('bots.publicDocs')}</span>
          <ExternalLink size={15} className="shrink-0" />
        </a>

        <section className="glass dark:glass-dark rounded-2xl p-4">
          <div className="mb-3">
            <h2 className="text-sm font-semibold text-gray-900 dark:text-gray-100">{t('bots.create')}</h2>
            <p className="text-xs text-gray-500 mt-1">{t('bots.createHint')}</p>
          </div>
          <div className="grid gap-3">
            <label className="grid gap-1 text-xs font-medium text-gray-700 dark:text-gray-300">
              {t('bots.fieldName')}
              <input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder={t('bots.nameExample')} className="px-3 py-2.5 rounded-xl bg-white/70 dark:bg-[#1a2534] border border-white/40 dark:border-white/10 text-sm font-normal" />
            </label>
            <label className="grid gap-1 text-xs font-medium text-gray-700 dark:text-gray-300">
              {t('bots.fieldUsername')}
              <input value={newUsername} onChange={(e) => setNewUsername(e.target.value.toLowerCase())} placeholder={t('bots.login')} autoCapitalize="none" autoCorrect="off" className="px-3 py-2.5 rounded-xl bg-white/70 dark:bg-[#1a2534] border border-white/40 dark:border-white/10 text-sm font-normal" />
              <span className="font-normal text-gray-500">{t('bots.usernameHint')}</span>
            </label>
            <label className="grid gap-1 text-xs font-medium text-gray-700 dark:text-gray-300">
              {t('bots.fieldAbout')}
              <textarea value={newAbout} onChange={(e) => setNewAbout(e.target.value)} placeholder={t('bots.aboutExample')} rows={2} className="px-3 py-2.5 rounded-xl bg-white/70 dark:bg-[#1a2534] border border-white/40 dark:border-white/10 text-sm font-normal resize-none" />
            </label>
            <button onClick={() => void handleCreate()} disabled={!newName.trim() || !newUsername.trim()} className="mt-1 inline-flex items-center justify-center gap-2 px-4 py-3 rounded-xl bg-brand text-white font-medium hover:bg-brand/90 transition disabled:opacity-50 disabled:cursor-not-allowed">
              <Plus size={16} />{t('bots.createAction')}
            </button>
          </div>
        </section>

        <section className="glass dark:glass-dark rounded-2xl p-4">
          <div className="flex items-center justify-between gap-3 mb-3">
            <div><h2 className="text-sm font-semibold text-gray-900 dark:text-gray-100">{t('bots.mine')}</h2><p className="text-xs text-gray-500 mt-1">{t('bots.mineHint')}</p></div>
            <button onClick={() => userId && void reloadBots(userId)} className="inline-flex items-center gap-1.5 text-xs text-gray-600 dark:text-gray-300 hover:text-brand transition"><RefreshCw size={13} />{t('common.refresh')}</button>
          </div>
          {isLoading ? <div className="text-sm text-gray-500">{t('common.loading')}</div> : bots.length === 0 ? (
            <div className="rounded-xl border border-dashed border-gray-300 dark:border-white/15 p-4 text-center"><Bot size={24} className="mx-auto text-gray-400 mb-2" /><p className="text-sm font-medium">{t('bots.empty')}</p><p className="text-xs text-gray-500 mt-1">{t('bots.emptyHint')}</p></div>
          ) : (
            <div className="space-y-2">
              {bots.map((bot) => (
                <button key={bot.id} onClick={() => setSelectedBotId(bot.id)} className={'w-full text-left rounded-xl border px-3 py-3 transition ' + (selectedBotId === bot.id ? 'border-brand bg-brand/10' : 'border-white/30 dark:border-white/10 bg-white/60 dark:bg-[#182333]')}>
                  <div className="flex items-center gap-2"><Bot size={16} className="text-brand shrink-0" /><span className="text-sm font-medium truncate">{bot.display_name}</span><span className={'ml-auto shrink-0 rounded-full px-2 py-1 text-[10px] font-semibold ' + provisionStatusClasses(bot.provision_status)}>{provisionStatusLabel(bot.provision_status)}</span></div>
                  <div className="text-xs text-gray-500 mt-1">@{bot.username}</div>
                </button>
              ))}
            </div>
          )}
        </section>

        {selectedBot && (
          <section className="glass dark:glass-dark rounded-2xl p-4 space-y-4">
            <div>
              <h2 className="text-sm font-semibold text-gray-900 dark:text-gray-100">{t('bots.manage')} · {selectedBot.display_name}</h2>
              <p className="text-xs text-gray-500 mt-1">{t('bots.manageHint')}</p>
            </div>
            <section className="rounded-xl border border-brand/20 bg-brand/5 dark:bg-brand/10 p-3 space-y-3">
              <div>
                <h3 className="text-sm font-semibold text-gray-900 dark:text-gray-100">{t('bots.commandsTitle')}</h3>
                <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">{t('bots.commandsHelp')}</p>
                <p className="text-[11px] text-gray-500 mt-1">{t('bots.commandsLimit')}</p>
              </div>
              {commandsLoading ? <p className="text-xs text-gray-500">{t('common.loading')}</p> : (
                <div className="space-y-2">
                  {botCommands.map((item, index) => (
                    <div key={index} className="grid grid-cols-1 sm:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)_auto] gap-2 rounded-lg bg-white/60 dark:bg-black/10 p-2">
                      <label className="grid gap-1 text-[11px] text-gray-500">{t('bots.commandName')}
                        <input value={item.command} maxLength={32} autoCapitalize="none" autoCorrect="off" onChange={(event) => { const value = event.target.value.toLowerCase(); setBotCommands((current) => current.map((entry, i) => i === index ? { ...entry, command: value } : entry)); setCommandsSaved(false) }} className="min-w-0 px-2 py-2 rounded-lg bg-white dark:bg-[#1a2534] border border-gray-200 dark:border-white/10 text-sm text-gray-900 dark:text-gray-100" />
                      </label>
                      <label className="grid gap-1 text-[11px] text-gray-500">{t('bots.commandDescription')}
                        <input value={item.description} maxLength={256} onChange={(event) => { const value = event.target.value; setBotCommands((current) => current.map((entry, i) => i === index ? { ...entry, description: value } : entry)); setCommandsSaved(false) }} className="min-w-0 px-2 py-2 rounded-lg bg-white dark:bg-[#1a2534] border border-gray-200 dark:border-white/10 text-sm text-gray-900 dark:text-gray-100" />
                      </label>
                      <button type="button" onClick={() => { setBotCommands((current) => current.filter((_, i) => i !== index)); setCommandsSaved(false) }} aria-label={t('bots.removeCommand')} className="self-end p-2 rounded-lg text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30"><Trash2 size={15} /></button>
                    </div>
                  ))}
                </div>
              )}
              <div className="grid grid-cols-1 sm:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)_auto] gap-2">
                <input value={commandName} onChange={(event) => setCommandName(event.target.value.toLowerCase().replace(/^\//, ''))} maxLength={32} placeholder={t('bots.commandName')} autoCapitalize="none" autoCorrect="off" className="min-w-0 px-3 py-2.5 rounded-xl bg-white/70 dark:bg-[#1a2534] border border-white/40 dark:border-white/10 text-sm" />
                <input value={commandDescription} onChange={(event) => setCommandDescription(event.target.value)} maxLength={256} placeholder={t('bots.commandDescription')} className="min-w-0 px-3 py-2.5 rounded-xl bg-white/70 dark:bg-[#1a2534] border border-white/40 dark:border-white/10 text-sm" />
                <button type="button" onClick={handleAddCommand} disabled={!/^[a-z0-9_]{1,32}$/.test(commandName.trim()) || !commandDescription.trim() || botCommands.length >= 100 || botCommands.some((item) => item.command === commandName.trim())} className="px-3 py-2 rounded-xl bg-brand text-white text-xs disabled:opacity-50">{t('bots.addCommand')}</button>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <button type="button" onClick={() => void handleSaveCommands()} disabled={commandsLoading || commandsSaving} className="px-3 py-2 rounded-xl bg-brand text-white text-xs disabled:opacity-50">{commandsSaving ? t('common.loading') : t('bots.saveCommands')}</button>
                {commandsSaved ? <span role="status" className="text-xs text-emerald-600 dark:text-emerald-400">{t('bots.commandsSaved')}</span> : null}
              </div>
              {commandsError ? <p role="alert" className="text-xs text-red-600 dark:text-red-400 break-words">{commandsError}</p> : null}
            </section>
            <div className="grid gap-3">
              <label className="grid gap-1 text-xs font-medium text-gray-700 dark:text-gray-300">{t('bots.fieldName')}<input value={editName} onChange={(e) => { setEditName(e.target.value); setSettingsSaved(false) }} className="px-3 py-2.5 rounded-xl bg-white/70 dark:bg-[#1a2534] border border-white/40 dark:border-white/10 text-sm font-normal w-full" /></label>
              <label className="grid gap-1 text-xs font-medium text-gray-700 dark:text-gray-300">{t('bots.fieldUsername')}<input value={editUsername} onChange={(e) => { setEditUsername(e.target.value.toLowerCase()); setSettingsSaved(false) }} autoCapitalize="none" autoCorrect="off" className="px-3 py-2.5 rounded-xl bg-white/70 dark:bg-[#1a2534] border border-white/40 dark:border-white/10 text-sm font-normal w-full" /></label>
              <label className="grid gap-1 text-xs font-medium text-gray-700 dark:text-gray-300">{t('bots.fieldAbout')}<textarea value={editAbout} onChange={(e) => { setEditAbout(e.target.value); setSettingsSaved(false) }} rows={2} className="px-3 py-2.5 rounded-xl bg-white/70 dark:bg-[#1a2534] border border-white/40 dark:border-white/10 text-sm font-normal w-full resize-none" /></label>
              <label className="grid gap-1 text-xs font-medium text-gray-700 dark:text-gray-300">
                Приветственное сообщение
                <textarea value={welcomeMessage} onChange={(e) => { setWelcomeMessage(e.target.value); setSettingsSaved(false) }} maxLength={1000} rows={3} placeholder="Например: Здравствуйте! Чем могу помочь?" className="px-3 py-2.5 rounded-xl bg-white/70 dark:bg-[#1a2534] border border-white/40 dark:border-white/10 text-sm font-normal w-full resize-y" />
                <span className="font-normal text-gray-500">{welcomeMessage.length}/1000</span>
              </label>
              <label className="grid gap-1 text-xs font-medium text-gray-700 dark:text-gray-300">
                Инструкции для бота
                <textarea value={botInstructions} onChange={(e) => { setBotInstructions(e.target.value); setSettingsSaved(false) }} maxLength={4000} rows={5} placeholder="Опиши роль бота, стиль общения и правила ответов." className="px-3 py-2.5 rounded-xl bg-white/70 dark:bg-[#1a2534] border border-white/40 dark:border-white/10 text-sm font-normal w-full resize-y" />
                <span className="font-normal text-gray-500">{botInstructions.length}/4000</span>
              </label>
              <label className={`flex items-start gap-3 rounded-xl border border-white/40 dark:border-white/10 p-3 text-sm ${selectedBotReady ? '' : 'opacity-60'}`}>
                <input
                  type="checkbox"
                  checked={autoReplyEnabled}
                  disabled={!selectedBotReady || isSavingSettings}
                  onChange={(e) => { setAutoReplyEnabled(e.target.checked); setSettingsSaved(false) }}
                  className="mt-0.5 h-4 w-4 accent-brand"
                />
                <span className="grid gap-1">
                  <span className="font-medium text-gray-800 dark:text-gray-100">{t('bots.autoReplyTitle')}</span>
                  <span className="text-xs font-normal text-gray-500">
                    {selectedBotReady ? t('bots.autoReplyHelp') : t('bots.autoReplyPending')}
                  </span>
                </span>
              </label>
            </div>
            <>{settingsSaved ? <p role="status" className="text-xs text-emerald-600 dark:text-emerald-400">Настройки сохранены.</p> : null}</>
            <div className="flex flex-wrap gap-2">
              <button onClick={() => void handleSave()} disabled={isSavingSettings} className="inline-flex items-center gap-1.5 px-3 py-2.5 rounded-xl bg-brand text-white text-sm disabled:opacity-60"><Save size={14} />{isSavingSettings ? 'Сохранение…' : t('common.save')}</button>
              <button onClick={() => void handleDeleteBot()} className="inline-flex items-center gap-1.5 px-3 py-2.5 rounded-xl bg-rose-700 text-white text-sm"><Trash2 size={14} />{t('bots.delete')}</button>
            </div>
            <div className="rounded-xl border border-white/40 dark:border-white/10 p-3 space-y-2 text-xs text-gray-600 dark:text-gray-300">
              <div className="flex items-center gap-2"><span className="font-semibold">{t('bots.statusLabel')}</span><span className={'rounded-full px-2 py-1 font-semibold ' + provisionStatusClasses(selectedBot.provision_status)}>{provisionStatusLabel(selectedBot.provision_status)}</span></div>
              <p>{t('bots.statusExplanation')}</p>
              {selectedBot.provision_status === 'pending' ? <p>{t('bots.autoRefresh')}</p> : null}
              {selectedBot.provision_error ? <p className="text-red-600">{t('bots.error', { text: selectedBot.provision_error })}</p> : null}
            </div>

            <section className="rounded-xl border border-brand/25 bg-brand/5 dark:bg-brand/10 p-3 space-y-3">
              <div className="flex items-center gap-2"><BookOpen size={17} className="text-brand" /><div><h3 className="text-sm font-semibold text-gray-900 dark:text-gray-100">База знаний</h3><p className="text-xs text-gray-500">Загружайте TXT-документы, чтобы AI-бот отвечал по вашим материалам.</p></div></div>
              <label className={`flex items-center justify-center gap-2 rounded-xl border border-dashed border-brand/40 px-3 py-4 text-sm font-medium cursor-pointer hover:bg-brand/5 ${knowledgeUploading ? 'opacity-60 pointer-events-none' : ''}`}>
                <Plus size={16} />{knowledgeUploading ? 'Загрузка…' : 'Добавить TXT, DOCX или PDF'}
                <input type="file" accept=".txt,.docx,.pdf,text/plain,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/pdf" className="sr-only" disabled={knowledgeUploading || !selectedBotReady} onChange={(event) => { const file = event.target.files?.[0]; void handleKnowledgeUpload(file); event.currentTarget.value = '' }} />
              </label>
              <button type="button" onClick={() => void handleKnowledgeBackfill()} disabled={!selectedBotReady || knowledgeBackfilling || knowledgeLoading || knowledgeDocuments.length === 0} className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-brand/40 px-3 py-2.5 text-sm font-medium text-brand disabled:opacity-50"><RefreshCw size={15} className={knowledgeBackfilling ? "animate-spin" : ""} />{knowledgeBackfilling ? t("bots.knowledgeBackfillBusy") : t("bots.knowledgeBackfill")}</button>
              {knowledgeBackfillResult ? <p className="text-xs text-gray-600 dark:text-gray-300">{t("bots.knowledgeBackfillResult", { indexed: knowledgeBackfillResult.indexed, scanned: knowledgeBackfillResult.scanned })}{knowledgeBackfillResult.remainingUnknown ? ` · ${t("bots.knowledgeBackfillMore")}` : ""}</p> : null}
              <p className="text-[11px] text-gray-500">UTF-8 TXT, DOCX и PDF (включая сканы через Workers AI OCR), до 1 МБ и 100 страниц для PDF, максимум 50 документов.</p>
              {knowledgeLoading ? <p className="text-xs text-gray-500">Загрузка списка документов…</p> : knowledgeDocuments.length === 0 ? <p className="text-xs text-gray-500">Документов пока нет.</p> : (
                <ul className="space-y-2">
                  {knowledgeDocuments.map((document) => (
                    <li key={document.id} className="flex items-center gap-2 rounded-lg bg-white/60 dark:bg-black/10 px-3 py-2 min-w-0">
                      <BookOpen size={15} className="shrink-0 text-brand" />
                      <div className="min-w-0 flex-1"><p className="text-xs font-medium truncate">{document.file_name}</p><p className="text-[10px] text-gray-500">{(document.size_bytes / 1024).toFixed(1)} КБ · {document.chunks} фрагм. · {document.status}</p></div>
                      <button type="button" onClick={() => void handleKnowledgeDelete(document)} aria-label={`Удалить ${document.file_name}`} className="shrink-0 rounded-lg p-2 text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30"><Trash2 size={15} /></button>
                    </li>
                  ))}
                </ul>
              )}
              {knowledgeError ? <p role="alert" className="text-xs text-red-600 dark:text-red-400 break-words">{knowledgeError}</p> : null}
            </section>

            <details className="rounded-xl border border-white/40 dark:border-white/10 overflow-hidden">
              <summary className="cursor-pointer list-none flex items-center justify-between gap-3 p-3"><span className="flex items-center gap-2 text-sm font-semibold"><KeyRound size={16} />{t('bots.credentialsTitle')}</span><span className="text-xs text-gray-500">{t('bots.developerOnly')}</span></summary>
              <div className="px-3 pb-3 space-y-3">
                <p className="text-xs text-gray-500">{t('bots.credentialsHelp')}</p>
                <div className="flex flex-wrap gap-2">
                  <button onClick={() => void handleRegenerateToken()} className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-emerald-600 text-white text-xs"><KeyRound size={13} />{t('bots.newKey')}</button>
                  <button onClick={() => void handleRevokeToken()} className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-red-500 text-white text-xs"><ShieldOff size={13} />{t('bots.revokeKey')}</button>
                </div>
                <p className="text-[11px] text-amber-700 dark:text-amber-300">{t('bots.tokenWarning')}</p>
              </div>
            </details>

            <details className="rounded-xl border border-white/40 dark:border-white/10 overflow-hidden">
              <summary className="cursor-pointer list-none flex items-center justify-between gap-3 p-3"><span className="flex items-center gap-2 text-sm font-semibold"><RefreshCw size={16} />{t('bots.analyticsTitle')}</span><span className="text-xs text-gray-500">{analyticsDays === 7 ? t('bots.analytics7Days') : t('bots.analytics30Days')}</span></summary>
              <div className="px-3 pb-3 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs"><span>{t('bots.analyticsPeriod')}</span>
                    <button type="button" onClick={() => { setAnalyticsDays(7); void refreshAnalytics(7) }} aria-pressed={analyticsDays === 7} className="rounded-lg px-2.5 py-1.5 bg-brand text-white">{t('bots.analytics7Days')}</button>
                    <button type="button" onClick={() => { setAnalyticsDays(30); void refreshAnalytics(30) }} aria-pressed={analyticsDays === 30} className="rounded-lg px-2.5 py-1.5 bg-white/70 dark:bg-black/20">{t('bots.analytics30Days')}</button>
                  </div>
                  <button type="button" onClick={() => void refreshAnalytics()} disabled={analyticsLoading} className="text-xs text-brand hover:underline disabled:opacity-50">{analyticsLoading ? t('common.loading') : t('common.refresh')}</button>
                </div>
                {analyticsLoading && !analytics ? <p className="text-xs text-gray-500">{t('common.loading')}</p> : null}
                {analyticsError ? <p role="alert" className="text-xs text-red-600 dark:text-red-400 break-words">{analyticsError}</p> : null}
                {analytics ? <div className="space-y-2">
                  <div className="grid grid-cols-2 gap-2">
                    {([ ['bots.analyticsOutgoing', analytics.messages.outgoing], ['bots.analyticsAiReplies', analytics.messages.ai_replies], ['bots.analyticsActiveChats', analytics.messages.active_chats], ['bots.analyticsActiveUsers', analytics.messages.active_users] ] as const).map(([label, value]) => <div key={label} className="rounded-xl bg-white/60 dark:bg-black/10 p-3"><p className="text-[11px] text-gray-500">{t(label)}</p><p className="mt-1 text-xl font-semibold tabular-nums">{value}</p></div>)}
                  </div>
                  <div className="rounded-xl border border-white/30 dark:border-white/10 p-3 grid grid-cols-2 gap-3">
                    {([ ['bots.analyticsDelivered', analytics.webhook.delivered], ['bots.analyticsFailed', analytics.webhook.failed], ['bots.analyticsLatency', analytics.webhook.avg_latency_ms], ['bots.analyticsPending', analytics.webhook.pending_updates], ['bots.analyticsLastStatus', analytics.webhook.last_status ?? '—'] ] as const).map(([label, value]) => <div key={label}><p className="text-[11px] text-gray-500">{t(label)}</p><p className="text-sm font-semibold tabular-nums">{value}</p></div>)}
                  </div>
                  {analytics.webhook.last_error ? <p className="text-[11px] text-red-600 dark:text-red-400 break-words">{analytics.webhook.last_error}</p> : null}
                  {!analytics.messages.outgoing && !analytics.webhook.delivered && !analytics.webhook.failed ? <p className="text-xs text-gray-500">{t('bots.analyticsNoData')}</p> : null}
                </div> : !analyticsLoading && !analyticsError ? <p className="text-xs text-gray-500">{t('bots.analyticsNoData')}</p> : null}
              </div>
            </details>
            <details className="rounded-xl border border-white/40 dark:border-white/10 overflow-hidden">
              <summary className="cursor-pointer list-none flex items-center justify-between gap-3 p-3"><span className="flex items-center gap-2 text-sm font-semibold"><Webhook size={16} />{t('bots.webhookTitle')}</span><span className="text-xs text-gray-500">{t('bots.developerOnly')}</span></summary>
              <div className="px-3 pb-3 space-y-3">
                <p className="text-xs text-gray-500">{t('bots.webhookHelp')}</p>
                <p className="text-xs text-gray-500">{t('bots.deliveryModeGuide')}</p>
                <label className="grid gap-1 text-xs font-medium">{t('bots.webhookUrlLabel')}<input value={webhookUrl} onChange={(e) => setWebhookUrl(e.target.value)} placeholder="https://your-domain.com/sallam-webhook" type="url" autoCapitalize="none" className="px-3 py-2.5 rounded-xl bg-white/70 dark:bg-[#1a2534] border border-white/40 dark:border-white/10 text-sm font-normal w-full" /></label>
                <label className="grid gap-1 text-xs font-medium">{t('bots.webhookSecretLabel')}<input value={webhookSecret} onChange={(e) => setWebhookSecret(e.target.value)} placeholder={t('bots.webhookSecretPlaceholder')} type="password" minLength={16} autoComplete="new-password" className="px-3 py-2.5 rounded-xl bg-white/70 dark:bg-[#1a2534] border border-white/40 dark:border-white/10 text-sm font-normal w-full" /><span className="text-[11px] font-normal text-gray-500">{t('bots.webhookSecretHint')}</span></label>
                <div className="flex flex-wrap gap-2">
                  <button onClick={() => void handleSetWebhook()} disabled={!webhookUrl.trim() || webhookSecret.length < 16} className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-indigo-600 text-white text-xs disabled:opacity-50"><Webhook size={13} />{t('bots.saveWebhook')}</button>
                  <button onClick={() => void handleDeleteWebhook()} className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-500 text-white text-xs"><ShieldOff size={13} />{t('bots.deleteWebhook')}</button>
                  <button onClick={() => void handleTestUpdate()} disabled={!selectedBotReady || isTestingUpdate} className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-amber-500 text-white text-xs disabled:opacity-50"><Send size={13} />{isTestingUpdate ? t('bots.testing') : t('bots.test')}</button>
                </div>

                <div className="rounded-xl border border-white/30 dark:border-white/10 bg-white/60 dark:bg-black/10 p-3 space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-gray-800 dark:text-gray-200">{t('bots.queueTitle')}</span>
                    <button type="button" onClick={() => { setQueueLoading(true); void getBotUpdateQueueStatus(selectedBot.id).then(setQueueStatus).catch((err) => setQueueError(err instanceof Error ? err.message : t('bots.err.queue'))).finally(() => setQueueLoading(false)) }} className="text-xs text-brand hover:underline">{t('common.refresh')}</button>
                  </div>
                  {queueLoading && !queueStatus ? <p className="text-xs text-gray-500">{t('common.loading')}</p> : queueStatus ? <>
                    <p className="text-xs text-gray-600 dark:text-gray-300">{t('bots.deliveryMode')}: <strong>{queueStatus.mode === 'webhook' ? 'Webhook' : t('bots.pollingAvailable')}</strong></p>
                    <p className="text-xs text-gray-600 dark:text-gray-300">{t('bots.pendingUpdates')}: <strong className="tabular-nums">{queueStatus.pending_update_count}</strong></p>
                    {queueStatus.oldest_pending ? <div className="text-[11px] text-gray-500 space-y-0.5">
                      <p>{t('bots.oldestUpdate')}: #{queueStatus.oldest_pending.update_id} · {new Date(queueStatus.oldest_pending.created_at).toLocaleString()}</p>
                      <p>{t('bots.deliveryAttempts')}: {queueStatus.oldest_pending.delivery_attempts}</p>
                      {queueStatus.oldest_pending.next_attempt_at ? <p>{t('bots.nextRetry')}: {new Date(queueStatus.oldest_pending.next_attempt_at).toLocaleString()}</p> : null}
                      {queueStatus.oldest_pending.last_error ? <p className="text-red-600 dark:text-red-400 break-words">{queueStatus.oldest_pending.last_error}</p> : null}
                    </div> : <p className="text-[11px] text-emerald-600 dark:text-emerald-400">{t('bots.queueEmpty')}</p>}
                    {queueStatus.last_webhook_http_status !== null ? <p className="text-[11px] text-gray-500">{t('bots.lastWebhookStatus')}: {queueStatus.last_webhook_http_status}</p> : null}
                    {queueStatus.last_webhook_error ? <p className="text-[11px] text-red-600 dark:text-red-400 break-words">{queueStatus.last_webhook_error}</p> : null}
                    {queueStatus.last_webhook_delivery_at ? <p className="text-[11px] text-gray-500">{t('bots.lastDelivery')}: {new Date(queueStatus.last_webhook_delivery_at).toLocaleString()}</p> : null}
                  </> : null}
                  {queueError ? <p role="alert" className="text-xs text-red-600 dark:text-red-400 break-words">{queueError}</p> : null}
                  {testUpdateResult?.botId === selectedBot.id ? <div role="status" className="rounded-lg border border-emerald-200 dark:border-emerald-900/50 bg-emerald-50/70 dark:bg-emerald-950/20 p-2 space-y-1"><p className="text-xs font-semibold text-emerald-800 dark:text-emerald-300">{t('bots.testCreated', { id: testUpdateResult.updateId })}</p><p className="text-[11px] text-gray-600 dark:text-gray-300">{t('bots.testCreatedAt', { date: new Date(testUpdateResult.createdAt).toLocaleString() })}</p><p className="text-[11px] text-gray-600 dark:text-gray-300">{t('bots.testSyntheticNotice')}</p></div> : null}
                </div>
              </div>
            </details>
          </section>
        )}

        {tokenPreview && (
          <section className="rounded-2xl border border-amber-300/60 bg-amber-50 dark:bg-amber-950/30 p-4 space-y-2">
            <div className="flex items-center gap-2 text-amber-800 dark:text-amber-200"><KeyRound size={17} /><h2 className="text-sm font-semibold">{t('bots.keyOnce')}</h2></div>
            <p className="text-xs text-amber-800 dark:text-amber-200">{t('bots.keyOnceHelp')}</p>
            <code className="block text-xs break-all bg-black/85 text-emerald-300 p-3 rounded-xl select-all">{tokenPreview}</code>
            <button onClick={() => { void navigator.clipboard.writeText(tokenPreview).then(() => window.alert(t('bots.tokenCopied'))).catch(() => window.alert(t('bots.tokenCopyFailed'))) }} className="inline-flex items-center gap-2 px-3 py-2 rounded-xl bg-amber-600 text-white text-sm"><Copy size={14} />{t('common.copy')}</button>
          </section>
        )}

        <details className="glass dark:glass-dark rounded-2xl p-4">
          <summary className="cursor-pointer list-none flex items-center gap-2 font-semibold text-sm"><BookOpen size={17} className="text-brand" />{t('bots.guideTitle')}</summary>
          <div className="pt-3 space-y-3 text-sm text-gray-600 dark:text-gray-300">
            <p>{t('bots.guideIntro')}</p>
            <div><p className="font-semibold text-gray-900 dark:text-gray-100">{t('bots.guideStep1Title')}</p><p className="text-xs mt-1">{t('bots.guideStep1Text')}</p></div>
            <div><p className="font-semibold text-gray-900 dark:text-gray-100">{t('bots.guideStep2Title')}</p><p className="text-xs mt-1">{t('bots.guideStep2Text')}</p></div>
            <div><p className="font-semibold text-gray-900 dark:text-gray-100">{t('bots.guideStep3Title')}</p><p className="text-xs mt-1">{t('bots.guideStep3Text')}</p></div>
            <div><p className="font-semibold text-gray-900 dark:text-gray-100">{t('bots.guideStep4Title')}</p><p className="text-xs mt-1">{t('bots.guideStep4Text')}</p></div>
            <p className="text-xs flex items-start gap-2"><Info size={14} className="shrink-0 mt-0.5" />{t('bots.guideLimit')}</p>
          </div>
        </details>

        {error && <section role="alert" className="rounded-2xl p-3 bg-red-100/80 dark:bg-red-900/40 text-red-700 dark:text-red-300 text-sm">{error}</section>}
        {!embedded && <div className="safe-bottom" />}
      </div>
    </div>
  )
}
