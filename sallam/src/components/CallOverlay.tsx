import { useEffect, useRef, useState } from 'react'
import { Camera, CameraOff, Mic, MicOff, Phone, PhoneOff, PictureInPicture2, Sparkles, X } from 'lucide-react'
import { sallamCallManager, type SallamCallViewState } from '@/lib/sallam-call-manager'
import { useT } from '@/lib/i18n'

function formatCallDuration(connectedAt?: number): string {
  const seconds = connectedAt ? Math.max(0, Math.floor((Date.now() - connectedAt) / 1000)) : 0
  return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`
}

export default function CallOverlay() {
  const t = useT()
  const [call, setCall] = useState<SallamCallViewState>(() => sallamCallManager.getState())
  const [beautyEnabled, setBeautyEnabled] = useState(true)
  const localVideo = useRef<HTMLVideoElement>(null)
  const remoteVideo = useRef<HTMLVideoElement>(null)
  const remoteAudio = useRef<HTMLAudioElement>(null)

  useEffect(() => sallamCallManager.subscribe(setCall), [])
  const [, setClock] = useState(0)
  useEffect(() => {
    if (call.status !== 'active') return
    const timer = window.setInterval(() => setClock((value) => value + 1), 1000)
    return () => window.clearInterval(timer)
  }, [call.status, call.connectedAt])
  useEffect(() => {
    if (localVideo.current) localVideo.current.srcObject = call.localStream || null
    if (remoteVideo.current) remoteVideo.current.srcObject = call.remoteStream || null
    if (remoteAudio.current) remoteAudio.current.srcObject = call.remoteStream || null
  }, [call.localStream, call.remoteStream, call.mediaType])

  if (call.status === 'idle') {
    if (!call.error) return null
    return (
      <div className="fixed bottom-5 left-1/2 z-[100] w-[min(92vw,420px)] -translate-x-1/2 rounded-2xl border border-red-400/30 bg-white px-4 py-3 text-sm text-gray-800 shadow-2xl dark:bg-gray-900 dark:text-gray-100">
        <div className="flex items-center gap-3">
          <span className="min-w-0 flex-1">{call.error}</span>
          <button type="button" onClick={() => sallamCallManager.clearError()} aria-label={t("call.close")} className="rounded-full p-1 hover:bg-black/5 dark:hover:bg-white/10"><X size={17} /></button>
        </div>
      </div>
    )
  }

  const incoming = call.status === 'incoming'
  const active = call.status === 'active'
  const title = incoming ? t('call.incoming') : call.status === 'ringing' ? t('call.ringing') : active ? formatCallDuration(call.connectedAt) : t('call.connecting')

  return (
    <div className={`sgo-call-overlay sgo-call-overlay--${call.status} fixed inset-0 z-[100] flex items-center justify-center p-3 backdrop-blur-xl`}>
      <section className="sgo-call-panel relative flex h-[min(760px,94dvh)] w-full max-w-xl flex-col overflow-hidden rounded-[2rem] border border-white/10 text-white shadow-2xl">
        {call.mediaType === 'video' && call.remoteStream && (
          <video ref={remoteVideo} autoPlay playsInline className="sgo-call-remote-video absolute inset-0 h-full w-full -scale-x-100 bg-black object-cover" />
        )}
        {call.mediaType === 'video' && call.localStream && (
          <video ref={localVideo} autoPlay muted playsInline className={`sgo-call-local-video absolute right-4 top-4 z-10 h-28 w-20 rounded-2xl border border-white/20 bg-black object-cover shadow-xl sm:h-40 sm:w-28 ${beautyEnabled ? '[filter:brightness(1.03)_contrast(1.02)_saturate(1.04)]' : ''} ${call.localFacingMode === 'environment' ? '' : '-scale-x-100'}`} />
        )}
        {call.mediaType !== 'video' && (
          <>
            <audio ref={remoteAudio} autoPlay />
            <div className="sgo-call-audio-backdrop absolute inset-0" />
          </>
        )}
        {call.mediaType === 'video' && (
          <div className="sgo-call-info sgo-call-info--video absolute left-4 top-4 z-20 max-w-[min(62%,280px)] text-left">
            <h2 className="text-base font-semibold">{call.peerName || t('call.contact')}</h2>
            <p className="mt-1 text-xs text-white/65">{title}{' · '}{t('call.video')}</p>
          </div>
        )}
        <div className="relative z-10 flex flex-1 flex-col items-center justify-center px-6 text-center">
          {call.mediaType !== 'video' && (
            <>
              <div className="sgo-call-avatar mb-6 flex h-28 w-28 items-center justify-center rounded-full border border-cyan-300/20 text-4xl font-semibold"><span className="sgo-call-avatar-ring sgo-call-avatar-ring--one" aria-hidden="true" /><span className="sgo-call-avatar-ring sgo-call-avatar-ring--two" aria-hidden="true" />
                {(call.peerName || 'S').trim().charAt(0).toUpperCase()}
              </div>
              <div className="sgo-call-info">
                <h2 className="text-2xl font-semibold">{call.peerName || t('call.contact')}</h2>
                <p className="mt-2 text-sm text-white/65">{title}{' · '}{t('call.audio')}</p>
              </div>
            </>
          )}
        </div>
        <div className="sgo-call-controls relative z-10 flex items-center justify-center gap-3 border-t px-4 py-5">
          {incoming ? (
            <>
              <button type="button" onClick={() => { void sallamCallManager.rejectIncoming() }} className="sgo-call-button sgo-call-button--danger flex h-14 w-14 items-center justify-center rounded-full text-white shadow-lg" aria-label={t("call.reject")}><PhoneOff size={23} /></button>
              <button type="button" onClick={() => { void sallamCallManager.acceptIncoming().catch(() => undefined) }} className="sgo-call-button sgo-call-button--accept flex h-14 w-14 items-center justify-center rounded-full text-white shadow-lg" aria-label={t("call.accept")}><Phone size={23} /></button>
            </>
          ) : (
            <>
              {(active || call.status === 'connecting' || call.status === 'ringing') && (
                <button type="button" onClick={() => sallamCallManager.toggleMute()} className="sgo-call-button flex h-12 w-12 items-center justify-center rounded-full" aria-label={call.muted ? t('call.unmute') : t('call.mute')}>
                  {call.muted ? <MicOff size={20} /> : <Mic size={20} />}
                </button>
              )}
              {call.mediaType === 'video' && (active || call.status === 'connecting') && (
                <button type="button" onClick={() => sallamCallManager.toggleCamera()} className="sgo-call-button flex h-12 w-12 items-center justify-center rounded-full" aria-label={call.cameraEnabled ? t('call.cameraOn') : t('call.cameraOff')}>
                  {call.cameraEnabled ? <Camera size={20} /> : <CameraOff size={20} />}
                </button>
              )}
              {call.mediaType === 'video' && active && (
                <button
                  type="button"
                  onClick={() => setBeautyEnabled((enabled) => !enabled)}
                  aria-label="Эффект красоты"
                  aria-pressed={beautyEnabled}
                  title={beautyEnabled ? 'Эффект красоты включён' : 'Включить эффект красоты'}
                  className={`sgo-call-button flex h-12 w-12 items-center justify-center rounded-full border transition-colors ${beautyEnabled ? 'border-cyan-300/40 bg-cyan-400/20 text-cyan-100' : 'border-white/10 bg-white/10 text-white hover:bg-white/20'}`}
                >
                  <Sparkles size={20} />
                </button>
              )}
              {call.mediaType === 'video' && active && call.remoteStream && document.pictureInPictureEnabled && (
                <button
                  type="button"
                  onClick={() => { void remoteVideo.current?.requestPictureInPicture().catch((error) => console.warn('SALLAM PiP is unavailable:', error)) }}
                  className="sgo-call-button flex h-12 w-12 items-center justify-center rounded-full"
                  aria-label={t('call.pictureInPicture')}
                  title={t('call.pictureInPicture')}
                >
                  <PictureInPicture2 size={20} />
                </button>
              )}
              <button type="button" onClick={() => { void ((call.status === 'outgoing' || call.status === 'connecting' || call.status === 'ringing') ? sallamCallManager.cancelOutgoing() : sallamCallManager.endCall()) }} className="sgo-call-button sgo-call-button--danger flex h-14 w-14 items-center justify-center rounded-full text-white shadow-lg" aria-label={(call.status === 'outgoing' || call.status === 'connecting' || call.status === 'ringing') ? t('call.cancel') : t('call.end')}><PhoneOff size={23} /></button>
            </>
          )}
        </div>
      </section>
    </div>
  )
}
