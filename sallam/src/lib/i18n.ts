import { useCallback } from 'react'
import { useUserSettingsStore, type AppLanguage } from '@/store/userSettingsStore'
import { uz } from './i18n-uz'
import { kk } from './i18n-kk'
import { tg } from './i18n-tg'
import { appDictionaries, type AppKey } from './i18n-app'

/** Languages offered in the switcher; add a dictionary below for each new code. */
export const LANGUAGES: Array<{ code: AppLanguage; short: string; label: string }> = [
  { code: 'ru', short: 'RU', label: 'Русский' },
  { code: 'en', short: 'EN', label: 'English' },
  { code: 'uz', short: 'UZ', label: 'Oʻzbekcha' },
  { code: 'kk', short: 'KZ', label: 'Қазақша' },
  { code: 'tg', short: 'TJ', label: 'Тоҷикӣ' },
]

const ru = {
  'brand.tagline': 'М Е С С Е Н Д Ж Е Р',
  'common.back': 'Назад',
  'common.cancel': 'Отмена',
  'common.ok': 'ОК',
  'common.search': 'Поиск',
  'common.searching': 'Поиск...',
  'common.nothingFound': 'Ничего не найдено',
  'common.language': 'Язык',
  'common.yesterday': 'Вчера',
  'common.today': 'Сегодня',
  'common.showPassword': 'Показать пароль',
  'common.hidePassword': 'Скрыть пароль',

  'auth.feature.fast': 'Быстрый',
  'auth.feature.secure': 'Безопасный',
  'auth.feature.easy': 'Удобный',
  'auth.hero.lead': 'Общение',
  'auth.hero.accent': 'без границ',
  'auth.hero.line1': 'Быстрый, безопасный и удобный',
  'auth.hero.line2': 'мессенджер для работы, учёбы и жизни.',
  'auth.title.login': 'Вход в аккаунт',
  'auth.title.register': 'Создать аккаунт',
  'auth.title.forgot': 'Восстановление доступа',
  'auth.title.verify': 'Подтвердите email',
  'auth.title.qr': 'Вход по QR-коду',
  'auth.sub.forgot': 'Верните доступ к своему аккаунту SALLAM GO.',
  'auth.sub.verify': 'Введите код подтверждения, отправленный на вашу почту.',
  'auth.sub.qr': 'Подтвердите вход с уже подключённого устройства.',
  'auth.noAccount': 'Нет аккаунта?',
  'auth.signUp': 'Зарегистрироваться',
  'auth.haveAccount': 'Уже есть аккаунт?',
  'auth.signIn': 'Войти',
  'auth.signingIn': 'Входим...',
  'auth.login.label': 'Логин',
  'auth.login.placeholder': 'Логин или Sallam-Go номер',
  'auth.password': 'Пароль',
  'auth.forgot': 'Забыли пароль?',
  'auth.qrLogin': 'Войти по QR-коду',
  'auth.or': 'или',
  'auth.emailHint': 'Вход по email или Sallam-Go номеру',
  'auth.terms': 'Продолжая, вы соглашаетесь с правилами использования SALLAM GO',
  'auth.verify.title': 'Подтвердите email SALLAM GO',
  'auth.verify.description': 'Мы отправили шестизначный код на ваш адрес',
  'auth.verify.checking': 'Проверяем код...',
  'auth.verify.noEmail': 'Не получили письмо?',
  'auth.verify.resend': 'Отправить повторно',
  'auth.verify.spam': 'Проверьте также папку «Спам»',
  'auth.verify.digit': 'Цифра {n}',
  'auth.error.login': 'Ошибка входа',
  'auth.error.register': 'Ошибка регистрации',
  'auth.error.noRegistration': 'Сессия регистрации не найдена. Начните регистрацию заново.',
  'auth.error.verify': 'Не удалось подтвердить email',
  'auth.error.network': 'Не удалось связаться с сервером SALLAM GO. Проверьте подключение к интернету.',

  'reg.name': 'Имя профиля',
  'reg.name.placeholder': 'Например, Рустам',
  'reg.username': 'Уникальный username',
  'reg.username.placeholder': 'Например, rustam',
  'reg.username.hint': 'Ваш постоянный адрес для поиска: @username',
  'reg.email': 'Электронная почта',
  'reg.password.placeholder': 'Минимум 8 символов',
  'reg.confirm': 'Повторите пароль',
  'reg.match': 'Пароли совпадают',
  'reg.submit': 'Создать аккаунт',
  'reg.sending': 'Отправляем код...',
  'reg.accept': 'Регистрируясь, вы принимаете',
  'reg.termsLink': 'условия использования',
  'reg.and': 'и',
  'reg.privacyLink': 'политику конфиденциальности',
  'reg.error.name': 'Введите имя, которое будут видеть другие пользователи',
  'reg.error.username': 'Username: 3–32 символа, латинские буквы, цифры или _',
  'reg.error.email': 'Введите корректный email',
  'reg.error.passwordShort': 'Пароль должен быть не менее 8 символов',
  'reg.error.mismatch': 'Пароли не совпадают',

  'reset.back': 'Назад ко входу',
  'reset.title.email': 'Восстановление пароля',
  'reset.title.code': 'Создайте новый пароль',
  'reset.title.done': 'Пароль изменён',
  'reset.sub.email': 'Укажите email, привязанный к аккаунту SALLAM GO.',
  'reset.sub.code': 'Введите код из письма и придумайте новый пароль.',
  'reset.sub.done': 'Теперь можно войти с новым паролем. Все прежние сеансы завершены.',
  'reset.notice': 'Если аккаунт с таким email существует, код отправлен. Проверьте также папку «Спам».',
  'reset.send': 'Отправить код',
  'reset.sending': 'Отправляем…',
  'reset.newPassword': 'Новый пароль',
  'reset.repeat': 'Повторите новый пароль',
  'reset.change': 'Изменить пароль',
  'reset.checking': 'Проверяем…',
  'reset.return': 'Вернуться ко входу',
  'reset.error.send': 'Не удалось отправить код',
  'reset.error.short': 'Новый пароль должен содержать не менее 8 символов.',
  'reset.error.change': 'Не удалось изменить пароль',

  'qr.error.notSallam': 'Это не QR-код подключения SALLAM GO.',
  'qr.error.check': 'Не удалось проверить подтверждение.',
  'qr.error.create': 'Не удалось создать QR-код.',
  'qr.error.format': 'QR-код имеет неверный формат.',
  'qr.error.noScanner': 'Сканирование камерой не поддерживается этим браузером. Вставьте содержимое QR-кода вручную.',
  'qr.error.noCamera': 'Браузер не предоставляет доступ к камере. Вставьте содержимое QR-кода вручную.',
  'qr.error.openCamera': 'Не удалось открыть камеру. Разрешите доступ к камере или вставьте QR-код вручную.',
  'qr.error.approve': 'Не удалось подтвердить подключение.',
  'qr.login.hint': 'Откройте SALLAM GO на телефоне, отсканируйте этот код и подтвердите вход.',
  'qr.expired': 'Срок действия кода истёк',
  'qr.placeholder': 'QR-код появится здесь',
  'qr.validUntil': 'Код действует до {time} · ожидаем подтверждение…',
  'qr.createNew': 'Создайте новый код и повторите попытку.',
  'qr.creating': 'Создаём код…',
  'qr.waiting': 'Ожидаем подтверждение',
  'qr.create': 'Создать QR-код',
  'qr.backToPassword': 'Вернуться ко входу по паролю',
  'qr.approve.title': 'Подтвердить вход на другом устройстве',
  'qr.approve.hint': 'Отсканируйте QR-код на экране нового устройства. Подключение будет подтверждено только после вашего согласия.',
  'qr.approved': 'Подключение подтверждено. Новое устройство завершит вход автоматически.',
  'qr.cameraOn': 'Камера включена — наведите на QR',
  'qr.scan': 'Сканировать QR камерой',
  'qr.paste.label': 'Или вставьте содержимое QR-кода',
  'qr.paste.placeholder': 'Код подключения SALLAM GO',
  'qr.check': 'Проверить код',
  'qr.request': 'Запрос на вход с устройства:',
  'qr.warn': 'Подтверждайте только если сами начали вход на этом устройстве.',
  'qr.approving': 'Подтверждаем…',
  'qr.approve': 'Подтвердить вход',
  'qr.cameraOff': 'Выключить камеру',

  'list.unread': 'Непрочитанных: {n}',
  'list.search.placeholder': 'Поиск людей и чатов',
  'list.search.clear': 'Очистить поиск',
  'list.newChat': 'Новый чат',
  'list.newGroup': 'Создать группу',
  'list.settings': 'Настройки',
  'list.pinned': 'Закреплённые',
  'list.all': 'Все чаты',
  'list.chats': 'Чаты',
  'list.people': 'Люди и группы в SALLAM GO',
  'list.empty': 'Пока нет чатов',
  'list.empty.hint': 'Найдите человека по имени, @логину или номеру SALLAM GO.',
  'list.searchError': 'Поиск временно недоступен: {error}',

  'search.title': 'Новый чат',
  'search.hint': 'Найдите человека по номеру SALLAM GO, логину или имени, а также группу',
  'search.placeholder': 'Номер SALLAM GO, @логин или имя',
  'search.min': 'Введите минимум 2 символа',

  'empty.desktop': 'Выберите чат слева, чтобы открыть переписку. Общайтесь без границ на телефоне и компьютере.',

  'chat.typing': 'печатает...',
  'chat.online': 'в сети',
  'chat.offline': 'не в сети',
  'chat.members': 'Участников: {n}',
  'chat.bot': 'Бот',
  'chat.backToList': 'Назад к списку чатов',
  'chat.updating': 'Данные чата обновляются. Переписка не удалена.',
  'chat.returnToChats': 'Вернуться к чатам',
  'chat.deleteConfirm': 'Удалить чат «{name}»?',
  'chat.delete': 'Удалить чат',
  'chat.search.placeholder': 'Поиск по чату...',
  'chat.found': 'Найдено: {n}',
  'chat.reply': 'Ответить',
  'chat.edit': 'Редактировать',
  'chat.remove': 'Удалить',
  'chat.edited': 'ред.',

  'input.unsupported': 'Поддерживаются изображения и PDF-файлы.',
  'input.sendFailed': 'Не удалось отправить файл.',
  'input.sampleText': 'текст',
  'input.replyTo': 'Ответ: {name}',
  'input.user': 'Пользователь',
  'input.editing': 'Редактирование сообщения',
  'input.bold': 'Жирный (Ctrl+B)',
  'input.italic': 'Курсив (Ctrl+I)',
  'input.strike': 'Зачёркнутый (Ctrl+U)',
  'input.code': 'Код',
  'input.link': 'Ссылка',
  'input.newLine': 'Shift+Enter - новая строка',
  'input.attach': 'Прикрепить фото или PDF',
  'input.pickImage': 'Выбрать изображение',
  'input.placeholder': 'Сообщение...',
  'input.emoji': 'Эмодзи',
  'input.stickers': 'Стикеры',

  'group.new': 'Новая группа',
  'group.name': 'Название группы',
  'group.name.placeholder': 'Например: Семья',
  'group.members': 'Участники ({n})',
  'group.search': 'Поиск по имени, логину, телефону',
  'group.noUsers': 'Пользователи не найдены',
  'group.create': 'Создать группу',
} as const

export type BaseTranslationKey = keyof typeof ru
export type TranslationKey = BaseTranslationKey | AppKey

const en: Record<BaseTranslationKey, string> = {
  'brand.tagline': 'M E S S E N G E R',
  'common.back': 'Back',
  'common.cancel': 'Cancel',
  'common.ok': 'OK',
  'common.search': 'Search',
  'common.searching': 'Searching...',
  'common.nothingFound': 'Nothing found',
  'common.language': 'Language',
  'common.yesterday': 'Yesterday',
  'common.today': 'Today',
  'common.showPassword': 'Show password',
  'common.hidePassword': 'Hide password',

  'auth.feature.fast': 'Fast',
  'auth.feature.secure': 'Secure',
  'auth.feature.easy': 'Simple',
  'auth.hero.lead': 'Messaging',
  'auth.hero.accent': 'without borders',
  'auth.hero.line1': 'A fast, secure and simple messenger',
  'auth.hero.line2': 'for work, study and everyday life.',
  'auth.title.login': 'Sign in',
  'auth.title.register': 'Create account',
  'auth.title.forgot': 'Recover access',
  'auth.title.verify': 'Confirm your email',
  'auth.title.qr': 'Sign in with QR code',
  'auth.sub.forgot': 'Get back into your SALLAM GO account.',
  'auth.sub.verify': 'Enter the confirmation code we sent to your email.',
  'auth.sub.qr': 'Approve the sign-in from a device you already use.',
  'auth.noAccount': 'No account yet?',
  'auth.signUp': 'Sign up',
  'auth.haveAccount': 'Already have an account?',
  'auth.signIn': 'Sign in',
  'auth.signingIn': 'Signing in...',
  'auth.login.label': 'Username',
  'auth.login.placeholder': 'Username or Sallam-Go number',
  'auth.password': 'Password',
  'auth.forgot': 'Forgot password?',
  'auth.qrLogin': 'Sign in with QR code',
  'auth.or': 'or',
  'auth.emailHint': 'Sign in with email or Sallam-Go number',
  'auth.terms': 'By continuing, you agree to the SALLAM GO terms of use',
  'auth.verify.title': 'Confirm your SALLAM GO email',
  'auth.verify.description': 'We sent a six-digit code to your address',
  'auth.verify.checking': 'Checking the code...',
  'auth.verify.noEmail': 'Didn’t get the email?',
  'auth.verify.resend': 'Send again',
  'auth.verify.spam': 'Check your Spam folder too',
  'auth.verify.digit': 'Digit {n}',
  'auth.error.login': 'Couldn’t sign in',
  'auth.error.register': 'Couldn’t sign up',
  'auth.error.noRegistration': 'Sign-up session not found. Please start again.',
  'auth.error.verify': 'Couldn’t confirm the email',
  'auth.error.network': 'Couldn’t reach SALLAM GO. Check your internet connection.',

  'reg.name': 'Profile name',
  'reg.name.placeholder': 'For example, Rustam',
  'reg.username': 'Unique username',
  'reg.username.placeholder': 'For example, rustam',
  'reg.username.hint': 'People can always find you by @username',
  'reg.email': 'Email',
  'reg.password.placeholder': 'At least 8 characters',
  'reg.confirm': 'Repeat password',
  'reg.match': 'Passwords match',
  'reg.submit': 'Create account',
  'reg.sending': 'Sending the code...',
  'reg.accept': 'By signing up, you accept the',
  'reg.termsLink': 'terms of use',
  'reg.and': 'and',
  'reg.privacyLink': 'privacy policy',
  'reg.error.name': 'Enter the name other people will see',
  'reg.error.username': 'Username: 3–32 characters, Latin letters, digits or _',
  'reg.error.email': 'Enter a valid email',
  'reg.error.passwordShort': 'Password must be at least 8 characters',
  'reg.error.mismatch': 'Passwords don’t match',

  'reset.back': 'Back to sign in',
  'reset.title.email': 'Reset password',
  'reset.title.code': 'Create a new password',
  'reset.title.done': 'Password changed',
  'reset.sub.email': 'Enter the email linked to your SALLAM GO account.',
  'reset.sub.code': 'Enter the code from the email and choose a new password.',
  'reset.sub.done': 'You can now sign in with the new password. All other sessions were signed out.',
  'reset.notice': 'If an account with this email exists, the code has been sent. Check your Spam folder too.',
  'reset.send': 'Send code',
  'reset.sending': 'Sending…',
  'reset.newPassword': 'New password',
  'reset.repeat': 'Repeat new password',
  'reset.change': 'Change password',
  'reset.checking': 'Checking…',
  'reset.return': 'Back to sign in',
  'reset.error.send': 'Couldn’t send the code',
  'reset.error.short': 'The new password must be at least 8 characters.',
  'reset.error.change': 'Couldn’t change the password',

  'qr.error.notSallam': 'This is not a SALLAM GO sign-in QR code.',
  'qr.error.check': 'Couldn’t check the approval.',
  'qr.error.create': 'Couldn’t create the QR code.',
  'qr.error.format': 'The QR code has the wrong format.',
  'qr.error.noScanner': 'This browser can’t scan with the camera. Paste the QR code contents instead.',
  'qr.error.noCamera': 'The browser doesn’t give access to the camera. Paste the QR code contents instead.',
  'qr.error.openCamera': 'Couldn’t open the camera. Allow camera access or paste the QR code contents.',
  'qr.error.approve': 'Couldn’t approve the sign-in.',
  'qr.login.hint': 'Open SALLAM GO on your phone, scan this code and approve the sign-in.',
  'qr.expired': 'The code has expired',
  'qr.placeholder': 'The QR code will appear here',
  'qr.validUntil': 'Code valid until {time} · waiting for approval…',
  'qr.createNew': 'Create a new code and try again.',
  'qr.creating': 'Creating the code…',
  'qr.waiting': 'Waiting for approval',
  'qr.create': 'Create QR code',
  'qr.backToPassword': 'Back to password sign-in',
  'qr.approve.title': 'Approve sign-in on another device',
  'qr.approve.hint': 'Scan the QR code shown on the new device. It is connected only after you agree.',
  'qr.approved': 'Sign-in approved. The new device will finish signing in by itself.',
  'qr.cameraOn': 'Camera is on — point it at the QR code',
  'qr.scan': 'Scan QR with camera',
  'qr.paste.label': 'Or paste the QR code contents',
  'qr.paste.placeholder': 'SALLAM GO sign-in code',
  'qr.check': 'Check code',
  'qr.request': 'Sign-in request from device:',
  'qr.warn': 'Approve only if you started this sign-in yourself.',
  'qr.approving': 'Approving…',
  'qr.approve': 'Approve sign-in',
  'qr.cameraOff': 'Turn camera off',

  'list.unread': 'Unread: {n}',
  'list.search.placeholder': 'Search people and chats',
  'list.search.clear': 'Clear search',
  'list.newChat': 'New chat',
  'list.newGroup': 'New group',
  'list.settings': 'Settings',
  'list.pinned': 'Pinned',
  'list.all': 'All chats',
  'list.chats': 'Chats',
  'list.people': 'People and groups on SALLAM GO',
  'list.empty': 'No chats yet',
  'list.empty.hint': 'Find someone by name, @username or SALLAM GO number.',
  'list.searchError': 'Search is temporarily unavailable: {error}',

  'search.title': 'New chat',
  'search.hint': 'Find a person by SALLAM GO number, username or name, or find a group',
  'search.placeholder': 'SALLAM GO number, @username or name',
  'search.min': 'Type at least 2 characters',

  'empty.desktop': 'Pick a chat on the left to open it. Stay in touch on your phone and computer.',

  'chat.typing': 'typing...',
  'chat.online': 'online',
  'chat.offline': 'offline',
  'chat.members': 'Members: {n}',
  'chat.bot': 'Bot',
  'chat.backToList': 'Back to chats',
  'chat.updating': 'This chat is being updated. Your messages are safe.',
  'chat.returnToChats': 'Back to chats',
  'chat.deleteConfirm': 'Delete the chat “{name}”?',
  'chat.delete': 'Delete chat',
  'chat.search.placeholder': 'Search in chat...',
  'chat.found': 'Found: {n}',
  'chat.reply': 'Reply',
  'chat.edit': 'Edit',
  'chat.remove': 'Delete',
  'chat.edited': 'edited',

  'input.unsupported': 'Only images and PDF files are supported.',
  'input.sendFailed': 'Couldn’t send the file.',
  'input.sampleText': 'text',
  'input.replyTo': 'Reply to {name}',
  'input.user': 'User',
  'input.editing': 'Editing message',
  'input.bold': 'Bold (Ctrl+B)',
  'input.italic': 'Italic (Ctrl+I)',
  'input.strike': 'Strikethrough (Ctrl+U)',
  'input.code': 'Code',
  'input.link': 'Link',
  'input.newLine': 'Shift+Enter for a new line',
  'input.attach': 'Attach a photo or PDF',
  'input.pickImage': 'Choose an image',
  'input.placeholder': 'Message...',
  'input.emoji': 'Emoji',
  'input.stickers': 'Stickers',

  'group.new': 'New group',
  'group.name': 'Group name',
  'group.name.placeholder': 'For example: Family',
  'group.members': 'Members ({n})',
  'group.search': 'Search by name, username or phone',
  'group.noUsers': 'No users found',
  'group.create': 'Create group',
}

const dictionaries: Record<AppLanguage, Record<TranslationKey, string>> = {
  ru: { ...ru, ...appDictionaries.ru },
  en: { ...en, ...appDictionaries.en },
  uz: { ...uz, ...appDictionaries.uz },
  kk: { ...kk, ...appDictionaries.kk },
  tg: { ...tg, ...appDictionaries.tg },
}

type Vars = Record<string, string | number>

export function translate(language: AppLanguage, key: TranslationKey, vars?: Vars): string {
  const template = (dictionaries[language] ?? dictionaries.ru)[key] ?? dictionaries.ru[key]
  if (!vars) return template
  return template.replace(/\{(\w+)\}/g, (match, name: string) => (name in vars ? String(vars[name]) : match))
}

/** For stores and helpers outside React. */
export function t(key: TranslationKey, vars?: Vars): string {
  return translate(useUserSettingsStore.getState().language, key, vars)
}

export function useT() {
  const language = useUserSettingsStore((state) => state.language)
  return useCallback((key: TranslationKey, vars?: Vars) => translate(language, key, vars), [language])
}

const LOCALES: Record<AppLanguage, string> = { ru: 'ru-RU', en: 'en-GB', uz: 'uz-Latn-UZ', kk: 'kk-KZ', tg: 'tg-TJ' }

export function localeOf(language: AppLanguage): string {
  return LOCALES[language] ?? 'ru-RU'
}

/** "last seen ..." line under a contact's name, in the chosen language. */
export function formatLastSeen(language: AppLanguage, iso: string, now: Date = new Date()): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return translate(language, 'chat.offline')
  const pad = (value: number) => String(value).padStart(2, '0')
  // Numbers only: browsers lack month names for some of our languages.
  const clock = `${pad(date.getHours())}:${pad(date.getMinutes())}`
  if (date.toDateString() === now.toDateString()) return translate(language, 'chat.lastSeenToday', { time: clock })
  const day = `${pad(date.getDate())}.${pad(date.getMonth() + 1)}`
  return translate(language, 'chat.lastSeen', { time: `${day}, ${clock}` })
}

/**
 * Text for a failed server call: the server sends a code, the app picks the words.
 * The server's own sentence is kept only when it is already in the reader's language.
 */
export function apiErrorText(code: string | undefined, status: number, serverMessage?: string | null, language?: AppLanguage): string {
  const lang = language ?? useUserSettingsStore.getState().language
  if (code === 'INVALID_REFRESH_TOKEN') return translate(lang, 'err.session')
  const detail = serverMessage?.trim()
  if (detail) {
    const cyrillic = /[А-Яа-яЁё]/.test(detail)
    if ((lang === 'ru' && cyrillic) || (lang === 'en' && !cyrillic)) return detail
  }
  const key = `err.${code ?? ''}`
  if (key in dictionaries.ru) return translate(lang, key as TranslationKey)
  return translate(lang, 'err.server', { status })
}
