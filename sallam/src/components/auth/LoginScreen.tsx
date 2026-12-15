import { useState } from 'react'
import { useAuthStore } from '@/store/auth'
import RegisterForm from './RegisterForm'
import EmailVerification from './EmailVerification'
import { Eye, EyeOff, ShieldCheck, Zap, Users } from 'lucide-react'

type AuthMode = 'login' | 'register'

const features = [
  { icon: <Zap size={17} />, title: 'Быстро', text: 'Мгновенное общение без границ' },
  { icon: <ShieldCheck size={17} />, title: 'Безопасно', text: 'Ваши данные остаются вашими' },
  { icon: <Users size={17} />, title: 'Удобно', text: 'Все ваши диалоги в одном месте' },
]

const inputClass =
  'w-full h-[54px] px-4 rounded-2xl bg-white/[0.055] border border-white/[0.13] text-white placeholder-white/40 outline-none focus:border-cyan-300/70 focus:bg-white/[0.09] focus:ring-4 focus:ring-cyan-400/10 transition-all duration-200 text-[15px] shadow-inner shadow-black/10'

function SallamMark({ small = false }: { small?: boolean }) {
  return (
    <div className={`relative flex items-center justify-center ${small ? 'h-12 w-12 rounded-2xl' : 'h-28 w-28 rounded-[2rem]'} bg-gradient-to-br from-cyan-300/20 via-indigo-400/20 to-fuchsia-400/25 border border-white/30 shadow-[0_0_55px_rgba(87,126,255,0.28),inset_0_1px_1px_rgba(255,255,255,0.5)] backdrop-blur-xl`}>
      <div className="absolute inset-[3px] rounded-[inherit] bg-gradient-to-br from-white/15 to-transparent" />
      <svg viewBox="0 0 100 100" className={`relative drop-shadow-[0_4px_14px_rgba(86,186,255,0.65)] ${small ? 'h-8 w-8' : 'h-[76px] w-[76px]'}`} aria-label="SALLAM GO">
        <defs>
          <linearGradient id="sallam-mark-gradient" x1="8%" y1="0%" x2="92%" y2="100%">
            <stop offset="0%" stopColor="#8CEBFF" />
            <stop offset="48%" stopColor="#648BFF" />
            <stop offset="100%" stopColor="#D18BFF" />
          </linearGradient>
        </defs>
        <path d="M76 19H39c-13 0-22 8-22 19 0 10 7 16 19 20l27 9c5 2 7 4 7 7 0 4-4 7-10 7H23" fill="none" stroke="url(#sallam-mark-gradient)" strokeWidth="15" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M76 19H39c-13 0-22 8-22 19 0 10 7 16 19 20l27 9c5 2 7 4 7 7 0 4-4 7-10 7H23" fill="none" stroke="white" strokeOpacity=".55" strokeWidth="2.2" strokeLinecap="round" />
      </svg>
    </div>
  )
}

export default function LoginScreen() {
  const { login, isLoading, error, verificationStep, emailForVerification, verifyRegistrationEmail } = useAuthStore()
  const [mode, setMode] = useState<AuthMode>('login')
  const [showPassword, setShowPassword] = useState(false)
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    await login(username.trim(), password)
  }

  return (
    <main className="sgo-auth relative flex min-h-screen w-full overflow-x-hidden bg-[#070B1B] text-white">
      <div className="pointer-events-none absolute inset-0 overflow-hidden">
        <div className="absolute -left-40 -top-48 h-[620px] w-[620px] rounded-full bg-blue-600/20 blur-[130px]" />
        <div className="absolute -right-40 top-[-12rem] h-[520px] w-[520px] rounded-full bg-violet-600/20 blur-[130px]" />
        <div className="absolute bottom-[-22rem] left-[35%] h-[600px] w-[800px] rounded-full bg-cyan-500/10 blur-[150px]" />
        <div className="absolute inset-0 opacity-[0.08] [background-image:linear-gradient(rgba(255,255,255,.14)_1px,transparent_1px),linear-gradient(90deg,rgba(255,255,255,.14)_1px,transparent_1px)] [background-size:64px_64px] [mask-image:linear-gradient(to_bottom,black,transparent_85%)]" />
      </div>

      <section className="sgo-brand-panel relative z-10 hidden w-[52%] flex-col justify-between border-r border-white/[0.08] px-12 py-10 lg:flex xl:px-20">
        <div className="flex items-center gap-4">
          <SallamMark small />
          <div>
            <div className="text-2xl font-bold tracking-[0.16em]">SALLAM <span className="text-cyan-300">GO</span></div>
            <div className="mt-1 text-[10px] font-semibold tracking-[0.48em] text-white/45">М Е С С Е Н Д Ж Е Р</div>
          </div>
        </div>

        <div className="max-w-xl pb-8">
          <div className="mb-8 flex justify-center lg:justify-start">
            <SallamMark />
          </div>
          <p className="mb-4 text-xs font-semibold uppercase tracking-[0.42em] text-cyan-200/75">ТВОЁ ПРОСТРАНСТВО ОБЩЕНИЯ</p>
          <h1 className="max-w-lg text-5xl font-semibold leading-[1.12] tracking-tight xl:text-6xl">
            Общение <span className="bg-gradient-to-r from-cyan-200 via-blue-300 to-violet-300 bg-clip-text text-transparent">без границ.</span>
          </h1>
          <p className="mt-6 max-w-md text-base leading-7 text-slate-300/70">
            Общайтесь свободно. Создавайте связи. Ваши разговоры — в одном защищённом пространстве.
          </p>
          <div className="mt-10 grid max-w-lg grid-cols-3 gap-3">
            {features.map((feature) => (
              <div key={feature.title} className="rounded-2xl border border-white/[0.1] bg-white/[0.045] p-4 shadow-[inset_0_1px_0_rgba(255,255,255,.08)] backdrop-blur-xl">
                <div className="mb-3 flex h-9 w-9 items-center justify-center rounded-xl border border-cyan-200/20 bg-cyan-300/10 text-cyan-200">{feature.icon}</div>
                <div className="text-sm font-semibold text-white">{feature.title}</div>
                <div className="mt-1 text-[11px] leading-4 text-white/45">{feature.text}</div>
              </div>
            ))}
          </div>
        </div>
        <p className="text-xs text-white/25">© {new Date().getFullYear()} SALLAM GO</p>
      </section>

      <section className="sgo-form-panel relative z-10 flex min-h-screen flex-1 items-center justify-center px-5 py-10 sm:px-8">
        <div className="absolute inset-0 bg-gradient-to-br from-white/[0.025] to-transparent lg:hidden" />
        <div className="sgo-form-wrap relative w-full max-w-[460px]">
          <div className="sgo-mobile-brand mb-8 flex items-center justify-center gap-3 lg:hidden">
            <SallamMark small />
            <div>
              <div className="text-xl font-bold tracking-[0.13em]">SALLAM <span className="text-cyan-300">GO</span></div>
              <div className="mt-1 text-[9px] tracking-[0.4em] text-white/45">М Е С С Е Н Д Ж Е Р</div>
            </div>
          </div>

          <div className="sgo-card rounded-[2rem] border border-white/[0.17] bg-slate-900/55 p-7 shadow-[0_30px_100px_rgba(0,0,0,.45),inset_0_1px_0_rgba(255,255,255,.16)] backdrop-blur-2xl sm:p-10">
            <div className="mb-8">
              <div className="mb-3 text-xs font-semibold uppercase tracking-[0.28em] text-cyan-200/70">SALLAM GO ACCOUNT</div>
              <h2 className="text-3xl font-semibold tracking-tight text-white">
                {verificationStep === 'email-sent' ? 'Подтвердите email' : mode === 'login' ? 'С возвращением' : 'Создать аккаунт'}
              </h2>
              <p className="mt-3 text-sm leading-6 text-slate-300/65">
                {verificationStep === 'email-sent'
                  ? 'Введите код подтверждения, отправленный на вашу почту.'
                  : mode === 'login'
                    ? <>Ещё нет аккаунта? <button onClick={() => setMode('register')} className="font-semibold text-cyan-200 transition hover:text-violet-200">Зарегистрироваться</button></>
                    : <>Уже есть аккаунт? <button onClick={() => setMode('login')} className="font-semibold text-cyan-200 transition hover:text-violet-200">Войти</button></>}
              </p>
            </div>

            {verificationStep === 'email-sent' && emailForVerification ? (
              <EmailVerification
                email={emailForVerification}
                onComplete={(code) => { void verifyRegistrationEmail(code) }}
                onBack={() => useAuthStore.setState({ verificationStep: 'none', error: null })}
                isLoading={isLoading}
                error={error}
                title="Подтвердите email SALLAM GO"
                description="Мы отправили шестизначный код на ваш адрес"
              />
            ) : mode === 'login' ? (
              <form onSubmit={handleSubmit} className="space-y-4">
                <div>
                  <label htmlFor="sallam-login" className="mb-2 block text-xs font-medium tracking-wide text-white/60">Логин или Sallam-Go номер</label>
                  <input id="sallam-login" type="text" placeholder="Логин или +999..." value={username}
                    onChange={(e) => setUsername(e.target.value)} autoComplete="username" required className={inputClass} />
                </div>
                <div>
                  <label htmlFor="sallam-password" className="mb-2 block text-xs font-medium tracking-wide text-white/60">Пароль</label>
                  <div className="relative">
                    <input id="sallam-password" type={showPassword ? 'text' : 'password'} placeholder="Введите пароль"
                      value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password"
                      required className={`${inputClass} pr-12`} />
                    <button type="button" onClick={() => setShowPassword(!showPassword)}
                      aria-label={showPassword ? 'Скрыть пароль' : 'Показать пароль'}
                      className="absolute right-3 top-1/2 -translate-y-1/2 rounded-lg p-2 text-white/45 transition hover:bg-white/10 hover:text-white">
                      {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                    </button>
                  </div>
                </div>

                {error && <div role="alert" className="rounded-2xl border border-rose-300/20 bg-rose-400/10 px-4 py-3 text-sm leading-5 text-rose-200">{error}</div>}

                <button type="submit" disabled={isLoading}
                  className="group mt-2 flex h-[54px] w-full items-center justify-center gap-3 rounded-2xl border border-cyan-100/30 bg-gradient-to-r from-cyan-400 via-blue-500 to-violet-600 font-semibold text-white shadow-[0_10px_35px_rgba(70,110,255,.3)] transition duration-200 hover:-translate-y-0.5 hover:shadow-[0_14px_42px_rgba(105,100,255,.42)] active:translate-y-0 disabled:cursor-not-allowed disabled:opacity-60">
                  {isLoading ? <><span className="h-4 w-4 animate-spin rounded-full border-2 border-white/35 border-t-white" />Входим...</> : 'Войти в SALLAM GO'}
                </button>
                <div className="pt-2 text-center">
                  <a href="#forgot-password" className="text-sm text-white/45 transition hover:text-cyan-200">Забыли пароль?</a>
                </div>
              </form>
            ) : (
              <RegisterForm onSuccess={() => {}} />
            )}
          </div>
          <p className="mt-6 text-center text-[11px] text-white/25">Продолжая, вы соглашаетесь с правилами использования SALLAM GO</p>
        </div>
      </section>
    </main>
  )
}
