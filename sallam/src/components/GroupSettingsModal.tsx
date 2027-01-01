import { useEffect, useMemo, useState } from 'react'
import { Copy, Link2, Plus, RefreshCcw, Users, X, ArrowLeftRight, Trash2 } from 'lucide-react'
import { useChatStore } from '@/store/chatStore'
import { useT } from '@/lib/i18n'
import { addSallamGroupBot, readSallamSession, searchSallamUsers } from '@/lib/sallam-api'
import { discoverBots } from '@/lib/bot-directory-api'
import type { PublicBot } from '@/lib/bot-directory-api'
import type { SallamUser } from '@/lib/sallam-api'

export default function GroupSettingsModal() {
  const {
    chats,
    sallamConversationIds,
    showGroupSettingsModal,
    activeGroupSettingsId,
    groupSettings,
    closeGroupSettingsModal,
    updateGroupProfile,
    addGroupMember,
    openGroupSettingsModal,
    removeGroupMember,
    changeGroupMemberRole,
    transferGroupOwnership,
    deleteGroup,
    uploadGroupAvatar,
    regenerateGroupInviteLink,
  } = useChatStore()

  const t = useT()
  const [copied, setCopied] = useState(false)
  const [idCopyStatus, setIdCopyStatus] = useState<'idle' | 'copied' | 'error'>('idle')
  const [groupName, setGroupName] = useState('')
  const [groupDescription, setGroupDescription] = useState('')
  const [groupType, setGroupType] = useState<'private' | 'public'>('private')
  const [memberSearch, setMemberSearch] = useState('')
  const [transferUserId, setTransferUserId] = useState('')
  const [avatarBusy, setAvatarBusy] = useState(false)
  const [profileSaving, setProfileSaving] = useState(false)
  const [profileSaved, setProfileSaved] = useState(false)
  const [addingUserId, setAddingUserId] = useState<string | null>(null)
  const [leaving, setLeaving] = useState(false)
  const [remoteUsers, setRemoteUsers] = useState<SallamUser[]>([])
  const [remoteSearchBusy, setRemoteSearchBusy] = useState(false)
  const [remoteSearchError, setRemoteSearchError] = useState<string | null>(null)
  const [remoteBots, setRemoteBots] = useState<PublicBot[]>([])
  const [botSearchBusy, setBotSearchBusy] = useState(false)
  const [botSearchError, setBotSearchError] = useState<string | null>(null)
  const currentUserId = readSallamSession()?.userId
  const myRole = activeGroupSettingsId ? groupSettings[activeGroupSettingsId]?.members.find((member) => member.id === currentUserId)?.role : undefined

  const group = useMemo(
    () => chats.find((chat) => chat.id === activeGroupSettingsId),
    [chats, activeGroupSettingsId],
  )

  const settings = activeGroupSettingsId ? groupSettings[activeGroupSettingsId] : undefined
  const availableUsers = useMemo(() => {
    if (!settings) return []
    const existingIds = new Set(settings.members.map((member) => member.id))
    const query = memberSearch.trim().toLowerCase()
    const phoneDigits = query.replace(/\D/g, '')
    return chats
      .filter((chat) => !chat.isGroup && !chat.isBot && !!chat.peerId && sallamConversationIds.includes(chat.id) && !existingIds.has(chat.peerId))
      .filter((chat) => {
        if (!query) return true
        const byText = [chat.name, chat.login, chat.id]
          .filter(Boolean)
          .some((value) => value!.toLowerCase().includes(query))
        const byPhone = phoneDigits.length > 0 && !!chat.phone && chat.phone.replace(/\D/g, '').includes(phoneDigits)
        return byText || byPhone
      })
  }, [chats, sallamConversationIds, settings, memberSearch])

  useEffect(() => {
    const query = memberSearch.trim()
    if (query.length < 2 || !settings) {
      setRemoteUsers([])
      setRemoteSearchBusy(false)
      setRemoteSearchError(null)
      return
    }
    let cancelled = false
    const timer = window.setTimeout(() => {
      setRemoteSearchBusy(true)
      setRemoteSearchError(null)
      void searchSallamUsers(query).then((users) => {
        if (cancelled) return
        const existingIds = new Set(settings.members.map((member) => member.id))
        setRemoteUsers(users.filter((user) => !existingIds.has(user.id)))
      }).catch((error) => {
        if (!cancelled) setRemoteSearchError(error instanceof Error ? error.message : 'Не удалось найти пользователей.')
      }).finally(() => {
        if (!cancelled) setRemoteSearchBusy(false)
      })
    }, 250)
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [memberSearch, settings?.members])

  useEffect(() => {
    const query = memberSearch.trim()
    if (query.length < 2 || !settings || !group) {
      setRemoteBots([])
      setBotSearchBusy(false)
      setBotSearchError(null)
      return
    }
    let cancelled = false
    const timer = window.setTimeout(() => {
      setBotSearchBusy(true)
      setBotSearchError(null)
      void discoverBots(query.replace(/^@/, '')).then((bots) => {
        if (cancelled) return
        setRemoteBots(bots)
      }).catch((error) => {
        if (!cancelled) setBotSearchError(error instanceof Error ? error.message : 'Не удалось найти ботов.')
      }).finally(() => {
        if (!cancelled) setBotSearchBusy(false)
      })
    }, 250)
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [memberSearch, settings?.members, group?.id])

  useEffect(() => {
    if (!group) return
    setGroupName(group.name || '')
    setGroupDescription(group.description || '')
    setGroupType(groupSettings[group.id]?.groupType || 'private')
    setMemberSearch('')
    setIdCopyStatus('idle')
  }, [group?.id])

  if (!showGroupSettingsModal || !group) return null
  if (!settings) return (
    <div className="fixed inset-0 z-[90] flex items-center justify-center bg-black/45 p-4">
      <div role="status" className="rounded-2xl bg-white px-6 py-5 text-sm text-gray-700 shadow-xl dark:bg-surface-dark dark:text-gray-200">Загружаем участников и настройки группы…</div>
    </div>
  )

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(settings.inviteLink)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1200)
    } catch {
      // no-op for unsupported clipboard API
    }
  }

  const handleCopyGroupId = async () => {
    try {
      await navigator.clipboard.writeText(group.id)
      setIdCopyStatus('copied')
    } catch {
      setIdCopyStatus('error')
    }
  }

  const handleSaveProfile = async () => {
    if (!group || profileSaving) return
    setProfileSaving(true)
    setProfileSaved(false)
    try {
      await updateGroupProfile(group.id, { name: groupName, description: groupDescription, groupType })
      setProfileSaved(true)
      window.setTimeout(() => setProfileSaved(false), 2500)
    } catch (error) {
      window.alert(error instanceof Error ? error.message : 'Не удалось сохранить профиль группы.')
    } finally {
      setProfileSaving(false)
    }
  }

  const handleAddMember = async (userId: string, name: string) => {
    if (!group || addingUserId) return
    setAddingUserId(userId)
    try {
      await addGroupMember(group.id, userId, name)
      setRemoteUsers((current) => current.filter((item) => item.id !== userId))
    } catch (error) {
      window.alert(error instanceof Error ? error.message : 'Не удалось добавить участника.')
    } finally {
      setAddingUserId(null)
    }
  }

  const handleAddBot = async (bot: PublicBot) => {
    if (!group || addingUserId) return
    setAddingUserId(bot.id)
    try {
      await addSallamGroupBot(group.id, bot.id)
      setRemoteBots((current) => current.filter((item) => item.id !== bot.id))
      await openGroupSettingsModal(group.id)
    } catch (error) {
      if (error && typeof error === 'object' && 'status' in error) {
        const apiError = error as { status: number; code?: string; message?: string }
        console.error('[SALLAM_GROUP_BOT_ADD] failed', { groupId: group.id, botId: bot.id, status: apiError.status, code: apiError.code, message: apiError.message })
        window.alert(`Не удалось добавить бота. Код: ${apiError.code || 'UNKNOWN'}, HTTP: ${apiError.status}. ${apiError.message || ''}`)
      } else {
        console.error('[SALLAM_GROUP_BOT_ADD] failed', error)
        window.alert(error instanceof Error ? error.message : 'Не удалось добавить бота в группу.')
      }
    } finally {
      setAddingUserId(null)
    }
  }

  const handleLeaveGroup = async () => {
    if (!group || !currentUserId || leaving) return
    setLeaving(true)
    try {
      await removeGroupMember(group.id, currentUserId)
    } catch (error) {
      setLeaving(false)
      window.alert(error instanceof Error ? error.message : 'Не удалось выйти из группы.')
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 bg-black/45 backdrop-blur-sm flex items-center justify-center p-4"
      onClick={closeGroupSettingsModal}
    >
      <div
        className="sgo-group-settings-dialog flex w-full max-w-lg flex-col overflow-hidden rounded-2xl bg-white dark:bg-surface-dark border border-gray-200/60 dark:border-gray-700/40 shadow-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-center justify-between px-5 py-4 border-b border-gray-200/60 dark:border-gray-700/40">
          <h3 className="text-[17px] font-semibold text-gray-900 dark:text-gray-100">{t('group.settings')}</h3>
          <button
            onClick={closeGroupSettingsModal}
            className="w-8 h-8 rounded-full flex items-center justify-center hover:bg-black/5 dark:hover:bg-white/10"
          >
            <X size={18} className="text-gray-500" />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4 space-y-5">
          <div className="space-y-2">
            <label htmlFor="sallam-group-id" className="text-[13px] font-medium text-gray-600 dark:text-gray-300">{t('group.id')}</label>
            <div className="flex items-center gap-2">
              <input id="sallam-group-id" type="text" readOnly value={group.id}
                onFocus={(event) => event.currentTarget.select()}
                className="min-w-0 flex-1 h-11 rounded-xl px-3 bg-gray-50 dark:bg-surface-variant-dark border border-gray-200/60 dark:border-gray-700/40 font-mono text-xs text-gray-800 dark:text-gray-100" />
              <button type="button" onClick={() => { void handleCopyGroupId() }}
                aria-label={t('group.copyId')} title={t('group.copyId')}
                className="shrink-0 h-11 px-3 rounded-xl bg-gray-100 dark:bg-surface-variant-dark text-gray-700 dark:text-gray-200">
                <Copy size={16} />
              </button>
            </div>
            <p className="text-xs text-gray-500 dark:text-gray-400">{t('group.idHint')}</p>
            {idCopyStatus === 'copied' && <p role="status" className="text-xs text-brand">{t('group.idCopied')}</p>}
            {idCopyStatus === 'error' && <p role="alert" className="text-xs text-red-500">{t('group.idCopyError')}</p>}
          </div>
          <div className="space-y-2.5">
            <p className="text-[13px] font-medium text-gray-600 dark:text-gray-300">{t('group.profile')}</p>
            <div className="flex items-center gap-3">
              {group.avatar ? (
                <img src={group.avatar} alt="" className="h-14 w-14 rounded-2xl object-cover" />
              ) : (
                <div className="h-14 w-14 rounded-2xl bg-brand/10 text-brand flex items-center justify-center text-xl">👥</div>
              )}
              <label className="cursor-pointer rounded-xl bg-gray-100 dark:bg-surface-variant-dark px-3 py-2 text-sm text-gray-700 dark:text-gray-200">
                {avatarBusy ? t('group.avatarLoading') : t('group.avatarChange')}
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp,image/gif"
                  className="hidden"
                  disabled={avatarBusy || myRole === 'MEMBER'}
                  onChange={(event) => {
                    const file = event.target.files?.[0]
                    if (!file) return
                    if (file.size > 5 * 1024 * 1024) {
                      window.alert('Фото группы должно быть не больше 5 МБ.')
                      event.target.value = ''
                      return
                    }
                    setAvatarBusy(true)
                    void uploadGroupAvatar(group.id, file)
                      .then(() => window.alert('Фото группы сохранено. Оно будет видно всем участникам.'))
                      .catch((error) => window.alert(error instanceof Error ? error.message : 'Не удалось загрузить фото группы.'))
                      .finally(() => setAvatarBusy(false))
                    event.target.value = ''
                  }}
                />
              </label>
            </div>
            <p className="text-xs leading-5 text-gray-500 dark:text-gray-400">
              JPEG, PNG или WebP. Рекомендуемый размер — квадрат 512 × 512 пикселей, до 5 МБ. Если фото прямоугольное, оно будет аккуратно обрезано по центру.
            </p>
            <input
              type="text"
              maxLength={100}
              disabled={myRole !== 'OWNER' && myRole !== 'ADMIN'}
              value={groupName}
              onChange={(event) => setGroupName(event.target.value)}
              placeholder={t('group.name')}
              className="w-full h-11 rounded-xl px-3 bg-gray-50 dark:bg-surface-variant-dark border border-gray-200/60 dark:border-gray-700/40 text-sm text-gray-800 dark:text-gray-100"
            />
            <input
              type="text"
              maxLength={500}
              disabled={myRole !== 'OWNER' && myRole !== 'ADMIN'}
              value={groupDescription}
              onChange={(event) => setGroupDescription(event.target.value)}
              placeholder={t('group.description')}
              className="w-full h-11 rounded-xl px-3 bg-gray-50 dark:bg-surface-variant-dark border border-gray-200/60 dark:border-gray-700/40 text-sm text-gray-800 dark:text-gray-100"
            />
            <div className="grid grid-cols-2 gap-2">
              <button type="button" disabled={myRole !== 'OWNER' && myRole !== 'ADMIN'} onClick={() => setGroupType('private')} className={'rounded-xl border px-3 py-2 text-left text-xs ' + (groupType === 'private' ? 'border-brand bg-brand/10 text-brand' : 'border-gray-200 dark:border-gray-700')}>
                🔒 Приватная — по приглашению
              </button>
              <button type="button" disabled={myRole !== 'OWNER' && myRole !== 'ADMIN'} onClick={() => setGroupType('public')} className={'rounded-xl border px-3 py-2 text-left text-xs ' + (groupType === 'public' ? 'border-brand bg-brand/10 text-brand' : 'border-gray-200 dark:border-gray-700')}>
                🌐 Открытая — в каталоге
              </button>
            </div>
            <button
              onClick={handleSaveProfile}
              disabled={(myRole !== 'OWNER' && myRole !== 'ADMIN') || profileSaving}
              className="h-10 px-4 rounded-xl bg-brand text-white text-sm font-medium disabled:opacity-60"
            >
              {profileSaving ? 'Сохраняем…' : profileSaved ? 'Сохранено ✓' : t('profile.save')}
            </button>
            {profileSaved && <p role="status" className="text-xs font-medium text-emerald-600">Изменения профиля группы сохранены.</p>}
          </div>

          <div>
            <div className="flex items-center gap-2 mb-2">
              <Users size={14} className="text-gray-500" />
              <p className="text-[13px] font-medium text-gray-600 dark:text-gray-300">
                {t('group.members', { n: settings.members.length })}
              </p>
            </div>
            <div className="max-h-36 overflow-y-auto space-y-1.5 pr-1">
              {settings.members.map((member) => (
                <div
                  key={member.id}
                  className="px-3 py-2 rounded-lg bg-gray-50 dark:bg-surface-variant-dark text-sm text-gray-800 dark:text-gray-100 flex items-center justify-between gap-3"
                >
                  <div className="min-w-0">
                    <span className="block truncate">{member.name}</span>
                    <span className="text-[11px] text-gray-500 dark:text-gray-400">
                      {member.role === 'OWNER' ? t('group.owner') : member.role === 'ADMIN' ? t('group.admin') : t('group.member')}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {myRole === 'OWNER' && member.id !== currentUserId && member.role !== 'OWNER' && (
                      <select
                        value={member.role || 'MEMBER'}
                        onChange={(event) => { void changeGroupMemberRole(group.id, member.id, event.target.value as 'ADMIN' | 'MEMBER').catch((error) => window.alert(error instanceof Error ? error.message : 'Не удалось изменить роль.')) }}
                        className="h-8 rounded-lg px-2 text-xs bg-white dark:bg-surface-dark border border-gray-200 dark:border-gray-700"
                        aria-label="Роль участника"
                      >
                        <option value="MEMBER">Участник</option>
                        <option value="ADMIN">Администратор</option>
                      </select>
                    )}
                    {member.id !== currentUserId && (myRole === 'OWNER' || (myRole === 'ADMIN' && member.role === 'MEMBER')) && (
                      <button
                        onClick={() => { void removeGroupMember(group.id, member.id).catch((error) => window.alert(error instanceof Error ? error.message : 'Не удалось удалить участника.')) }}
                        className="w-7 h-7 rounded-md flex items-center justify-center hover:bg-red-100 dark:hover:bg-red-900/30 text-red-600 dark:text-red-300"
                        title={t('group.removeMember')}
                      >
                        <X size={14} />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>

          {(myRole === 'OWNER' || myRole === 'ADMIN') && (
          <div>
            <p className="text-[13px] font-medium text-gray-600 dark:text-gray-300 mb-2">
              {t('group.addMembers')}
            </p>
            <input
              type="text"
              value={memberSearch}
              onChange={(event) => setMemberSearch(event.target.value)}
              placeholder={t('group.memberSearch')}
              className="w-full h-10 rounded-xl px-3 mb-2.5 bg-gray-50 dark:bg-surface-variant-dark border border-gray-200/60 dark:border-gray-700/40 text-sm text-gray-800 dark:text-gray-100"
            />
            <div className="max-h-36 overflow-y-auto space-y-1.5 pr-1">
              {availableUsers.length === 0 && remoteUsers.length === 0 && !remoteSearchBusy && (
                <div className="px-3 py-2 rounded-lg bg-gray-50 dark:bg-surface-variant-dark text-sm text-gray-500 dark:text-gray-400">
                  {t('group.noUsers')}
                </div>
              )}
              {remoteSearchBusy && <div className="px-3 py-2 text-xs text-gray-500">Ищем пользователей SALLAM…</div>}
              {remoteSearchError && <div role="alert" className="px-3 py-2 text-xs text-red-500">{remoteSearchError}</div>}
              {availableUsers.map((user) => (
                <div
                  key={user.id}
                  className="px-3 py-2 rounded-lg bg-gray-50 dark:bg-surface-variant-dark text-sm text-gray-800 dark:text-gray-100 flex items-center justify-between gap-3"
                >
                  <div>
                    <div>{user.name}</div>
                    {user.login && <div className="text-xs text-gray-500 dark:text-gray-400">@{user.login}</div>}
                  </div>
                  <button
                    onClick={() => { void handleAddMember(user.peerId || user.id, user.name) }}
                    disabled={addingUserId !== null}
                    className="w-7 h-7 rounded-md flex items-center justify-center hover:bg-brand/15 text-brand disabled:opacity-50"
                    title={t('group.addMember')}
                  >
                    {addingUserId === (user.peerId || user.id) ? <span className="text-[10px]">…</span> : <Plus size={14} />}
                  </button>
                </div>
              ))}
              {remoteUsers.map((user) => (
                <div key={user.id} className="px-3 py-2 rounded-lg bg-gray-50 dark:bg-surface-variant-dark text-sm text-gray-800 dark:text-gray-100 flex items-center justify-between gap-3">
                  <div><div>{user.displayName || user.username}</div><div className="text-xs text-gray-500 dark:text-gray-400">@{user.username}</div></div>
                  <button onClick={() => { void handleAddMember(user.id, user.displayName || user.username) }} disabled={addingUserId !== null} className="w-7 h-7 rounded-md flex items-center justify-center hover:bg-brand/15 text-brand disabled:opacity-50" title={t('group.addMember')}>{addingUserId === user.id ? <span className="text-[10px]">…</span> : <Plus size={14} />}</button>
                </div>
              ))}
                          {remoteBots.map((bot) => (
                <div key={bot.id} className="px-3 py-2 rounded-lg bg-brand/5 dark:bg-brand/10 text-sm text-gray-800 dark:text-gray-100 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="truncate">{bot.display_name}</div>
                    <div className="text-xs text-gray-500 dark:text-gray-400">@{bot.username} · {t('chat.bot')}</div>
                  </div>
                  <button onClick={() => { void handleAddBot(bot) }} disabled={addingUserId !== null} className="w-7 h-7 shrink-0 rounded-md flex items-center justify-center hover:bg-brand/15 text-brand disabled:opacity-50" title={t('group.addMember')}>
                    {addingUserId === bot.id ? <span className="text-[10px]">…</span> : <Plus size={14} />}
                  </button>
                </div>
              ))}
              {botSearchBusy && <div className="px-3 py-2 text-xs text-gray-500">{t('chat.bot')}…</div>}
              {botSearchError && <div role="alert" className="px-3 py-2 text-xs text-red-500">{botSearchError}</div>}
</div>
          </div>
          )}

          <div>
            <div className="flex items-center gap-2 mb-2">
              <Link2 size={14} className="text-gray-500" />
              <p className="text-[13px] font-medium text-gray-600 dark:text-gray-300">{t('group.invite')}</p>
            </div>
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={settings.inviteLink}
                readOnly
                className="flex-1 h-11 rounded-xl px-3 bg-gray-50 dark:bg-surface-variant-dark border border-gray-200/60 dark:border-gray-700/40 text-sm text-gray-800 dark:text-gray-100"
              />
              <button
                onClick={handleCopy}
                className="h-11 px-3 rounded-xl bg-gray-100 dark:bg-surface-variant-dark text-gray-700 dark:text-gray-200"
                title={t('common.copy')}
              >
                <Copy size={16} />
              </button>
              <button
                disabled={myRole !== 'OWNER' && myRole !== 'ADMIN'}
                onClick={() => { void regenerateGroupInviteLink(group.id).catch((error) => window.alert(error instanceof Error ? error.message : 'Не удалось обновить ссылку.')) }}
                className="h-11 px-3 rounded-xl bg-gray-100 dark:bg-surface-variant-dark text-gray-700 dark:text-gray-200"
                title={t('group.refreshLink')}
              >
                <RefreshCcw size={16} />
              </button>
            </div>
            {copied && <p className="text-xs text-brand mt-1.5">{t('group.copied')}</p>}
          </div>
          {myRole === 'OWNER' && (
            <div className="space-y-2 border-t border-gray-200/60 dark:border-gray-700/40 pt-4">
              <p className="text-[13px] font-medium text-gray-600 dark:text-gray-300">{t('group.transferOwner')}</p>
              <div className="flex gap-2">
                <select
                  value={transferUserId}
                  onChange={(event) => setTransferUserId(event.target.value)}
                  className="min-w-0 flex-1 h-10 rounded-xl px-3 bg-gray-50 dark:bg-surface-variant-dark border border-gray-200 dark:border-gray-700 text-sm"
                >
                  <option value="">{t('group.chooseOwner')}</option>
                  {settings.members.filter((member) => member.id !== currentUserId).map((member) => (
                    <option key={member.id} value={member.id}>{member.name}</option>
                  ))}
                </select>
                <button
                  disabled={!transferUserId}
                  onClick={() => {
                    if (!transferUserId || !window.confirm(t('group.transferConfirm'))) return
                    void transferGroupOwnership(group.id, transferUserId).then(() => setTransferUserId('')).catch((error) => window.alert(error instanceof Error ? error.message : 'Не удалось передать права.'))
                  }}
                  className="h-10 px-3 rounded-xl bg-brand/10 text-brand text-sm font-medium disabled:opacity-40"
                >
                  <ArrowLeftRight size={15} />
                </button>
              </div>
              <button
                onClick={() => {
                  if (!window.confirm(t('group.deleteConfirm'))) return
                  void deleteGroup(group.id).catch((error) => window.alert(error instanceof Error ? error.message : 'Не удалось удалить группу.'))
                }}
                className="w-full h-10 rounded-xl bg-red-50 dark:bg-red-900/20 text-red-600 dark:text-red-300 text-sm font-medium flex items-center justify-center gap-2"
              >
                <Trash2 size={15} /> {t('group.delete')}
              </button>
            </div>
          )}

          {myRole !== 'OWNER' && (
            <button
              onClick={() => { void handleLeaveGroup() }}
              disabled={leaving}
              className="w-full h-10 rounded-xl bg-red-50 dark:bg-red-900/20 text-red-600 dark:text-red-300 text-sm font-medium disabled:opacity-60"
            >
              {leaving ? 'Выходим…' : t('group.leave')}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
