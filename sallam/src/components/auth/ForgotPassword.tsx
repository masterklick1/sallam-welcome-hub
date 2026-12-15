import { useState, type FormEvent } from 'react';
import { ArrowLeft, KeyRound, Mail } from 'lucide-react';
import { requestPasswordReset, confirmPasswordReset } from '@/lib/sallam-api';

type Props = { onBack: () => void };
export default function ForgotPassword({ onBack }: Props) {
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [challengeId, setChallengeId] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [step, setStep] = useState<'email' | 'code' | 'done'>('email');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const submitEmail = async (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setError('');
    try {
      const result = await requestPasswordReset(email.trim());
      setChallengeId(result.challengeId);
      setStep('code');
      setNotice('Если аккаунт с таким email существует, код отправлен. Проверьте также папку «Спам».');
    } catch (err) { setError(err instanceof Error ? err.message : 'Не удалось отправить код'); }
    finally { setBusy(false); }
  };
  const submitCode = async (e: FormEvent) => {
    e.preventDefault(); setError('');
    if (password.length < 8) { setError('Новый пароль должен содержать не менее 8 символов.'); return; }
    if (password !== confirm) { setError('Пароли не совпадают.'); return; }
    setBusy(true);
    try {
      await confirmPasswordReset({ email: email.trim(), challengeId, code, password });
      setStep('done');
    } catch (err) { setError(err instanceof Error ? err.message : 'Не удалось изменить пароль'); }
    finally { setBusy(false); }
  };
  const field = 'w-full h-[56px] px-5 rounded-2xl bg-white/[0.07] border border-white/20 text-white placeholder-white/45 outline-none focus:border-cyan-300/80';
  return <div className="space-y-5">
    <button type="button" onClick={onBack} className="flex items-center gap-2 text-sm text-white/70 hover:text-cyan-200"><ArrowLeft size={16}/> Назад ко входу</button>
    <div className="text-center">
      <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl border border-cyan-200/30 bg-cyan-300/10"><KeyRound className="text-cyan-200" size={26}/></div>
      <h3 className="text-2xl font-semibold text-white">{step === 'email' ? 'Восстановление пароля' : step === 'code' ? 'Создайте новый пароль' : 'Пароль изменён'}</h3>
      <p className="mt-2 text-sm text-white/65">{step === 'email' ? 'Укажите email, привязанный к аккаунту SALLAM.' : step === 'code' ? 'Введите код из письма и придумайте новый пароль.' : 'Теперь можно войти с новым паролем. Все прежние сеансы завершены.'}</p>
    </div>
    {step === 'email' && <form onSubmit={submitEmail} className="space-y-4">
      <label className="block text-sm text-white/75">Электронная почта</label>
      <div className="relative"><Mail className="absolute left-4 top-1/2 -translate-y-1/2 text-white/50" size={19}/><input className={field+' pl-12'} type="email" required autoComplete="email" value={email} onChange={e=>setEmail(e.target.value)} placeholder="example@mail.com"/></div>
      <button disabled={busy} className="w-full h-14 rounded-2xl bg-gradient-to-r from-cyan-400 via-blue-500 to-violet-600 font-semibold text-white disabled:opacity-60">{busy ? 'Отправляем…' : 'Отправить код'}</button>
    </form>}
    {step === 'code' && <form onSubmit={submitCode} className="space-y-4">
      <p className="text-sm text-cyan-100/90">{notice}</p>
      <input className={field+' text-center tracking-[0.5em]'} inputMode="numeric" autoComplete="one-time-code" maxLength={6} pattern="[0-9]{6}" required value={code} onChange={e=>setCode(e.target.value.replace(/\D/g,'').slice(0,6))} placeholder="000000"/>
      <input className={field} type="password" autoComplete="new-password" minLength={8} maxLength={128} required value={password} onChange={e=>setPassword(e.target.value)} placeholder="Новый пароль"/>
      <input className={field} type="password" autoComplete="new-password" minLength={8} maxLength={128} required value={confirm} onChange={e=>setConfirm(e.target.value)} placeholder="Повторите новый пароль"/>
      <button disabled={busy || code.length !== 6} className="w-full h-14 rounded-2xl bg-gradient-to-r from-cyan-400 via-blue-500 to-violet-600 font-semibold text-white disabled:opacity-60">{busy ? 'Проверяем…' : 'Изменить пароль'}</button>
    </form>}
    {step === 'done' && <button onClick={onBack} className="w-full h-14 rounded-2xl bg-gradient-to-r from-cyan-400 via-blue-500 to-violet-600 font-semibold text-white">Вернуться ко входу</button>}
    {error && <div role="alert" className="rounded-xl border border-rose-300/25 bg-rose-400/10 p-3 text-sm text-rose-100">{error}</div>}
  </div>;
}
