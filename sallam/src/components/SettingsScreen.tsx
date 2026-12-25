import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react'
import { LANGUAGES, localeOf, useT } from '@/lib/i18n'
import { useChatStore } from '@/store/chatStore'
import { useAuthStore } from '@/store/auth'
import { getSallamPrivacy, updateSallamPrivacy, listSallamBlocked, unblockSallamUser, changeSallamPassword, revokeOtherSallamSessions, getMySallamProfile, updateMySallamProfile, uploadMySallamAvatar, downloadMySallamAvatar, type SallamAudience, type SallamBlockedUser } from '@/lib/sallam-api'
import { useUserSettingsStore, type AccentColor } from '@/store/userSettingsStore'
import BotsScreen from './BotsScreen'
import { listSallamDevices, revokeSallamDevice, type SallamDevice } from '@/lib/sallam-api'
import DeviceLinkPanel from './auth/DeviceLinkPanel'
import { appLock, type AutoLockMode } from '@/lib/app-lock'
import {
  ArrowLeft,
  Bell,
  Lock,
  Shield,
  Moon,
  Sun,
  Globe,
  HardDrive,
  LogOut,
  User,
  Palette,
  MessageSquare,
  Smartphone,
  Info,
  Key,
  Smile,
  Bot,
  Camera,
  Check,
  MonitorSmartphone,
  RefreshCw,
  Trash2,
} from 'lucide-react'
import {
  SettingsSection,
  SettingsItem,
  SettingsToggle,
  SettingsDivider,
} from './settings/SettingsItem'

type DetailView = 'none' | 'privacy' | 'security' | 'appearance' | 'accent' | 'language' | 'storage' | 'about' | 'bots' | 'devices'

export default function SettingsScreen() {
  const {
    view,
    goBack,
    openSettings,
    openProfile,
    darkMode,
    toggleDarkMode,
    emojiStyle,
    setEmojiStyle,
  } = useChatStore()
  const { logout, displayName, avatar, userId, sallamGoNumber } = useAuthStore()
  const {
    notificationsEnabled,
    chatNotificationsEnabled,
    vibrationEnabled,
    language,
    accentColor,
    mediaAutoload,
    setNotificationsEnabled,
    setChatNotificationsEnabled,
    setVibrationEnabled,
    setLanguage,
    setAccentColor,
    cycleMediaAutoload,
  } = useUserSettingsStore()

  const t = useT()
  const [detailView, setDetailView] = useState<DetailView>('none')
  const [savingProfile, setSavingProfile] = useState(false)
  const [devices, setDevices] = useState<SallamDevice[]>([])
  const [devicesLoading, setDevicesLoading] = useState(false)
  const [devicesError, setDevicesError] = useState('')
  const [devicesSuccess, setDevicesSuccess] = useState('')
  const [endingOtherSessions, setEndingOtherSessions] = useState(false)
  const [privacy, setPrivacy] = useState<{ showOnlineTo: SallamAudience; messagesFrom: SallamAudience } | null>(null)
  const [blockedUsers, setBlockedUsers] = useState<SallamBlockedUser[]>([])
  const [privacyLoading, setPrivacyLoading] = useState(false)
  const [privacyError, setPrivacyError] = useState('')
  const [revokingDeviceId, setRevokingDeviceId] = useState<string | null>(null)
  const [profileError, setProfileError] = useState('')
  const [profileSuccess, setProfileSuccess] = useState('')
  const [passwordBusy, setPasswordBusy] = useState(false)
  const [passwordError, setPasswordError] = useState('')
  const [passwordSuccess, setPasswordSuccess] = useState('')
  const [oldPassword, setOldPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [lockPin, setLockPin] = useState('')
  const [lockPinRepeat, setLockPinRepeat] = useState('')
  const [lockAuto, setLockAuto] = useState<AutoLockMode>(() => appLock.getAutoLock())
  const [lockMessage, setLockMessage] = useState('')
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const [profileName, setProfileName] = useState(displayName || '')
  const [profileBio, setProfileBio] = useState('')
  const [profileLoaded, setProfileLoaded] = useState(false)
  const [avatarDataUrl, setAvatarDataUrl] = useState<string | null>(avatar || null)
  const [selectedAvatarFile, setSelectedAvatarFile] = useState<File | null>(null)

  useEffect(() => {
    if (view !== 'settings') setDetailView('none')
  }, [view])

  useEffect(() => {
    setProfileName(displayName || '')
  }, [displayName])

  useEffect(() => {
    if (view !== 'profile') return
    let cancelled = false
    setProfileLoaded(false)
    setProfileError('')
    void getMySallamProfile().then((profile) => {
      if (cancelled) return
      setProfileName(profile.displayName || '')
      setProfileBio(profile.bio ?? '')
      setProfileLoaded(true)
    }).catch((error) => {
      if (cancelled) return
      setProfileError(error instanceof Error ? error.message : t('profile.saveFailed'))
    })
    return () => { cancelled = true }
  }, [view])

  useEffect(() => {
    setAvatarDataUrl(avatar || null)
  }, [avatar])

  const memoryUsageText = useMemo(() => {
    let bytes = 0
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i)
      if (!key) continue
      const value = localStorage.getItem(key) || ''
      bytes += key.length + value.length
    }
    const mb = bytes / (1024 * 1024)
    return t('settings.storage.cache', { mb: mb.toFixed(2) })
  }, [darkMode, emojiStyle, accentColor, language, mediaAutoload, t])

  const accentLabel = accentColor === 'indigo'
    ? t('settings.accent.indigo')
    : accentColor === 'emerald'
      ? t('settings.accent.emerald')
      : t('settings.accent.rose')
  const languageLabel = LANGUAGES.find((item) => item.code === language)?.label ?? 'Русский'
  const mediaAutoloadLabel = mediaAutoload === 'all'
    ? t('settings.media.all')
    : mediaAutoload === 'wifi'
      ? t('settings.media.wifi')
      : t('settings.media.off')

  const loadDevices = async () => {
    setDevicesLoading(true)
    setDevicesError('')
    try {
      setDevices(await listSallamDevices())
    } catch (error) {
      setDevicesError(error instanceof Error ? error.message : t('devices.loadFailed'))
    } finally {
      setDevicesLoading(false)
    }
  }

  const handleRevokeDevice = async (device: SallamDevice) => {
    if (!window.confirm(t('devices.revokeConfirm', { name: device.name }))) return
    setRevokingDeviceId(device.id)
    setDevicesError('')
    try {
      const result = await revokeSallamDevice(device.id)
      if (result.currentSessionRevoked) {
        await logout()
        return
      }
      await loadDevices()
    } catch (error) {
      setDevicesError(error instanceof Error ? error.message : t('devices.revokeFailed'))
    } finally {
      setRevokingDeviceId(null)
    }
  }

  useEffect(() => {
    if (detailView === 'devices') void loadDevices()
  }, [detailView])
  
  useEffect(() => {
    if (detailView !== 'privacy') return
    let cancelled = false
    setPrivacyLoading(true); setPrivacyError('')
    Promise.all([getSallamPrivacy(), listSallamBlocked()]).then(([settings, blocked]) => {
      if (!cancelled) { setPrivacy(settings); setBlockedUsers(blocked) }
    }).catch((error) => {
      if (!cancelled) setPrivacyError(error instanceof Error ? error.message : t('privacy.loadFailed'))
    }).finally(() => { if (!cancelled) setPrivacyLoading(false) })
    return () => { cancelled = true }
  }, [detailView])

  const handleBack = () => {
    if (detailView !== 'none') {
      setDetailView('none')
      return
    }
    goBack()
  }

  const onPickAvatar = () => {
    fileInputRef.current?.click()
  }

  const onAvatarSelected = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    if (!["image/jpeg", "image/png", "image/webp", "image/gif"].includes(file.type)) {
      setProfileError(t('profile.saveFailed'))
      e.target.value = ''
      return
    }
    setSelectedAvatarFile(file)
    const reader = new FileReader()
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : null
      setAvatarDataUrl(result)
    }
    reader.readAsDataURL(file)
  }

  const saveProfile = async () => {
    const safeName = profileName.trim()
    if (!safeName) {
      setProfileError(t('profile.nameEmpty'))
      return
    }
    if (!profileLoaded) {
      setProfileError(t('profile.saveFailed'))
      return
    }
    setSavingProfile(true)
    setProfileError('')
    setProfileSuccess('')
    try {
      if (selectedAvatarFile) {
        await uploadMySallamAvatar(selectedAvatarFile)
        const savedAvatar = URL.createObjectURL(await downloadMySallamAvatar())
        const previousAvatar = useAuthStore.getState().avatar
        useAuthStore.setState({ avatar: savedAvatar })
        if (previousAvatar?.startsWith('blob:')) URL.revokeObjectURL(previousAvatar)
        setAvatarDataUrl(savedAvatar)
        setSelectedAvatarFile(null)
      }
      const updated = await updateMySallamProfile({
        displayName: safeName,
        bio: profileBio.trim() || null,
      })
      useAuthStore.setState({ displayName: updated.displayName })
      setProfileBio(updated.bio ?? '')
      setProfileSuccess(t('profile.saved'))
    } catch (error) {
      setProfileError(error instanceof Error ? error.message : t('profile.saveFailed'))
    } finally {
      setSavingProfile(false)
    }
  }

  const submitPasswordChange = async () => {
    if (!oldPassword || !newPassword) {
      setPasswordError(t('security.fill'))
      return
    }
    if (newPassword.length < 8) {
      setPasswordError(t('security.short'))
      return
    }
    if (newPassword !== confirmPassword) {
      setPasswordError(t('security.mismatch'))
      return
    }
    setPasswordBusy(true)
    setPasswordError('')
    setPasswordSuccess('')
    try {
      await changeSallamPassword(oldPassword, newPassword)
      setOldPassword('')
      setNewPassword('')
      setConfirmPassword('')
      setPasswordSuccess(t('security.changedOthers'))
    } catch (error) {
      const code = (error as { code?: string }).code
      setPasswordError(code === 'WRONG_PASSWORD' ? t('err.WRONG_PASSWORD') : (error instanceof Error ? error.message : t('security.failed')))
    } finally {
      setPasswordBusy(false)
    }
  }

  const renderDetail = () => {
    if (view === 'profile') {
      const name = profileName.trim() || t('common.user')
      const initials = name
        .split(' ')
        .map((w) => w[0])
        .join('')
        .toUpperCase()
        .slice(0, 2)

      return (
        <div className="px-4 py-5 space-y-5 sgo-profile-panel">
          <div className="flex flex-col items-center">
            <div className="relative">
              {avatarDataUrl ? (
                <img src={avatarDataUrl} alt={name} className="w-24 h-24 rounded-full object-cover shadow-lg" />
              ) : (
                <div className="w-24 h-24 rounded-full bg-gradient-to-br from-brand to-purple-500 flex items-center justify-center text-white text-2xl font-bold shadow-lg">
                  {initials}
                </div>
              )}
              <button
                onClick={onPickAvatar}
                className="absolute bottom-0 right-0 w-8 h-8 rounded-full bg-white dark:bg-surface-dark border-2 border-brand flex items-center justify-center shadow-md"
              >
                <Camera size={14} className="text-brand" />
              </button>
            </div>
            <input ref={fileInputRef} type="file" accept="image/*" onChange={onAvatarSelected} className="hidden" />
            {sallamGoNumber && (
              <div className="mt-3 rounded-xl bg-brand/10 border border-brand/20 px-4 py-2.5 text-center">
                <p className="text-[11px] uppercase tracking-wider font-semibold text-brand">{t('profile.number')}</p>
                <p className="text-base font-semibold text-gray-900 dark:text-gray-100 font-mono tracking-wide">{sallamGoNumber}</p>
              </div>
            )}
            {userId && <p className="text-xs text-gray-500 dark:text-gray-400 mt-2 font-mono">ID: {userId}</p>}
          </div>

          <div className="space-y-3">
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">
              {t('profile.name')}
              <input
                value={profileName}
                onChange={(e) => setProfileName(e.target.value)}
                className="mt-1 w-full h-11 px-3 rounded-xl bg-white dark:bg-[#242f3d] border border-black/10 dark:border-white/10 outline-none"
                placeholder={t('profile.name.placeholder')}
              />
            </label>

            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">
              {t('profile.bio')}
              <textarea
                value={profileBio}
                onChange={(e) => setProfileBio(e.target.value)}
                className="mt-1 w-full min-h-[96px] px-3 py-2 rounded-xl bg-white dark:bg-[#242f3d] border border-black/10 dark:border-white/10 outline-none"
                placeholder={t('profile.bio.placeholder')}
              />
            </label>

            {profileError && <p className="text-sm text-red-500">{profileError}</p>}
            {profileSuccess && <p className="text-sm text-green-500">{profileSuccess}</p>}

            <button
              onClick={() => void saveProfile()}
              disabled={savingProfile || !profileLoaded}
              className="w-full h-11 rounded-xl bg-brand text-white font-semibold disabled:opacity-60"
            >
              {savingProfile ? t('profile.saving') : t('profile.save')}
            </button>
          </div>
        </div>
      )
    }

    if (detailView === 'privacy') {
      const loadPrivacy = async () => {
        setPrivacyLoading(true); setPrivacyError('')
        try {
          const [settings, blocked] = await Promise.all([getSallamPrivacy(), listSallamBlocked()])
          setPrivacy(settings); setBlockedUsers(blocked)
        } catch (error) {
          setPrivacyError(error instanceof Error ? error.message : t('privacy.loadFailed'))
        } finally { setPrivacyLoading(false) }
      }
      const savePrivacy = async (patch: Partial<{ showOnlineTo: SallamAudience; messagesFrom: SallamAudience }>) => {
        if (!privacy) return
        const previous = privacy
        setPrivacy({ ...privacy, ...patch })
        try { setPrivacy(await updateSallamPrivacy(patch)) }
        catch (error) { setPrivacy(previous); setPrivacyError(error instanceof Error ? error.message : t('privacy.saveFailed')) }
      }
      const unblock = async (id: string) => {
        try { await unblockSallamUser(id); setBlockedUsers((items) => items.filter((item) => item.id !== id)) }
        catch (error) { setPrivacyError(error instanceof Error ? error.message : t('privacy.saveFailed')) }
      }
      return (
        <div className="pt-4 px-4 space-y-4">
          {privacyLoading && !privacy && <p className="text-sm text-gray-500">{t('devices.loading')}</p>}
          {privacyError && <p role="alert" className="text-sm text-red-500">{privacyError}</p>}
          {privacy && <>
            <section className="glass dark:glass-dark rounded-2xl p-4 space-y-3">
              <h3 className="font-semibold">{t('privacy.online.title')}</h3>
              {(['EVERYONE','CONTACTS','NOBODY'] as const).map((value) => <label key={value} className="flex items-center gap-3 py-1 text-sm">
                <input type="radio" name="showOnlineTo" checked={privacy.showOnlineTo === value} onChange={() => void savePrivacy({ showOnlineTo: value })} />
                {t(value === 'EVERYONE' ? 'privacy.everyone' : value === 'CONTACTS' ? 'privacy.contacts' : 'privacy.nobody')}
              </label>)}
              <p className="text-xs text-gray-500">{t('privacy.online.note')}</p>
            </section>
            <section className="glass dark:glass-dark rounded-2xl p-4 space-y-3">
              <h3 className="font-semibold">{t('privacy.write.title')}</h3>
              {(['EVERYONE','CONTACTS'] as const).map((value) => <label key={value} className="flex items-center gap-3 py-1 text-sm">
                <input type="radio" name="messagesFrom" checked={privacy.messagesFrom === value} onChange={() => void savePrivacy({ messagesFrom: value })} />
                {t(value === 'EVERYONE' ? 'privacy.everyone' : 'privacy.contacts')}
              </label>)}
              <p className="text-xs text-gray-500">{t('privacy.write.note')}</p>
            </section>
          </>}
          <section className="glass dark:glass-dark rounded-2xl p-4 space-y-3">
            <h3 className="font-semibold">{t('privacy.blocked.title')}</h3>
            {blockedUsers.length === 0 ? <p className="text-sm text-gray-500">{t('privacy.blocked.empty')}</p> : blockedUsers.map((person) => <div key={person.id} className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-full bg-brand/15 flex items-center justify-center"><User size={18}/></div>
              <div className="min-w-0 flex-1"><p className="text-sm font-medium truncate">{person.displayName}</p><p className="text-xs text-gray-500">@{person.username}</p></div>
              <button onClick={() => void unblock(person.id)} className="text-sm text-brand">{t('privacy.unblock')}</button>
            </div>)}
          </section>
          <button onClick={() => void loadPrivacy()} className="text-sm text-brand">{t('devices.refresh')}</button>
        </div>
      )
    }

    if (detailView === 'security') {
      return (
        <div className="pt-4 px-4 space-y-4">
          <SettingsSection title={t('security.account')}>
            <div className="px-4 py-3 flex items-start gap-3 text-sm text-emerald-600">
              <Shield size={18} className="shrink-0" />
              <span>{t('security.newDeviceEmail')}</span>
            </div>
          </SettingsSection>

          <div className="glass dark:glass-dark rounded-2xl p-4 space-y-3">
            <h3 className="text-sm font-semibold text-gray-900 dark:text-gray-100">{t('lock.title')}</h3>
            <p className="text-xs text-gray-500">{t(appLock.isEnabled() ? 'lock.desc.on' : 'lock.desc.off')}</p>
            {!appLock.isEnabled() ? <>
              <input inputMode="numeric" maxLength={4} type="password" value={lockPin} onChange={(e) => setLockPin(e.target.value.replace(/\D/g, '').slice(0,4))} placeholder={t('lock.enterNew')} className="w-full h-11 px-3 rounded-xl bg-white dark:bg-[#242f3d] border border-black/10 dark:border-white/10 outline-none" />
              <input inputMode="numeric" maxLength={4} type="password" value={lockPinRepeat} onChange={(e) => setLockPinRepeat(e.target.value.replace(/\D/g, '').slice(0,4))} placeholder={t('lock.repeat')} className="w-full h-11 px-3 rounded-xl bg-white dark:bg-[#242f3d] border border-black/10 dark:border-white/10 outline-none" />
              <button onClick={() => { if (lockPin.length !== 4 || lockPin !== lockPinRepeat) { setLockMessage(t('lock.mismatch')); return }; void appLock.setPin(lockPin, lockAuto).then(() => { setLockPin(''); setLockPinRepeat(''); setLockMessage(t('lock.desc.on')); window.location.reload() }) }} className="w-full h-10 rounded-xl bg-brand text-white font-semibold">{t('lock.set')}</button>
            </> : <>
              <label className="block text-sm">{t('lock.auto')}
                <select value={lockAuto} onChange={(e) => { const value = e.target.value as AutoLockMode; setLockAuto(value); appLock.setAutoLock(value) }} className="mt-1 w-full h-11 px-3 rounded-xl bg-white dark:bg-[#242f3d] border border-black/10 dark:border-white/10">
                  <option value="immediate">{t('lock.auto.now')}</option><option value="1m">{t('lock.auto.1')}</option><option value="5m">{t('lock.auto.5')}</option><option value="off">{t('lock.desc.off')}</option>
                </select>
              </label>
              <button onClick={() => { appLock.disable(); setLockMessage(t('lock.desc.off')); window.location.reload() }} className="w-full h-10 rounded-xl border border-red-500/40 text-red-500">{t('lock.remove')}</button>
            </>}
            {lockMessage && <p className="text-xs text-gray-500">{lockMessage}</p>}
            <p className="text-xs text-gray-500">{t('lock.note')}</p>
          </div>
          <div className="glass dark:glass-dark rounded-2xl p-4 space-y-3">
            <h3 className="text-sm font-semibold text-gray-900 dark:text-gray-100">{t('security.changePassword')}</h3>
            <input
              type="password"
              value={oldPassword}
              onChange={(e) => setOldPassword(e.target.value)}
              placeholder={t('security.current')}
              className="w-full h-11 px-3 rounded-xl bg-white dark:bg-[#242f3d] border border-black/10 dark:border-white/10 outline-none"
            />
            <input
              type="password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              placeholder={t('security.new')}
              className="w-full h-11 px-3 rounded-xl bg-white dark:bg-[#242f3d] border border-black/10 dark:border-white/10 outline-none"
            />
            <input
              type="password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder={t('security.repeat')}
              className="w-full h-11 px-3 rounded-xl bg-white dark:bg-[#242f3d] border border-black/10 dark:border-white/10 outline-none"
            />
            {passwordError && <p className="text-sm text-red-500">{passwordError}</p>}
            {passwordSuccess && <p className="text-sm text-green-500">{passwordSuccess}</p>}
            <button
              onClick={() => void submitPasswordChange()}
              disabled={passwordBusy}
              className="w-full h-11 rounded-xl bg-brand text-white font-semibold disabled:opacity-60"
            >
              {passwordBusy ? t('security.updating') : t('security.update')}
            </button>
          </div>
        </div>
      )
    }

    if (detailView === 'devices') {
      return (
        <div className="sgo-device-settings pt-4 px-4 space-y-4">
          <DeviceLinkPanel mode="approve" />
          <div className="flex items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-gray-900 dark:text-gray-100">{t('settings.devices')}</h2>
              <p className="text-sm text-gray-500 dark:text-gray-400">{t('devices.sub')}</p>
            </div>
            <button onClick={() => void loadDevices()} disabled={devicesLoading} aria-label={t('devices.refresh')} className="w-10 h-10 rounded-xl glass dark:glass-dark flex items-center justify-center disabled:opacity-50">
              <RefreshCw size={18} className={devicesLoading ? 'animate-spin' : ''} />
            </button>
          </div>
          <button
            onClick={() => {
              if (!window.confirm(t('devices.endOthersConfirm'))) return
              setEndingOtherSessions(true); setDevicesError(''); setDevicesSuccess('')
              void revokeOtherSallamSessions().then(async (result) => {
                setDevicesError('')
                setDevicesSuccess(t('devices.endOthersDone', { n: result.revokedSessions }))
                await loadDevices()
              }).catch((error) => setDevicesError(error instanceof Error ? error.message : t('devices.revokeFailed')))
                .finally(() => setEndingOtherSessions(false))
            }}
            disabled={endingOtherSessions || devicesLoading}
            className="w-full rounded-xl border border-red-500/40 bg-red-500/10 text-red-500 font-semibold py-3 disabled:opacity-50"
          >{endingOtherSessions ? t('security.updating') : t('devices.endOthers')}</button>
          {devicesError && <p role="alert" className="text-sm text-red-500">{devicesError}</p>}
          {devicesSuccess && <p role="status" className="text-sm text-green-600 dark:text-green-400">{devicesSuccess}</p>}
          {devicesLoading && devices.length === 0 && <p className="text-sm text-gray-500">{t('devices.loading')}</p>}
          {!devicesLoading && devices.length === 0 && !devicesError && <div className="rounded-2xl border border-dashed border-black/10 dark:border-white/10 p-5 text-center text-sm text-gray-500">{t('devices.empty')}</div>}
          {devices.map((device) => (
            <div key={device.id} className="glass dark:glass-dark rounded-2xl p-4 flex items-center gap-3">
              <div className="w-11 h-11 rounded-xl bg-brand/10 text-brand flex items-center justify-center shrink-0"><MonitorSmartphone size={21} /></div>
              <div className="min-w-0 flex-1">
                <p className="font-semibold text-sm text-gray-900 dark:text-gray-100 truncate">{device.name}</p>
                <p className="text-xs text-gray-500 mt-1">{device.platform} · {t('devices.sessions', { n: device.sessions.length })}</p>
                <p className="text-xs text-gray-500 mt-1">{t('devices.lastActive', { time: device.lastActiveAt ? new Date(device.lastActiveAt).toLocaleString(localeOf(language)) : t('common.unknown') })}</p>
                {device.sessions.some((session) => session.current) && <span className="inline-block mt-2 text-xs font-medium text-emerald-600">{t('devices.this')}</span>}
              </div>
              <button onClick={() => void handleRevokeDevice(device)} disabled={revokingDeviceId === device.id} className="w-10 h-10 rounded-xl text-red-500 hover:bg-red-500/10 flex items-center justify-center disabled:opacity-50" aria-label={t('devices.revoke', { name: device.name })}>
                {revokingDeviceId === device.id ? <RefreshCw size={17} className="animate-spin" /> : <Trash2 size={17} />}
              </button>
            </div>
          ))}
          <p className="text-xs text-gray-500">{t('devices.note')}</p>
        </div>
      )
    }

    if (detailView === 'accent') {
      return (
        <div className="pt-4">
          <SettingsSection title={t('settings.accent')}>
            {[
              { key: 'indigo', label: t('settings.accent.indigo'), color: 'bg-indigo-500' },
              { key: 'emerald', label: t('settings.accent.emerald'), color: 'bg-emerald-500' },
              { key: 'rose', label: t('settings.accent.rose'), color: 'bg-rose-500' },
            ].map((item) => (
              <div key={item.key}>
                <SettingsItem
                  icon={<span className={`w-4 h-4 rounded-full ${item.color}`} />}
                  label={item.label}
                  right={accentColor === item.key ? <Check size={18} className="text-brand" /> : undefined}
                  onClick={() => setAccentColor(item.key as AccentColor)}
                />
                <SettingsDivider />
              </div>
            ))}
          </SettingsSection>
        </div>
      )
    }

    if (detailView === 'language') {
      return (
        <div className="pt-4">
          <SettingsSection title={t('common.language')}>
            {LANGUAGES.map((item, index) => (
              <div key={item.code}>
                {index > 0 && <SettingsDivider />}
                <SettingsItem
                  icon={<Globe size={18} />}
                  label={item.label}
                  right={language === item.code ? <Check size={18} className="text-brand" /> : undefined}
                  onClick={() => setLanguage(item.code)}
                />
              </div>
            ))}
          </SettingsSection>
        </div>
      )
    }

    if (detailView === 'storage') {
      return (
        <div className="pt-4">
          <SettingsSection title={t('settings.storage')}>
            <SettingsItem
              icon={<HardDrive size={18} />}
              label={t('settings.storage.usage')}
              description={memoryUsageText}
            />
            <SettingsDivider />
            <SettingsItem
              icon={<Shield size={18} />}
              label={t('settings.media')}
              description={mediaAutoloadLabel}
              onClick={cycleMediaAutoload}
            />
          </SettingsSection>
        </div>
      )
    }

    if (detailView === 'appearance') {
      return (
        <div className="pt-4">
          <SettingsSection title={t('settings.appearance')}>
            <SettingsItem
              icon={darkMode ? <Sun size={18} /> : <Moon size={18} />}
              label={t('settings.darkMode')}
              right={
                <button
                  role="switch"
                  aria-checked={darkMode}
                  onClick={(e) => {
                    e.stopPropagation()
                    toggleDarkMode()
                  }}
                  className={`relative w-12 h-7 rounded-full transition-colors duration-200 ${
                    darkMode ? 'bg-brand' : 'bg-gray-300 dark:bg-gray-600'
                  }`}
                >
                  <span
                    className={`absolute top-0.5 left-0.5 w-6 h-6 rounded-full bg-white shadow-sm transition-transform duration-200 ${
                      darkMode && 'translate-x-5'
                    }`}
                  />
                </button>
              }
              onClick={toggleDarkMode}
            />
            <SettingsDivider />
            <SettingsItem
              icon={<Palette size={18} />}
              label={t('settings.accent')}
              description={accentLabel}
              onClick={() => setDetailView('accent')}
            />
            <SettingsDivider />
            <SettingsItem
              icon={<Smile size={18} />}
              label={t('settings.emoji')}
              description={emojiStyle === 'classic' ? t('settings.emoji.classic') : t('settings.emoji.minimal')}
              right={
                <div className="flex items-center p-0.5 rounded-lg bg-gray-100 dark:bg-surface-variant-dark gap-0.5">
                  <button
                    onClick={(e) => {
                      e.stopPropagation()
                      setEmojiStyle('classic')
                    }}
                    className={`px-2.5 py-1.5 rounded-md text-xs font-medium transition-all ${
                      emojiStyle === 'classic'
                        ? 'bg-white dark:bg-surface-dark text-gray-800 dark:text-gray-100 shadow-sm'
                        : 'text-gray-500 dark:text-gray-400'
                    }`}
                  >
                    {t('settings.emoji.classic')}
                  </button>
                  <button
                    onClick={(e) => {
                      e.stopPropagation()
                      setEmojiStyle('minimal')
                    }}
                    className={`px-2.5 py-1.5 rounded-md text-xs font-medium transition-all ${
                      emojiStyle === 'minimal'
                        ? 'bg-white dark:bg-surface-dark text-gray-800 dark:text-gray-100 shadow-sm'
                        : 'text-gray-500 dark:text-gray-400'
                    }`}
                  >
                    {t('settings.emoji.minimal')}
                  </button>
                </div>
              }
              onClick={() => setEmojiStyle(emojiStyle === 'classic' ? 'minimal' : 'classic')}
            />
            <SettingsDivider />
            <SettingsItem
              icon={<Globe size={18} />}
              label={t('common.language')}
              description={languageLabel}
              onClick={() => setDetailView('language')}
            />
          </SettingsSection>
        </div>
      )
    }

    if (detailView === 'about') {
      return (
        <div className="pt-4">
          <SettingsSection title={t('settings.about')}>
            <SettingsItem
              icon={<Info size={18} />}
              label={t('settings.version')}
              description="SALLAM GO 1.0.0 (web)"
            />
          </SettingsSection>
        </div>
      )
    }

    if (detailView === 'bots') {
      return <BotsScreen embedded />
    }

    return null
  }

  const renderMainList = () => (
    <>
      <div className="pt-2">
        <SettingsSection title={t('settings.account')}>
          <SettingsItem
            icon={<User size={18} />}
            label={t('settings.myProfile')}
            description={t('settings.myProfile.desc')}
            onClick={openProfile}
          />
          <SettingsDivider />
          <SettingsItem
            icon={<Key size={18} />}
            label={t('settings.privacy')}
            description={t('settings.privacy.desc')}
            onClick={() => setDetailView('privacy')}
          />
          <SettingsDivider />
          <SettingsItem
            icon={<Lock size={18} />}
            label={t('settings.security')}
            description={t('settings.security.desc')}
            onClick={() => setDetailView('security')}
          />
          <SettingsDivider />
          <SettingsItem
            icon={<MonitorSmartphone size={18} />}
            label={t('settings.devices')}
            description={t('settings.devices.desc')}
            onClick={() => setDetailView('devices')}
          />
          <SettingsDivider />
          <SettingsItem
            icon={<Bot size={18} />}
            label={t('settings.bots')}
            description={t('settings.bots.desc')}
            onClick={() => setDetailView('bots')}
          />
        </SettingsSection>

        <SettingsSection title={t('settings.notifications')}>
          <SettingsToggle
            icon={<Bell size={18} />}
            label={t('settings.notifications')}
            description={t('settings.notifications.desc')}
            checked={notificationsEnabled}
            onChange={setNotificationsEnabled}
          />
          <SettingsDivider />
          <SettingsToggle
            icon={<MessageSquare size={18} />}
            label={t('settings.chatNotifications')}
            description={t('settings.chatNotifications.desc')}
            checked={chatNotificationsEnabled}
            onChange={setChatNotificationsEnabled}
          />
          <SettingsDivider />
          <SettingsToggle
            icon={<Smartphone size={18} />}
            label={t('settings.vibration')}
            checked={vibrationEnabled}
            onChange={setVibrationEnabled}
          />
        </SettingsSection>

        <SettingsSection title={t('settings.appearance')}>
          <SettingsItem
            icon={darkMode ? <Sun size={18} /> : <Moon size={18} />}
            label={t('settings.darkMode')}
            right={
              <button
                role="switch"
                aria-checked={darkMode}
                onClick={(e) => {
                  e.stopPropagation()
                  toggleDarkMode()
                }}
                className={`relative w-12 h-7 rounded-full transition-colors duration-200 ${
                  darkMode ? 'bg-brand' : 'bg-gray-300 dark:bg-gray-600'
                }`}
              >
                <span
                  className={`absolute top-0.5 left-0.5 w-6 h-6 rounded-full bg-white shadow-sm transition-transform duration-200 ${
                    darkMode && 'translate-x-5'
                  }`}
                />
              </button>
            }
            onClick={toggleDarkMode}
          />
          <SettingsDivider />
          <SettingsItem
            icon={<Palette size={18} />}
            label={t('settings.accent')}
            description={accentLabel}
            onClick={() => setDetailView('accent')}
          />
          <SettingsDivider />
          <SettingsItem
            icon={<Smile size={18} />}
            label={t('settings.emoji')}
            description={emojiStyle === 'classic' ? t('settings.emoji.classic') : t('settings.emoji.minimal')}
            right={
              <div className="flex items-center p-0.5 rounded-lg bg-gray-100 dark:bg-surface-variant-dark gap-0.5">
                <button
                  onClick={(e) => {
                    e.stopPropagation()
                    setEmojiStyle('classic')
                  }}
                  className={`px-2.5 py-1.5 rounded-md text-xs font-medium transition-all ${
                    emojiStyle === 'classic'
                      ? 'bg-white dark:bg-surface-dark text-gray-800 dark:text-gray-100 shadow-sm'
                      : 'text-gray-500 dark:text-gray-400'
                  }`}
                >
                  {t('settings.emoji.classic')}
                </button>
                <button
                  onClick={(e) => {
                    e.stopPropagation()
                    setEmojiStyle('minimal')
                  }}
                  className={`px-2.5 py-1.5 rounded-md text-xs font-medium transition-all ${
                    emojiStyle === 'minimal'
                      ? 'bg-white dark:bg-surface-dark text-gray-800 dark:text-gray-100 shadow-sm'
                      : 'text-gray-500 dark:text-gray-400'
                  }`}
                >
                  {t('settings.emoji.minimal')}
                </button>
              </div>
            }
            onClick={() => setEmojiStyle(emojiStyle === 'classic' ? 'minimal' : 'classic')}
          />
          <SettingsDivider />
          <SettingsItem
            icon={<Globe size={18} />}
            label={t('common.language')}
            description={languageLabel}
            onClick={() => setDetailView('language')}
          />
        </SettingsSection>

        <SettingsSection title={t('settings.storage')}>
          <SettingsItem
            icon={<HardDrive size={18} />}
            label={t('settings.storage.usage')}
            description={memoryUsageText}
            onClick={() => setDetailView('storage')}
          />
          <SettingsDivider />
          <SettingsItem
            icon={<Shield size={18} />}
            label={t('settings.media')}
            description={mediaAutoloadLabel}
            onClick={() => setDetailView('storage')}
          />
        </SettingsSection>

        <SettingsSection title={t('settings.about')}>
          <SettingsItem
            icon={<Info size={18} />}
            label={t('settings.version')}
            description="SALLAM GO 1.0.0 (web)"
          />
        </SettingsSection>

        <div className="mx-4 mb-6">
          <button
            onClick={() => void logout()}
            className="w-full flex items-center justify-center gap-2 px-4 py-3.5 rounded-2xl bg-red-50 dark:bg-red-900/20 text-red-500 font-semibold text-[15px] hover:bg-red-100 dark:hover:bg-red-900/30 active:scale-[0.98] transition-all"
          >
            <LogOut size={18} />
            {t('settings.logout')}
          </button>
        </div>
      </div>
    </>
  )

  const isDetailMode = view === 'profile' || detailView !== 'none'
  const headerTitle = view === 'profile'
    ? t('settings.profile')
    : detailView === 'privacy'
      ? t('settings.privacy')
        : detailView === 'security'
          ? t('settings.security')
          : detailView === 'appearance'
            ? t('settings.appearance')
          : detailView === 'accent'
            ? t('settings.accent')
          : detailView === 'language'
            ? t('common.language')
            : detailView === 'storage'
              ? t('settings.storage')
              : detailView === 'about'
                ? t('settings.about')
                : detailView === 'bots'
                  ? t('settings.bots')
                  : detailView === 'devices'
                    ? t('settings.devices.short')
              : t('settings.title')

  return (
    <div className="flex flex-col h-full sgo-screen sgo-settings-screen">
      <header className="flex items-center gap-3 px-3 pt-12 pb-3 safe-top glass-strong dark:glass-strong-dark z-10">
        <button
          onClick={handleBack}
          className="w-10 h-10 rounded-full flex items-center justify-center hover:bg-black/5 dark:hover:bg-white/5 transition-all tap-target"
        >
          <ArrowLeft size={22} className="text-gray-700 dark:text-gray-300" />
        </button>
        <h1 className="text-[20px] font-bold text-gray-900 dark:text-gray-100">
          {headerTitle}
        </h1>
      </header>

      <div className="flex-1 overflow-y-auto overscroll-contain">
        <div className="hidden lg:grid lg:grid-cols-[320px_1fr] gap-4 px-4 pt-4 pb-3">
          <aside className="glass dark:glass-dark rounded-2xl border border-black/5 dark:border-white/10 p-3 h-fit">
            <div className="space-y-1">
              <button
                onClick={openProfile}
                className={`w-full flex items-center justify-start text-left px-3 py-2.5 rounded-xl text-sm font-medium transition-colors ${
                  view === 'profile'
                    ? 'bg-brand/15 text-brand'
                    : 'hover:bg-black/5 dark:hover:bg-white/5 text-gray-700 dark:text-gray-300'
                }`}
              >
                {t('settings.profile')}
              </button>
              <button
                onClick={() => {
                  openSettings()
                  setDetailView('privacy')
                }}
                className={`w-full flex items-center justify-start text-left px-3 py-2.5 rounded-xl text-sm font-medium transition-colors ${
                  detailView === 'privacy'
                    ? 'bg-brand/15 text-brand'
                    : 'hover:bg-black/5 dark:hover:bg-white/5 text-gray-700 dark:text-gray-300'
                }`}
              >
                {t('settings.privacy')}
              </button>
              <button
                onClick={() => {
                  openSettings()
                  setDetailView('security')
                }}
                className={`w-full flex items-center justify-start text-left px-3 py-2.5 rounded-xl text-sm font-medium transition-colors ${
                  detailView === 'security'
                    ? 'bg-brand/15 text-brand'
                    : 'hover:bg-black/5 dark:hover:bg-white/5 text-gray-700 dark:text-gray-300'
                }`}
              >
                {t('settings.security')}
              </button>
              <button
                onClick={() => {
                  openSettings()
                  setDetailView('appearance')
                }}
                className={`w-full flex items-center justify-start text-left px-3 py-2.5 rounded-xl text-sm font-medium transition-colors ${
                  detailView === 'appearance'
                    ? 'bg-brand/15 text-brand'
                    : 'hover:bg-black/5 dark:hover:bg-white/5 text-gray-700 dark:text-gray-300'
                }`}
              >
                {t('settings.appearance')}
              </button>
              <button
                onClick={() => {
                  openSettings()
                  setDetailView('accent')
                }}
                className={`w-full flex items-center justify-start text-left px-3 py-2.5 rounded-xl text-sm font-medium transition-colors ${
                  detailView === 'accent'
                    ? 'bg-brand/15 text-brand'
                    : 'hover:bg-black/5 dark:hover:bg-white/5 text-gray-700 dark:text-gray-300'
                }`}
              >
                {t('settings.accent')}
              </button>
              <button
                onClick={() => {
                  openSettings()
                  setDetailView('language')
                }}
                className={`w-full flex items-center justify-start text-left px-3 py-2.5 rounded-xl text-sm font-medium transition-colors ${
                  detailView === 'language'
                    ? 'bg-brand/15 text-brand'
                    : 'hover:bg-black/5 dark:hover:bg-white/5 text-gray-700 dark:text-gray-300'
                }`}
              >
                {t('common.language')}
              </button>
              <button
                onClick={() => {
                  openSettings()
                  setDetailView('storage')
                }}
                className={`w-full flex items-center justify-start text-left px-3 py-2.5 rounded-xl text-sm font-medium transition-colors ${
                  detailView === 'storage'
                    ? 'bg-brand/15 text-brand'
                    : 'hover:bg-black/5 dark:hover:bg-white/5 text-gray-700 dark:text-gray-300'
                }`}
              >
                {t('settings.storage')}
              </button>
              <button
                onClick={() => {
                  openSettings()
                  setDetailView('about')
                }}
                className={`w-full flex items-center justify-start text-left px-3 py-2.5 rounded-xl text-sm font-medium transition-colors ${
                  detailView === 'about'
                    ? 'bg-brand/15 text-brand'
                    : 'hover:bg-black/5 dark:hover:bg-white/5 text-gray-700 dark:text-gray-300'
                }`}
              >
                {t('settings.about')}
              </button>
              <button
                onClick={() => {
                  openSettings()
                  setDetailView('bots')
                }}
                className={`w-full flex items-center justify-start text-left px-3 py-2.5 rounded-xl text-sm font-medium transition-colors ${
                  detailView === 'bots'
                    ? 'bg-brand/15 text-brand'
                    : 'hover:bg-black/5 dark:hover:bg-white/5 text-gray-700 dark:text-gray-300'
                }`}
              >
                {t('settings.bots')}
              </button>
              <button
                onClick={() => void logout()}
                className="w-full flex items-center justify-start text-left px-3 py-2.5 rounded-xl text-sm font-medium text-red-500 hover:bg-red-50 dark:hover:bg-red-900/20 transition-colors"
              >
                {t('settings.logout')}
              </button>
            </div>
          </aside>

          <section className="glass dark:glass-dark rounded-2xl border border-black/5 dark:border-white/10 overflow-y-auto">
            {isDetailMode ? renderDetail() : renderMainList()}
          </section>
        </div>

        <div className="lg:hidden w-full">
          {isDetailMode ? renderDetail() : renderMainList()}
        </div>

        <div className="safe-bottom" />
      </div>
    </div>
  )
}
