import { MessageCircle, Phone, Users, UserRound } from 'lucide-react'
import { useChatStore } from '@/store/chatStore'

const tabs = [
  { id: 'chatList', label: 'Чаты', Icon: MessageCircle },
  { id: 'calls', label: 'Звонки', Icon: Phone },
  { id: 'contacts', label: 'Контакты', Icon: Users },
  { id: 'profile', label: 'Профиль', Icon: UserRound },
] as const

export default function BottomNavigation() {
  const view = useChatStore((state) => state.view)
  const setView = (next: typeof tabs[number]['id']) => {
    if (next === 'profile') {
      useChatStore.getState().openProfile()
      return
    }
    useChatStore.setState({ view: next })
  }
  const active = view === 'chat' ? 'chatList' : view === 'settings' ? 'profile' : view
  return <nav className="sgo-bottom-nav" aria-label="Основная навигация">
    {tabs.map(({ id, label, Icon }) => <button key={id} type="button" onClick={() => setView(id)} className={active === id ? 'is-active' : ''} aria-current={active === id ? 'page' : undefined}>
      <Icon size={19} strokeWidth={1.8}/><span>{label}</span>
    </button>)}
  </nav>
}
