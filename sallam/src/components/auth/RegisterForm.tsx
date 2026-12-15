import { useState, type FormEvent } from 'react'
import { useAuthStore } from '@/store/auth'
import { isValidEmail, normalizeEmail } from '@/lib/phone-utils'
import { Eye, EyeOff } from 'lucide-react'

interface RegisterFormProps { onSuccess?: () => void }

export default function RegisterForm({ onSuccess }: RegisterFormProps) {
  const { sendRegistrationEmail, isLoading, error } = useAuthStore()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [passwordConfirm, setPasswordConfirm] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [showPasswordConfirm, setShowPasswordConfirm] = useState(false)
  const [emailError, setEmailError] = useState('')
  const [passwordError, setPasswordError] = useState('')

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault()
    setEmailError('')
    setPasswordError('')
    if (!isValidEmail(email)) { setEmailError('Введите корректный email'); return }
    if (password.length < 8) { setPasswordError('Пароль должен быть не менее 8 символов'); return }
    if (password !== passwordConfirm) { setPasswordError('Пароли не совпадают'); return }
    await sendRegistrationEmail(normalizeEmail(email), password)
    if (useAuthStore.getState().verificationStep === 'email-sent') onSuccess?.()
  }

  const inputClass = 'w-full h-[54px] px-4 rounded-2xl bg-white/[0.055] border border-white/[0.13] text-white placeholder-white/40 outline-none focus:border-cyan-300/70 focus:bg-white/[0.09] focus:ring-4 focus:ring-cyan-400/10 transition-all duration-200 text-[15px]'
  const labelClass = 'mb-2 block text-xs font-medium tracking-wide text-white/60'
  const errorClass = 'mt-2 text-sm text-rose-300'

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div>
        <label htmlFor="sallam-register-email" className={labelClass}>Электронная почта <span className="text-rose-300">*</span></label>
        <input id="sallam-register-email" type="email" placeholder="example@mail.com" value={email}
          onChange={(e) => { setEmail(e.target.value); setEmailError('') }}
          autoComplete="email" required disabled={isLoading}
          className={`${inputClass} ${emailError ? 'border-rose-400' : ''}`} />
        {emailError && <p className={errorClass}>{emailError}</p>}
      </div>
      <div>
        <label htmlFor="sallam-register-password" className={labelClass}>Пароль <span className="text-rose-300">*</span></label>
        <div className="relative">
          <input id="sallam-register-password" type={showPassword ? 'text' : 'password'} placeholder="Минимум 8 символов"
            value={password} onChange={(e) => { setPassword(e.target.value); setPasswordError('') }}
            autoComplete="new-password" required disabled={isLoading}
            className={`${inputClass} ${passwordError ? 'border-rose-400' : ''}`} />
          <button type="button" onClick={() => setShowPassword(!showPassword)} aria-label={showPassword ? 'Скрыть пароль' : 'Показать пароль'}
            className="absolute right-3 top-1/2 -translate-y-1/2 rounded-lg p-2 text-white/45 transition hover:bg-white/10 hover:text-white" disabled={isLoading}>
            {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
          </button>
        </div>
      </div>
      <div>
        <label htmlFor="sallam-register-confirm" className={labelClass}>Повторите пароль <span className="text-rose-300">*</span></label>
        <div className="relative">
          <input id="sallam-register-confirm" type={showPasswordConfirm ? 'text' : 'password'} placeholder="Повторите пароль"
            value={passwordConfirm} onChange={(e) => setPasswordConfirm(e.target.value)}
            autoComplete="new-password" required disabled={isLoading} className={inputClass} />
          <button type="button" onClick={() => setShowPasswordConfirm(!showPasswordConfirm)} aria-label={showPasswordConfirm ? 'Скрыть пароль' : 'Показать пароль'}
            className="absolute right-3 top-1/2 -translate-y-1/2 rounded-lg p-2 text-white/45 transition hover:bg-white/10 hover:text-white" disabled={isLoading}>
            {showPasswordConfirm ? <EyeOff size={18} /> : <Eye size={18} />}
          </button>
        </div>
        {passwordConfirm && password === passwordConfirm && <p className="mt-2 text-sm text-emerald-300">Пароли совпадают</p>}
      </div>
      {(emailError || passwordError) && <p className={errorClass}>{emailError || passwordError}</p>}
      {error && <div role="alert" className="rounded-2xl border border-rose-300/20 bg-rose-400/10 px-4 py-3"><p className="text-sm text-rose-200">{error}</p></div>}
      <button type="submit" disabled={isLoading}
        className="flex h-[54px] w-full items-center justify-center rounded-2xl border border-cyan-100/30 bg-gradient-to-r from-cyan-400 via-blue-500 to-violet-600 font-semibold text-white shadow-[0_10px_35px_rgba(70,110,255,.3)] transition hover:-translate-y-0.5 disabled:cursor-not-allowed disabled:opacity-60">
        {isLoading ? 'Отправляем код...' : 'Создать аккаунт'}
      </button>
      <p className="text-center text-xs leading-5 text-white/40">
        Регистрируясь, вы принимаете <a href="#terms" className="text-cyan-200 hover:underline">условия использования</a>{' '}
        и <a href="#privacy" className="text-cyan-200 hover:underline">политику конфиденциальности</a>
      </p>
    </form>
  )
}
