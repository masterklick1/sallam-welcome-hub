import { useEffect, useRef, useState } from 'react'
import { Pause, Play } from 'lucide-react'
import { downloadSallamAttachment, readSallamSession } from '@/lib/sallam-api'
import { acquireMediaObjectUrl, releaseMediaObjectUrl } from '@/lib/media-url-cache'
import { useT } from '@/lib/i18n'

const BARS = 28
const SPEEDS = [1, 1.5, 2] as const
const FLAT = Array.from({ length: BARS }, (_, index) => 0.25 + 0.2 * Math.abs(Math.sin(index * 1.7)))

export function formatVoiceTime(seconds: number): string {
  const safe = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0
  return `${Math.floor(safe / 60)}:${String(safe % 60).padStart(2, '0')}`
}

/** Loudness per bar and the real length; recorded files often carry no length of their own. */
async function analyse(blob: Blob): Promise<{ peaks: number[]; duration: number } | null> {
  const Context = window.AudioContext
    || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (!Context) return null
  const context = new Context()
  try {
    const buffer = await context.decodeAudioData(await blob.arrayBuffer())
    const samples = buffer.getChannelData(0)
    const size = Math.max(1, Math.floor(samples.length / BARS))
    const stride = Math.max(1, Math.floor(size / 200))
    const peaks = Array.from({ length: BARS }, (_, bar) => {
      let top = 0
      const end = Math.min(samples.length, (bar + 1) * size)
      for (let index = bar * size; index < end; index += stride) top = Math.max(top, Math.abs(samples[index] ?? 0))
      return top
    })
    const loudest = Math.max(...peaks, 0.01)
    return { peaks: peaks.map((peak) => Math.max(0.12, peak / loudest)), duration: buffer.duration }
  } catch {
    return null
  } finally {
    void context.close().catch(() => undefined)
  }
}

export default function VoicePlayer({ attachmentId, directUrl, isOwn }: { attachmentId?: string; directUrl?: string; isOwn: boolean }) {
  const t = useT()
  const audioRef = useRef<HTMLAudioElement>(null)
  const [url, setUrl] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  const [peaks, setPeaks] = useState<number[]>(FLAT)
  const [duration, setDuration] = useState(0)
  const [position, setPosition] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [speedIndex, setSpeedIndex] = useState(0)

  useEffect(() => {
    let cancelled = false
    let objectUrlKey: string | null = null
    setFailed(false)
    setUrl(directUrl || null)
    void (async () => {
      try {
        const blob = directUrl
          ? await fetch(directUrl).then((response) => {
              if (!response.ok) throw new Error('Local voice preview is unavailable')
              return response.blob()
            })
          : attachmentId ? await downloadSallamAttachment(attachmentId) : null
        if (!blob || cancelled) return
        if (!directUrl && attachmentId) {
          objectUrlKey = `voice:${readSallamSession()?.userId || 'anonymous'}:${attachmentId}`
          setUrl(acquireMediaObjectUrl(objectUrlKey, blob))
        }
        const analysed = await analyse(blob)
        if (cancelled || !analysed) return
        setPeaks(analysed.peaks)
        setDuration(analysed.duration)
      } catch (error) {
        console.error('SALLAM voice message download failed:', error)
        if (!cancelled) setFailed(true)
      }
    })()
    return () => {
      cancelled = true
      if (objectUrlKey) releaseMediaObjectUrl(objectUrlKey)
    }
  }, [attachmentId, directUrl])

  const speed = SPEEDS[speedIndex] ?? 1
  useEffect(() => {
    if (audioRef.current) audioRef.current.playbackRate = speed
  }, [speed, url])

  const toggle = () => {
    const audio = audioRef.current
    if (!audio || !url) return
    if (audio.paused) {
      // Only one voice message plays at a time.
      document.querySelectorAll('audio[data-sallam-voice]').forEach((other) => {
        if (other !== audio) (other as HTMLAudioElement).pause()
      })
      audio.playbackRate = speed
      void audio.play().catch(() => setFailed(true))
    } else {
      audio.pause()
    }
  }

  const seek = (event: React.MouseEvent<HTMLDivElement>) => {
    const audio = audioRef.current
    if (!audio || !duration) return
    const box = event.currentTarget.getBoundingClientRect()
    const share = Math.min(1, Math.max(0, (event.clientX - box.left) / box.width))
    audio.currentTime = share * duration
    setPosition(audio.currentTime)
  }

  const progress = duration > 0 ? Math.min(1, position / duration) : 0
  const idle = isOwn ? 'bg-brand/30' : 'bg-gray-300 dark:bg-gray-600'

  return (
    <div className="sgo-voice-player mb-1 flex w-[250px] max-w-full items-center gap-2.5" onClick={(event) => event.stopPropagation()}>
      <button
        type="button"
        onClick={toggle}
        disabled={!url || failed}
        aria-label={playing ? t('voice.pause') : t('voice.play')}
        className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-brand text-white shadow-md shadow-brand/25 transition-transform active:scale-95 disabled:opacity-50"
      >
        {playing ? <Pause size={18} /> : <Play size={18} className="ml-0.5" />}
      </button>
      <div className="min-w-0 flex-1">
        <div className="flex h-7 cursor-pointer items-center gap-[2px] overflow-hidden" onClick={seek} role="presentation">
          {peaks.map((peak, index) => (
            <span
              key={index}
              className={`w-[3px] shrink-0 rounded-full ${index / BARS < progress ? 'bg-brand' : idle}`}
              style={{ height: `${Math.round(peak * 100)}%` }}
            />
          ))}
        </div>
        <p className="mt-0.5 text-[11px] tabular-nums text-gray-500 dark:text-gray-400">
          {failed ? t('voice.failed') : formatVoiceTime(playing || position > 0 ? position : duration)}
        </p>
      </div>
      <button
        type="button"
        onClick={() => setSpeedIndex((current) => (current + 1) % SPEEDS.length)}
        aria-label={t('voice.speed', { speed })}
        className="h-7 min-w-[38px] shrink-0 rounded-full bg-black/5 px-2 text-[11px] font-semibold text-gray-700 dark:bg-white/10 dark:text-gray-200"
      >
        {speed}x
      </button>
      {url && (
        <audio
          ref={audioRef}
          src={url}
          data-sallam-voice
          preload="metadata"
          className="hidden"
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onTimeUpdate={(event) => setPosition(event.currentTarget.currentTime)}
          onEnded={() => { setPlaying(false); setPosition(0) }}
        />
      )}
    </div>
  )
}
