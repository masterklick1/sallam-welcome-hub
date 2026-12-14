import { useState, type FormEvent } from 'react'
import { useAuthStore } from '@/store/auth'
import { isValidEmail, normalizeEmail } from '@/lib/phone-utils'
import { Eye, EyeOff } from 'lucide-react'

interface RegisterFormProps {
  onSuccess?: () => void
}

export default function RegisterForm({ onSuccess }: RegisterFormProps) {
  const { 
    sendRegistrationEmail, 
    isLoading, 
    error 
  } = useAuthStore()
  
  const [showPassword, setShowPassword] = useState(false)
  const [showPasswordConfirm, setShowPasswordConfirm] = useState(false)
  
  // Данные регистрации
  const [login, setLogin] = useState('')
  const [email, setEmail] = useState('')
  const [phone, setPhone] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [password, setPassword] = useState('')
  const [passwordConfirm, setPasswordConfirm] = useState('')
  
  // Ошибки валидации
  const [loginError, setLoginError] = useState('')
  const [emailError, setEmailError] = useState('')
  const [phoneError, setPhoneError] = useState('')
  const [passwordError, setPasswordError] = useState('')
  
  const isCheckingLogin = false
  const loginAvailable: boolean | null = null
  const isCheckingEmail = false
  const emailAvailable: boolean | null = null
  const isCheckingPhone = false
  const phoneAvailable: boolean | null = null

  const handlePhoneChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setPhone(e.target.value)
    setPhoneError('')
  }

  const handleEmailChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setEmail(e.target.value)
    setEmailError('')
  }

  const handlePasswordChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setPassword(e.target.value)
    setPasswordError('')
  }

  const handlePasswordConfirmChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setPasswordConfirm(e.target.value)
  }

  const validateForm = (): boolean => {
    let isValid = true

    // Проверка логина
    if (login.length < 3) {
      setLoginError('Логин должен быть не менее 3 символов')
      isValid = false
    } else if (!/^[a-zA-Z0-9_]+$/.test(login)) {
      setLoginError('Логин может содержать только буквы, цифры и подчёркивание')
      isValid = false
    }

    // Проверка email
    if (!isValidEmail(email)) {
      setEmailError('Введите корректный email')
      isValid = false
    }

    // Телефон необязателен; если указан, принимаем международный формат E.164.
    const normalizedPhone = phone.trim().replace(/[\s()-]/g, '')
    if (normalizedPhone && !/^\\+[1-9][0-9]{7,14}$/.test(normalizedPhone)) {
      setPhoneError('Введите номер в международном формате, например +992XXXXXXXXX')
      isValid = false
    }

    // Проверка пароля
    if (password.length < 8) {
      setPasswordError('Пароль должен быть не менее 8 символов')
      isValid = false
    } else if (password !== passwordConfirm) {
      setPasswordError('Пароли не совпадают')
      isValid = false
    }

    return isValid
  }

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault()
    
    if (!validateForm()) {
      return
    }

    const normalizedLogin = login.trim().toLowerCase()
    const normalizedEmail = normalizeEmail(email)
    const normalizedPhone = phone.trim().replace(/[\\s()-]/g, '')

    // Запускаем регистрацию и переходим к коду только если сервер принял запрос.
    await sendRegistrationEmail(
      normalizedLogin,
      password,
      normalizedEmail,
      normalizedPhone,
      displayName.trim() || normalizedLogin
    )
    
    if (useAuthStore.getState().verificationStep === 'email-sent') {
      onSuccess?.()
    }
  }

  const inputClass =
    'w-full h-12 px-4 rounded-xl bg-white dark:bg-[#242f3d] border border-black/10 dark:border-white/10 text-gray-900 dark:text-gray-100 placeholder-gray-400 dark:placeholder-gray-500 outline-none focus:border-brand dark:focus:border-brand transition-colors text-[15px]'

  const labelClass = 'block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1'
  const errorClass = 'text-sm text-red-500 dark:text-red-400 mt-1'

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      {/* Логин */}
      <div>
        <label className={labelClass}>
          Логин <span className="text-red-500">*</span>
        </label>
        <div className="relative">
          <input
            type="text"
            placeholder="username"
            value={login}
            onChange={(e) => setLogin(e.target.value.toLowerCase().replace(/[^a-zA-Z0-9_]/g, ''))}
            autoComplete="username"
            required
            disabled={isLoading || isCheckingLogin}
            className={`${inputClass} ${loginError ? 'border-red-500' : ''}`}
          />
          {isCheckingLogin && (
            <div className="absolute right-3 top-1/2 -translate-y-1/2">
              <div className="w-4 h-4 border-2 border-brand border-t-transparent rounded-full animate-spin" />
            </div>
          )}
          {loginAvailable === true && (
            <div className="absolute right-3 top-1/2 -translate-y-1/2 text-green-500">
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
              </svg>
            </div>
          )}
        </div>
        {loginError && <p className={errorClass}>{loginError}</p>}
        {!loginError && login.length >= 3 && loginAvailable === true && (
          <p className="text-sm text-green-500 mt-1">Логин доступен</p>
        )}
      </div>

      {/* Email */}
      <div>
        <label className={labelClass}>
          Email <span className="text-red-500">*</span>
        </label>
        <div className="relative">
          <input
            type="email"
            placeholder="example@mail.ru"
            value={email}
            onChange={handleEmailChange}
            autoComplete="email"
            required
            disabled={isLoading || isCheckingEmail}
            className={`${inputClass} ${emailError ? 'border-red-500' : ''}`}
          />
          {isCheckingEmail && (
            <div className="absolute right-3 top-1/2 -translate-y-1/2">
              <div className="w-4 h-4 border-2 border-brand border-t-transparent rounded-full animate-spin" />
            </div>
          )}
          {emailAvailable === true && (
            <div className="absolute right-3 top-1/2 -translate-y-1/2 text-green-500">
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
              </svg>
            </div>
          )}
        </div>
        {emailError && <p className={errorClass}>{emailError}</p>}
        {!emailError && emailAvailable === true && (
          <p className="text-sm text-green-500 mt-1">Email доступен</p>
        )}
      </div>

      {/* Телефон */}
      <div>
        <label className={labelClass}>
          Телефон <span className="text-gray-400">(необязательно)</span>
        </label>
        <div className="relative">
          <input
            type="tel"
            placeholder="+992XXXXXXXXX"
            value={phone}
            onChange={handlePhoneChange}
            autoComplete="tel"
              disabled={isLoading || isCheckingPhone}
            className={`${inputClass} ${phoneError ? 'border-red-500' : ''}`}
          />
          {isCheckingPhone && (
            <div className="absolute right-3 top-1/2 -translate-y-1/2">
              <div className="w-4 h-4 border-2 border-brand border-t-transparent rounded-full animate-spin" />
            </div>
          )}
          {phoneAvailable === true && (
            <div className="absolute right-3 top-1/2 -translate-y-1/2 text-green-500">
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
              </svg>
            </div>
          )}
        </div>
        {phoneError && <p className={errorClass}>{phoneError}</p>}
        {!phoneError && phone.length === 18 && phoneAvailable === true && (
          <p className="text-sm text-green-500 mt-1">Номер доступен</p>
        )}
      </div>

      {/* Отображаемое имя */}
      <div>
        <label className={labelClass}>
          Ваше имя <span className="text-gray-400">(необязательно)</span>
        </label>
        <input
          type="text"
          placeholder="Как к вам обращаться"
          value={displayName}
          onChange={(e) => setDisplayName(e.target.value)}
          autoComplete="name"
          disabled={isLoading}
          className={inputClass}
        />
        <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
          Будет отображаться в списке контактов. Если не указать, будет использоваться логин.
        </p>
      </div>

      {/* Пароль */}
      <div>
        <label className={labelClass}>
          Пароль <span className="text-red-500">*</span>
        </label>
        <div className="relative">
          <input
            type={showPassword ? 'text' : 'password'}
            placeholder="Минимум 8 символов"
            value={password}
            onChange={handlePasswordChange}
            autoComplete="new-password"
            required
            disabled={isLoading}
            className={`${inputClass} ${passwordError ? 'border-red-500' : ''}`}
          />
          <button
            type="button"
            onClick={() => setShowPassword(!showPassword)}
            className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
            disabled={isLoading}
          >
            {showPassword ? <EyeOff size={20} /> : <Eye size={20} />}
          </button>
        </div>
        {passwordError && <p className={errorClass}>{passwordError}</p>}
      </div>

      {/* Подтверждение пароля */}
      <div>
        <label className={labelClass}>
          Подтверждение пароля <span className="text-red-500">*</span>
        </label>
        <div className="relative">
          <input
            type={showPasswordConfirm ? 'text' : 'password'}
            placeholder="Повторите пароль"
            value={passwordConfirm}
            onChange={handlePasswordConfirmChange}
            autoComplete="new-password"
            required
            disabled={isLoading}
            className={`${inputClass} ${passwordConfirm && password !== passwordConfirm ? 'border-red-500' : ''}`}
          />
          <button
            type="button"
            onClick={() => setShowPasswordConfirm(!showPasswordConfirm)}
            className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
            disabled={isLoading}
          >
            {showPasswordConfirm ? <EyeOff size={20} /> : <Eye size={20} />}
          </button>
        </div>
        {passwordConfirm && password === passwordConfirm && (
          <p className="text-sm text-green-500 mt-1">Пароли совпадают</p>
        )}
      </div>

      {/* Общая ошибка */}
      {error && (
        <div className="p-3 rounded-xl bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800">
          <p className="text-sm text-red-600 dark:text-red-400">{error}</p>
        </div>
      )}

      {/* Кнопка отправки */}
      <button
        type="submit"
        disabled={isLoading || isCheckingLogin || isCheckingEmail || isCheckingPhone}
        className="w-full h-12 rounded-xl bg-brand hover:bg-brand-dark disabled:opacity-60 disabled:cursor-not-allowed text-white font-semibold text-[15px] transition-colors"
      >
        {isLoading ? 'Регистрация...' : 'Зарегистрироваться'}
      </button>

      {/* Информация */}
      <p className="text-xs text-gray-500 dark:text-gray-400 text-center">
        Регистрируясь, вы принимаете{' '}
        <a href="#terms" className="text-brand hover:underline">
          условия использования
        </a>{' '}
        и{' '}
        <a href="#privacy" className="text-brand hover:underline">
          политику конфиденциальности
        </a>
      </p>
    </form>
  )
}
