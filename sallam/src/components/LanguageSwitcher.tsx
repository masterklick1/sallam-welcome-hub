import { Globe } from 'lucide-react'
import { LANGUAGES, useT } from '@/lib/i18n'
import { useUserSettingsStore } from '@/store/userSettingsStore'

export default function LanguageSwitcher({ className = '' }: { className?: string }) {
  const language = useUserSettingsStore((state) => state.language)
  const setLanguage = useUserSettingsStore((state) => state.setLanguage)
  const t = useT()

  return (
    <div role="group" aria-label={t('common.language')} className={`sgo-lang ${className}`}>
      <Globe size={15} aria-hidden="true" className="sgo-lang-icon" />
      {LANGUAGES.map((item) => (
        <button
          key={item.code}
          type="button"
          title={item.label}
          aria-label={item.label}
          aria-pressed={language === item.code}
          onClick={() => setLanguage(item.code)}
          className={language === item.code ? 'sgo-lang-item sgo-lang-item-active' : 'sgo-lang-item'}
        >
          {item.short}
        </button>
      ))}
    </div>
  )
}
