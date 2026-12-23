import { useState, type FormEvent } from 'react'
import { useT } from '@/lib/i18n'
import { useAuthStore } from '@/store/auth'
import { isValidEmail, normalizeEmail } from '@/lib/phone-utils'
import { Eye, EyeOff } from 'lucide-react'

interface RegisterFormProps { onSuccess?: () => void }

export default function RegisterForm({ onSuccess }: RegisterFormProps) {
  const { sendRegistrationEmail, isLoading, error } = useAuthStore()
  const [displayName, setDisplayName] = useState('')
  const [username, setUsername] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [passwordConfirm, setPasswordConfirm] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [showPasswordConfirm, setShowPasswordConfirm] = useState(false)
  const [formError, setFormError] = useState('')
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const t = useT()

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault()
    setFormError('')
    const cleanUsername = username.trim().toLowerCase().replace(/^@/, '')
    const nextErrors: Record<string, string> = {}
    if (!displayName.trim()) nextErrors.displayName = t('reg.error.name')
    if (!/^[a-z0-9_]{3,32}$/.test(cleanUsername)) nextErrors.username = t('reg.error.username')
    if (!isValidEmail(email)) nextErrors.email = t('reg.error.email')
    if (password.length < 8) nextErrors.password = t('reg.error.passwordShort')
    if (password !== passwordConfirm) nextErrors.passwordConfirm = t('reg.error.mismatch')
    setFieldErrors(nextErrors)
    if (Object.keys(nextErrors).length) return
    try {
      await sendRegistrationEmail(normalizeEmail(email), password, cleanUsername, displayName.trim())
      if (useAuthStore.getState().verificationStep === 'email-sent') onSuccess?.()
    } catch {
      // The auth store exposes the server/network error in the alert below.
    }
  }

  const inputClass = 'w-full h-[54px] px-4 rounded-2xl bg-white/[0.055] border border-white/[0.13] text-white placeholder-white/40 outline-none focus:border-cyan-300/70 focus:bg-white/[0.09] focus:ring-4 focus:ring-cyan-400/10 transition-all duration-200 text-[15px]'
  const labelClass = 'mb-2 block text-xs font-medium tracking-wide text-white/60'
  const errorClass = 'mt-2 text-sm text-rose-300'
  const fieldError = (name: string) => fieldErrors[name] ? <p id={`sallam-register-${name}-error`} role="alert" className={errorClass}>{fieldErrors[name]}</p> : null
  const clearFieldError = (name: string) => setFieldErrors((current) => {
    if (!current[name]) return current
    const next = { ...current }; delete next[name]; return next
  })

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div>
        <label htmlFor="sallam-register-display-name" className={labelClass}>{t('reg.name')} <span className="text-rose-300">*</span></label>
        <input id="sallam-register-display-name" type="text" placeholder={t('reg.name.placeholder')} value={displayName}
          onChange={(e) => { setDisplayName(e.target.value); setFormError(''); clearFieldError('displayName') }} autoComplete="name" maxLength={80}
          required disabled={isLoading} aria-invalid={!!fieldErrors.displayName} aria-describedby={fieldErrors.displayName ? 'sallam-register-displayName-error' : undefined} className={inputClass} />
        {fieldError('displayName')}
      </div>
      <div>
        <label htmlFor="sallam-register-username" className={labelClass}>{t('reg.username')} <span className="text-rose-300">*</span></label>
        <input id="sallam-register-username" type="text" placeholder={t('reg.username.placeholder')} value={username}
          onChange={(e) => { setUsername(e.target.value.replace(/\s/g, '').replace(/^@/, '').toLowerCase()); setFormError(''); clearFieldError('username') }}
          autoComplete="username" minLength={3} maxLength={32} required disabled={isLoading} aria-invalid={!!fieldErrors.username} aria-describedby={fieldErrors.username ? 'sallam-register-username-error' : 'sallam-register-username-hint'} className={inputClass} />
        <p id="sallam-register-username-hint" className="mt-1.5 text-xs text-white/40">{t('reg.username.hint')}</p>
        {fieldError('username')}
      </div>
      <div>
        <label htmlFor="sallam-register-email" className={labelClass}>{t('reg.email')} <span className="text-rose-300">*</span></label>
        <input id="sallam-register-email" type="email" placeholder="example@mail.com" value={email}
          onChange={(e) => { setEmail(e.target.value); setFormError(''); clearFieldError('email') }} autoComplete="email" required disabled={isLoading} aria-invalid={!!fieldErrors.email} aria-describedby={fieldErrors.email ? 'sallam-register-email-error' : undefined} className={inputClass} />
        {fieldError('email')}
      </div>
      <div>
        <label htmlFor="sallam-register-password" className={labelClass}>{t('auth.password')} <span className="text-rose-300">*</span></label>
        <div className="relative">
          <input id="sallam-register-password" type={showPassword ? 'text' : 'password'} placeholder={t('reg.password.placeholder')}
            value={password} onChange={(e) => { setPassword(e.target.value); setFormError(''); clearFieldError('password'); if (passwordConfirm === e.target.value) clearFieldError('passwordConfirm') }}
            autoComplete="new-password" required disabled={isLoading} aria-invalid={!!fieldErrors.password} aria-describedby={fieldErrors.password ? 'sallam-register-password-error' : undefined} className={inputClass} />
          {fieldError('password')}
          <button type="button" onClick={() => setShowPassword(!showPassword)} aria-label={showPassword ? t('common.hidePassword') : t('common.showPassword')}
            className="absolute right-3 top-1/2 -translate-y-1/2 rounded-lg p-2 text-white/45 transition hover:bg-white/10 hover:text-white" disabled={isLoading}>
            {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
          </button>
        </div>
      </div>
      <div>
        <label htmlFor="sallam-register-confirm" className={labelClass}>{t('reg.confirm')} <span className="text-rose-300">*</span></label>
        <div className="relative">
          <input id="sallam-register-confirm" type={showPasswordConfirm ? 'text' : 'password'} placeholder={t('reg.confirm')}
            value={passwordConfirm} onChange={(e) => { setPasswordConfirm(e.target.value); setFormError(''); clearFieldError('passwordConfirm') }}
            autoComplete="new-password" required disabled={isLoading} aria-invalid={!!fieldErrors.passwordConfirm} aria-describedby={fieldErrors.passwordConfirm ? 'sallam-register-passwordConfirm-error' : undefined} className={inputClass} />
          <button type="button" onClick={() => setShowPasswordConfirm(!showPasswordConfirm)} aria-label={showPasswordConfirm ? t('common.hidePassword') : t('common.showPassword')}
            className="absolute right-3 top-1/2 -translate-y-1/2 rounded-lg p-2 text-white/45 transition hover:bg-white/10 hover:text-white" disabled={isLoading}>
            {showPasswordConfirm ? <EyeOff size={18} /> : <Eye size={18} />}
          </button>
        </div>
        {fieldError('passwordConfirm')}
        {passwordConfirm && password === passwordConfirm && <p className="mt-2 text-sm text-emerald-300">{t('reg.match')}</p>}
      </div>
      {formError && <p className={errorClass}>{formError}</p>}
      {error && <div role="alert" className="rounded-2xl border border-rose-300/20 bg-rose-400/10 px-4 py-3"><p className="text-sm text-rose-200">{error}</p></div>}
      <button type="submit" disabled={isLoading}
        className="flex h-[54px] w-full items-center justify-center rounded-2xl border border-cyan-100/30 bg-gradient-to-r from-cyan-400 via-blue-500 to-violet-600 font-semibold text-white shadow-[0_10px_35px_rgba(70,110,255,.3)] transition hover:-translate-y-0.5 disabled:cursor-not-allowed disabled:opacity-60">
        {isLoading ? t('reg.sending') : t('reg.submit')}
      </button>
      <p className="text-center text-xs leading-5 text-white/40">
        {t('reg.accept')} <a href="#terms" className="text-cyan-200 hover:underline">{t('reg.termsLink')}</a>{' '}
        {t('reg.and')} <a href="#privacy" className="text-cyan-200 hover:underline">{t('reg.privacyLink')}</a>
      </p>
    </form>
  )
}
