import { useState } from 'react'
import { useT } from '@/lib/i18n'
import LanguageSwitcher from '@/components/LanguageSwitcher'
import { useAuthStore } from '@/store/auth'
import RegisterForm from './RegisterForm'
import EmailVerification from './EmailVerification'
import ForgotPassword from './ForgotPassword'
import DeviceLinkPanel from './DeviceLinkPanel'
import { Eye, EyeOff, ShieldCheck, Zap, Users, UserRound, LockKeyhole, ArrowRight } from 'lucide-react'

type AuthMode = 'login' | 'register'

const features = [
  { icon: <Zap size={22} />, title: 'auth.feature.fast' },
  { icon: <ShieldCheck size={22} />, title: 'auth.feature.secure' },
  { icon: <Users size={22} />, title: 'auth.feature.easy' },
] as const

const inputClass =
  'w-full h-[64px] pl-16 pr-5 rounded-[19px] bg-white/[0.075] border border-white/[0.22] text-white placeholder-white/55 outline-none focus:border-cyan-300/80 focus:bg-white/[0.11] focus:ring-4 focus:ring-cyan-400/10 transition-all duration-200 text-[17px] shadow-inner shadow-black/10'

function SallamMark({ small = false }: { small?: boolean }) {
  return (
    <div className={`relative flex shrink-0 items-center justify-center ${small ? 'h-12 w-12 rounded-2xl' : 'h-44 w-44 rounded-[2.8rem]'} border border-cyan-100/50 bg-gradient-to-br from-cyan-300/20 via-indigo-400/20 to-fuchsia-400/25 shadow-[0_0_65px_rgba(75,160,255,.38),inset_0_1px_2px_rgba(255,255,255,.55)] backdrop-blur-2xl`}>
      <div className="absolute inset-[4px] rounded-[inherit] bg-gradient-to-br from-white/20 via-transparent to-fuchsia-300/10" />
      <svg viewBox="0 0 100 100" className={`relative drop-shadow-[0_5px_20px_rgba(86,186,255,.8)] ${small ? 'h-8 w-8' : 'h-36 w-36'}`} aria-label="SALLAM">
        <defs>
          <linearGradient id="sallam-mark-gradient" x1="8%" y1="0%" x2="92%" y2="100%">
            <stop offset="0%" stopColor="#a4f4ff" />
            <stop offset="48%" stopColor="#55aaff" />
            <stop offset="100%" stopColor="#df8cff" />
          </linearGradient>
          <filter id="sallam-glow"><feGaussianBlur stdDeviation="2.5" result="blur" /><feMerge><feMergeNode in="blur" /><feMergeNode in="SourceGraphic" /></feMerge></filter>
        </defs>
        <path d="M76 19H39c-13 0-22 8-22 19 0 10 7 16 19 20l27 9c5 2 7 4 7 7 0 4-4 7-10 7H23" fill="none" stroke="url(#sallam-mark-gradient)" strokeWidth="15" strokeLinecap="round" strokeLinejoin="round" filter="url(#sallam-glow)" />
        <path d="M76 19H39c-13 0-22 8-22 19 0 10 7 16 19 20l27 9c5 2 7 4 7 7 0 4-4 7-10 7H23" fill="none" stroke="white" strokeOpacity=".62" strokeWidth="2.2" strokeLinecap="round" />
      </svg>
    </div>
  )
}

export default function LoginScreen() {
  const { login, isLoading, error, verificationStep, emailForVerification, verifyRegistrationEmail } = useAuthStore()
  const [mode, setMode] = useState<AuthMode>('login')
  const t = useT()
  const [showForgotPassword, setShowForgotPassword] = useState(false)
  const [showQrLogin, setShowQrLogin] = useState(false)
  const [showPassword, setShowPassword] = useState(false)
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    await login(username.trim(), password)
  }

  return (
    <main className="sgo-auth relative flex min-h-screen w-full overflow-x-hidden text-white">
      <LanguageSwitcher className="sgo-auth-lang" />
      <div className="sgo-ambient pointer-events-none absolute inset-0 overflow-hidden">
        <div className="absolute -left-40 -top-48 h-[620px] w-[620px] rounded-full bg-blue-600/25 blur-[140px]" />
        <div className="absolute -right-40 top-[-12rem] h-[620px] w-[620px] rounded-full bg-violet-600/25 blur-[145px]" />
        <div className="absolute bottom-[-22rem] left-[35%] h-[600px] w-[800px] rounded-full bg-cyan-500/15 blur-[150px]" />
      </div>

      <section className="sgo-brand-panel relative z-10 hidden w-1/2 flex-col justify-center px-12 xl:flex xl:px-16 2xl:px-24">
        <div className="sgo-brand-lockup">
          <SallamMark />
          <div className="mt-7 text-center">
            <div className="text-6xl font-extrabold tracking-[0.055em] text-white xl:text-7xl">SALLAM <span className="text-cyan-300">GO</span></div>
            <div className="mt-3 text-xl font-medium tracking-[0.58em] text-white/85">{t('brand.tagline')}</div>
          </div>
        </div>
        <div className="mt-9 text-center">
          <h1 className="text-4xl font-semibold tracking-tight xl:text-[40px]">
            {t('auth.hero.lead')} <span className="bg-gradient-to-r from-cyan-200 via-blue-300 to-violet-300 bg-clip-text italic text-transparent">{t('auth.hero.accent')}</span>
          </h1>
          <p className="mx-auto mt-5 max-w-xl text-xl leading-[1.55] text-slate-200/90">
            {t('auth.hero.line1')}<br />{t('auth.hero.line2')}
          </p>
        </div>
        <div className="mt-9 flex items-center justify-center gap-12">
          {features.map((feature) => (
            <div key={feature.title} className="flex min-w-[112px] flex-col items-center gap-3 text-center">
              <div className="flex h-16 w-16 items-center justify-center rounded-[22px] border border-white/20 bg-white/[0.09] text-white shadow-[0_10px_35px_rgba(65,130,255,.2),inset_0_1px_0_rgba(255,255,255,.2)] backdrop-blur-xl">{feature.icon}</div>
              <span className="text-base font-medium text-white/90">{t(feature.title)}</span>
            </div>
          ))}
        </div>
        <p className="absolute bottom-8 left-12 text-xs text-white/35 xl:left-16 2xl:left-24">© {new Date().getFullYear()} SALLAM GO</p>
      </section>

      <section className="sgo-form-panel relative z-10 flex min-h-screen flex-1 items-center justify-center px-5 py-10 sm:px-8">
        <div className="sgo-form-wrap relative w-full max-w-[580px]">
          <div className="sgo-mobile-brand mb-7 flex items-center justify-center gap-3 xl:hidden">
            <SallamMark small />
            <div>
              <div className="text-xl font-extrabold tracking-[0.13em]">SALLAM <span className="text-cyan-300">GO</span></div>
              <div className="mt-1 text-[9px] tracking-[0.4em] text-white/60">{t('brand.tagline')}</div>
            </div>
          </div>

          <div className="sgo-card relative rounded-[34px] border border-cyan-100/30 bg-slate-900/55 px-8 py-9 shadow-[0_30px_100px_rgba(0,0,0,.48),inset_0_1px_0_rgba(255,255,255,.2)] backdrop-blur-2xl sm:px-12 sm:py-12">
            <div className="mb-9 text-center">
              <h2 className="text-[34px] font-semibold tracking-tight text-white sm:text-[38px]">
                {showForgotPassword ? t('auth.title.forgot') : verificationStep === 'email-sent' ? t('auth.title.verify') : showQrLogin ? t('auth.title.qr') : mode === 'login' ? t('auth.title.login') : t('auth.title.register')}
              </h2>
              <p className="mt-3 text-base text-slate-200/85">
                {showForgotPassword ? t('auth.sub.forgot') : verificationStep === 'email-sent'
                  ? t('auth.sub.verify')
                  : showQrLogin
                    ? t('auth.sub.qr')
                    : mode === 'login'
                      ? <>{t('auth.noAccount')} <button onClick={() => { setMode('register'); setShowQrLogin(false) }} className="font-semibold text-violet-300 transition hover:text-cyan-200">{t('auth.signUp')}</button></>
                      : <>{t('auth.haveAccount')} <button onClick={() => setMode('login')} className="font-semibold text-cyan-200 transition hover:text-violet-200">{t('auth.signIn')}</button></>}
              </p>
            </div>

            {showForgotPassword ? (
              <ForgotPassword onBack={() => setShowForgotPassword(false)} />
            ) : verificationStep === 'email-sent' && emailForVerification ? (
              <EmailVerification
                email={emailForVerification}
                onComplete={(code) => { void verifyRegistrationEmail(code) }}
                onBack={() => useAuthStore.setState({ verificationStep: 'none', error: null })}
                isLoading={isLoading}
                error={error}
                title={t('auth.verify.title')}
                description={t('auth.verify.description')}
              />
            ) : mode === 'login' ? showQrLogin ? (
              <DeviceLinkPanel mode="login" onBack={() => setShowQrLogin(false)} />
            ) : (
              <form onSubmit={handleSubmit} className="space-y-5">
                <div>
                  <label htmlFor="sallam-login" className="mb-2 block text-sm font-medium text-white/85">{t('auth.login.label')}</label>
                  <div className="relative">
                    <UserRound className="absolute left-6 top-1/2 -translate-y-1/2 text-white/85" size={24} />
                    <input id="sallam-login" type="text" placeholder={t('auth.login.placeholder')} value={username}
                      onChange={(e) => setUsername(e.target.value)} autoComplete="username" required className={inputClass} />
                  </div>
                </div>
                <div>
                  <label htmlFor="sallam-password" className="mb-2 block text-sm font-medium text-white/85">{t('auth.password')}</label>
                  <div className="relative">
                    <LockKeyhole className="absolute left-6 top-1/2 -translate-y-1/2 text-white/85" size={23} />
                    <input id="sallam-password" type={showPassword ? 'text' : 'password'} placeholder={t('auth.password')}
                      value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password"
                      required className={`${inputClass} pr-16`} />
                    <button type="button" onClick={() => setShowPassword(!showPassword)}
                      aria-label={showPassword ? t('common.hidePassword') : t('common.showPassword')}
                      className="absolute right-4 top-1/2 -translate-y-1/2 rounded-lg p-2 text-white/65 transition hover:bg-white/10 hover:text-white">
                      {showPassword ? <EyeOff size={21} /> : <Eye size={21} />}
                    </button>
                  </div>
                </div>

                {error && <div role="alert" className="rounded-2xl border border-rose-300/25 bg-rose-400/10 px-5 py-4 text-sm leading-5 text-rose-100">{error}</div>}

                <button type="submit" disabled={isLoading}
                  className="sgo-primary-button group mt-3 flex h-[66px] w-full items-center justify-center gap-4 rounded-[19px] border border-cyan-100/50 bg-gradient-to-r from-cyan-400 via-blue-500 to-violet-600 text-xl font-semibold text-white shadow-[0_12px_38px_rgba(70,110,255,.38)] transition duration-200 hover:-translate-y-0.5 active:translate-y-0 disabled:cursor-not-allowed disabled:opacity-60">
                  {isLoading ? <><span className="h-5 w-5 animate-spin rounded-full border-2 border-white/35 border-t-white" />{t('auth.signingIn')}</> : <>{t('auth.signIn')} <ArrowRight size={25} className="transition-transform group-hover:translate-x-1" /></>}
                </button>
                <div className="pt-1 flex flex-col items-center gap-3 text-center">
                  <button type="button" onClick={() => setShowForgotPassword(true)} className="text-base text-white/75 transition hover:text-cyan-200">{t('auth.forgot')}</button>
                  <button type="button" onClick={() => setShowQrLogin(true)} className="text-sm font-semibold text-cyan-200 transition hover:text-violet-200">{t('auth.qrLogin')}</button>
                </div>
                <div className="sgo-auth-divider flex items-center gap-5 pt-4 text-sm text-white/70"><span />{t('auth.or')}<span /></div>
                <div className="flex justify-center">
                  <div className="flex h-14 w-16 items-center justify-center rounded-2xl border border-white/20 bg-white/[0.07] text-white/85 shadow-inner shadow-white/10" title={t('auth.emailHint')}><MailIcon /></div>
                </div>
              </form>
            ) : (
              <RegisterForm onSuccess={() => {}} />
            )}
          </div>
          <p className="mt-7 text-center text-xs leading-5 text-white/65">{t('auth.terms')}</p>
        </div>
      </section>
    </main>
  )
}

function MailIcon() {
  return <span aria-hidden="true" className="text-2xl">✉</span>
}
