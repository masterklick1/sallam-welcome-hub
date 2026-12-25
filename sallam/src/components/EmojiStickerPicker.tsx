import { useChatStore } from '@/store/chatStore'
import { useT } from '@/lib/i18n'
import { X } from 'lucide-react'
import { isSallamStickerImage } from '@/lib/sallam-sticker'

const COMMON_EMOJIS: string[][] = [
  ['🥹', '😊', '😁', '🤩', '😎', '🥳'],
  ['😂', '🤣', '😉', '😇', '🙃', '🤗'],
  ['🫶', '❤️', '💙', '💜', '✨', '🌈'],
  ['🔥', '⚡', '💯', '🚀', '🎯', '🏆'],
  ['👍', '👏', '🙌', '🤝', '🙏', '👌'],
  ['🤔', '😮', '😢', '😤', '😴', '🤯'],
  ['🎉', '🎁', '🎨', '🎵', '📷', '🍕'],
  ['🐱', '🦊', '🐼', '🦄', '🐧', '🕊️'],
]

export default function EmojiStickerPicker({ onSelectEmoji }: { onSelectEmoji?: (emoji: string) => void }) {
  const {
    activeChatId,
    chats,
    showEmojiPicker,
    showStickerPicker,
    stickerPacks,
    selectedStickerPack,
    sendMessage,
    setShowEmojiPicker,
    setShowStickerPicker,
    setSelectedStickerPack,
    emojiStyle,
  } = useChatStore()
  const t = useT()
  const activeChat = chats.find((chat) => chat.id === activeChatId)
  const stickersAllowed = activeChat?.encryptionMode !== 'E2EE'

  if (!showEmojiPicker && (!showStickerPicker || !stickersAllowed)) return null

  const handleEmojiSelect = (emoji: string) => {
    if (onSelectEmoji) onSelectEmoji(emoji)
    else void sendMessage(emoji)
    setShowEmojiPicker(false)
  }

  const handleStickerSelect = (stickerUrl: string) => {
    sendMessage('', undefined, stickerUrl)
    setShowStickerPicker(false)
  }

  const activePack = stickerPacks.find((p) => p.id === selectedStickerPack) || stickerPacks[0]

  return (
    <div className="glass-strong dark:glass-strong-dark border-t border-gray-200/50 dark:border-gray-700/30 animate-slide-up">
      {/* Header */}
      <div className="flex items-center justify-between px-4 py-2 border-b border-gray-200/50 dark:border-gray-700/30">
        <div className="flex items-center gap-2">
          <button
            onClick={() => setShowEmojiPicker(true)}
            className={`px-3 py-1.5 rounded-full text-[13px] font-semibold transition-all ${
              showEmojiPicker
                ? 'bg-brand text-white'
                : 'bg-white/60 dark:bg-surface-variant-dark/60 text-gray-600 dark:text-gray-300'
            }`}
          >
            {t('input.emoji')}
          </button>
          <button
            onClick={() => setShowStickerPicker(true)}
            disabled={!stickersAllowed}
            title={!stickersAllowed ? 'Стикеры доступны только в обычных чатах' : undefined}
            className={`px-3 py-1.5 rounded-full text-[13px] font-semibold transition-all disabled:cursor-not-allowed disabled:opacity-40 ${
              showStickerPicker
                ? 'bg-brand text-white'
                : 'bg-white/60 dark:bg-surface-variant-dark/60 text-gray-600 dark:text-gray-300'
            }`}
          >
            {t('input.stickers')}
          </button>
        </div>
        <button
          onClick={() => {
            setShowEmojiPicker(false)
            setShowStickerPicker(false)
          }}
          className="w-8 h-8 rounded-full flex items-center justify-center hover:bg-black/10 dark:hover:bg-white/10 transition-all"
        >
          <X size={18} className="text-gray-500" />
        </button>
      </div>

      {/* Content */}
      <div className="h-[220px] md:h-[240px] overflow-y-auto p-3">
        {showEmojiPicker && (
          <div className="grid grid-cols-6 gap-2">
            {COMMON_EMOJIS.flat().map((emoji) => (
              <button
                key={emoji}
                onClick={() => handleEmojiSelect(emoji)}
                className={`w-full h-12 flex items-center justify-center rounded-xl transition-all duration-200 active:scale-95 ${
                  emojiStyle === 'classic'
                    ? 'text-[34px] bg-white/65 dark:bg-surface-variant-dark/55 hover:bg-white dark:hover:bg-surface-dark hover:scale-110'
                    : 'text-[30px] bg-transparent hover:bg-black/5 dark:hover:bg-white/8 hover:scale-105'
                }`}
              >
                {emoji}
              </button>
            ))}
          </div>
        )}

        {showStickerPicker && stickersAllowed && (
          <div>
            {/* Pack tabs */}
            <div className="flex gap-2 mb-3 overflow-x-auto pb-1">
              {stickerPacks.map((pack) => (
                <button
                  key={pack.id}
                  onClick={() => setSelectedStickerPack(pack.id)}
                  className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[13px] font-medium whitespace-nowrap transition-all duration-200 ${
                    activePack?.id === pack.id
                      ? 'bg-brand text-white'
                      : 'bg-white/60 dark:bg-surface-variant-dark/60 text-gray-600 dark:text-gray-300'
                  }`}
                >
                  {isSallamStickerImage(pack.coverUrl) ? (
                    <span className="relative inline-flex h-6 w-6 items-center justify-center">
                      <img
                        src={pack.coverUrl}
                        alt=""
                        className="h-6 w-6 object-contain"
                        loading="lazy"
                        onError={(event) => {
                          event.currentTarget.style.display = 'none'
                          event.currentTarget.nextElementSibling?.classList.remove('hidden')
                        }}
                      />
                      <span className="hidden text-lg leading-none">{pack.stickers[0]?.emoji || '✨'}</span>
                    </span>
                  ) : <span>{pack.coverUrl}</span>}
                  <span>{pack.name}</span>
                </button>
              ))}
            </div>

            {/* Stickers grid */}
            <div className="grid [grid-template-columns:repeat(auto-fill,minmax(64px,64px))] justify-center gap-2.5">
              {activePack?.stickers.map((sticker) => (
                <button
                  key={sticker.id}
                  onClick={() => handleStickerSelect(sticker.url)}
                  className="w-16 h-16 flex items-center justify-center text-[34px] hover:bg-black/5 dark:hover:bg-white/5 rounded-xl transition-all duration-200 hover:scale-105 active:scale-95"
                >
                  {isSallamStickerImage(sticker.url) ? (
                    <span className="relative inline-flex h-14 w-14 items-center justify-center">
                      <img
                        src={sticker.url}
                        alt={sticker.emoji}
                        loading="lazy"
                        className="h-14 w-14 object-contain"
                        draggable={false}
                        onError={(event) => {
                          event.currentTarget.style.display = 'none'
                          event.currentTarget.nextElementSibling?.classList.remove('hidden')
                        }}
                      />
                      <span className="hidden text-[34px] leading-none">{sticker.emoji}</span>
                    </span>
                  ) : (
                    sticker.emoji
                  )}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
