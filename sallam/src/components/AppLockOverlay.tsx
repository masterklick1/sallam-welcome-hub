import { useEffect, useRef, useState } from 'react'
import { appLock } from '@/lib/app-lock'
import { useT } from '@/lib/i18n'
import { useAuthStore } from '@/store/auth'

export default function AppLockOverlay() {
  const t = useT()
  const [locked, setLocked] = useState(() => appLock.isEnabled())
  const [pin, setPin] = useState('')
  const [wrong, setWrong] = useState(false)
  const hiddenAt = useRef<number | null>(null)

  useEffect(() => {
    if (!appLock.isEnabled()) return
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        hiddenAt.current = Date.now()
        return
      }
      if (document.visibilityState !== 'visible' || hiddenAt.current === null) return
      const mode = appLock.getAutoLock()
      const elapsed = Date.now() - hiddenAt.current
      const shouldLock = mode === 'immediate' || (mode === '1m' && elapsed >= 60000) || (mode === '5m' && elapsed >= 300000)
      hiddenAt.current = null
      if (shouldLock) { setLocked(true); setPin('') }
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => document.removeEventListener('visibilitychange', onVisibility)
  }, [])

  if (!locked || !appLock.isEnabled()) return null
  const enter = async (digit: string) => {
    const next = pin + digit
    if (next.length > 4) return
    setPin(next)
    if (next.length === 4) {
      const valid = await appLock.verify(next)
      if (valid) { setLocked(false); setWrong(false); setPin('') }
      else { setWrong(true); setPin('') }
    }
  }
  return <div className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/80 backdrop-blur-2xl px-6">
    <div className="w-full max-w-xs rounded-3xl border border-white/15 bg-white/10 p-6 text-center shadow-2xl">
      <h2 className="text-xl font-semibold text-white">{t('lock.enter')}</h2>
      <div className="my-6 flex justify-center gap-4">{[0,1,2,3].map((i) => <span key={i} className={`h-3 w-3 rounded-full border border-white ${pin.length > i ? 'bg-white' : 'bg-transparent'}`} />)}</div>
      {wrong && <p className="mb-3 text-sm text-red-300">{t('lock.wrong')}</p>}
      <div className="mx-auto grid max-w-[220px] grid-cols-3 gap-3">{['1','2','3','4','5','6','7','8','9','0'].map((digit) => <button key={digit} onClick={() => void enter(digit)} className="h-12 rounded-xl bg-white/10 text-lg font-semibold text-white hover:bg-white/20">{digit}</button>)}</div>
      <button onClick={() => { setPin(''); setWrong(false) }} className="mt-4 text-sm text-white/70">{t('lock.delete')}</button>
      <button onClick={() => { if (window.confirm(t('lock.forgotConfirm'))) { appLock.disable(); void useAuthStore.getState().logout() } }} className="mt-3 block w-full text-xs text-white/50">{t('lock.forgot')}</button>
    </div>
  </div>
}
