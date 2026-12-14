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

  const inputClass = 'w-full h-12 px-4 rounded-xl bg-white dark:bg-[#242f3d] border border-black/10 dark:border-white/10 text-gray-900 dark:text-gray-100 placeholder-gray-400 dark:placeholder-gray-500 outline-none focus:border-brand dark:focus:border-brand transition-colors text-[15px]'
  const labelClass = 'block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1'
  const errorClass = 'text-sm text-red-500 dark:text-red-400 mt-1'

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div>
        <label className={labelClass}>Электронная почта <span className="text-red-500">*</span></label>
        <input type="email" placeholder="example@mail.com" value={email}
          onChange={(e) => { setEmail(e.target.value); setEmailError('') }}
          autoComplete="email" required disabled={isLoading}
          className={`${inputClass} ${emailError ? 'border-red-500' : ''}`} />
        {emailError && <p className={errorClass}>{emailError}</p>}
      </div>
      <div>
        <label className={labelClass}>Пароль <span className="text-red-500">*</span></label>
        <div className="relative">
          <input type={showPassword ? 'text' : 'password'} placeholder="Минимум 8 символов"
            value={password} onChange={(e) => { setPassword(e.target.value); setPasswordError('') }}
            autoComplete="new-password" required disabled={isLoading}
            className={`${inputClass} ${passwordError ? 'border-red-500' : ''}`} />
          <button type="button" onClick={() => setShowPassword(!showPassword)}
            className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400" disabled={isLoading}>
            {showPassword ? <EyeOff size={20} /> : <Eye size={20} />}
          </button>
        </div>
        {passwordError && <p className={errorClass}>{passwordError}</p>}
      </div>
      <div>
        <label className={labelClass}>Повторите пароль <span className="text-red-500">*</span></label>
        <div className="relative">
          <input type={showPasswordConfirm ? 'text' : 'password'} placeholder="Повторите пароль"
            value={passwordConfirm} onChange={(e) => setPasswordConfirm(e.target.value)}
            autoComplete="new-password" required disabled={isLoading} className={inputClass} />
          <button type="button" onClick={() => setShowPasswordConfirm(!showPasswordConfirm)}
            className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400" disabled={isLoading}>
            {showPasswordConfirm ? <EyeOff size={20} /> : <Eye size={20} />}
          </button>
        </div>
        {passwordConfirm && password === passwordConfirm && <p className="text-sm text-green-500 mt-1">Пароли совпадают</p>}
      </div>
      {error && <div className="p-3 rounded-xl bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800">
        <p className="text-sm text-red-600 dark:text-red-400">{error}</p>
      </div>}
      <button type="submit" disabled={isLoading}
        className="w-full h-12 rounded-xl bg-brand hover:bg-brand-dark disabled:opacity-60 disabled:cursor-not-allowed text-white font-semibold text-[15px] transition-colors">
        {isLoading ? 'Отправляем код...' : 'Зарегистрироваться'}
      </button>
      <p className="text-xs text-gray-500 dark:text-gray-400 text-center">
        Регистрируясь, вы принимаете <a href="#terms" className="text-brand hover:underline">условия использования</a>{' '}
        и <a href="#privacy" className="text-brand hover:underline">политику конфиденциальности</a>
      </p>
    </form>
  )
}
