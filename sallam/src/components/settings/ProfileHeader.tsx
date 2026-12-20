import { Camera } from 'lucide-react'
import { useAuthStore } from '@/store/auth'
import { useT } from '@/lib/i18n'

export default function ProfileHeader() {
  const t = useT()
  const { displayName, username, sallamGoNumber, avatar, userId } = useAuthStore()
  const name = displayName || t('common.user')
  const initials = name.split(' ').map((w) => w[0]).join('').toUpperCase().slice(0, 2)

  return (
    <div className="flex flex-col items-center pt-4 pb-6 px-4">
      <div className="relative mb-4">
        {avatar ? (
          <img src={avatar} alt={name} className="w-24 h-24 rounded-full object-cover shadow-lg" />
        ) : (
          <div className="w-24 h-24 rounded-full bg-gradient-to-br from-brand to-purple-500 flex items-center justify-center text-white text-2xl font-bold shadow-lg shadow-brand/25">
            {initials}
          </div>
        )}
        <button className="absolute bottom-0 right-0 w-8 h-8 rounded-full bg-white dark:bg-surface-dark border-2 border-brand flex items-center justify-center shadow-md" aria-label={t('profile.changePhoto')}>
          <Camera size={14} className="text-brand" />
        </button>
      </div>
      <h2 className="text-[22px] font-bold text-gray-900 dark:text-gray-100 text-center">{name}</h2>
      {username && <p className="text-sm text-brand mt-1">@{username}</p>}
      {sallamGoNumber && (
        <div className="mt-3 rounded-xl border border-brand/20 bg-brand/5 px-4 py-2 text-center">
          <p className="text-[11px] uppercase tracking-wider text-gray-400">{t('profile.yourNumber')}</p>
          <p className="mt-0.5 text-base font-semibold tracking-wide text-gray-800 dark:text-gray-100">{sallamGoNumber}</p>
        </div>
      )}
      {userId && <p className="text-[11px] text-gray-400 dark:text-gray-500 mt-2 font-mono">ID: {userId}</p>}
    </div>
  )
}
