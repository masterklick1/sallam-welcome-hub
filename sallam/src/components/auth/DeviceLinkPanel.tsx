import { useEffect, useRef, useState } from 'react'
import { t as translateNow, useT } from '@/lib/i18n'
import { QRCodeSVG } from 'qrcode.react'
import {
  approveDeviceLink,
  claimLinkedWebDevice,
  requestDeviceLinkChallenge,
  saveSallamSession,
  type DeviceLinkChallenge,
} from '@/lib/sallam-api'
import { ArrowLeft, Camera, CheckCircle2, LoaderCircle, QrCode, RefreshCw, ShieldCheck } from 'lucide-react'

type Props = {
  mode: 'login' | 'approve'
  onBack?: () => void
}

type PairingPayload = {
  challengeId: string
  secret: string
  deviceName: string
}

type BarcodeDetectorLike = {
  detect: (source: HTMLVideoElement) => Promise<Array<{ rawValue: string }>>
}

type BarcodeDetectorConstructor = new (options: { formats: string[] }) => BarcodeDetectorLike

function getInstallationId(): string {
  const key = 'sallam-installation-id'
  let value = localStorage.getItem(key)
  if (!value) {
    value = crypto.randomUUID()
    localStorage.setItem(key, value)
  }
  return value
}

function parsePairingPayload(value: string): PairingPayload {
  const parsed = JSON.parse(value) as Record<string, unknown>
  if (
    parsed.v !== 1 ||
    parsed.type !== 'sallam-device-link' ||
    typeof parsed.challengeId !== 'string' ||
    typeof parsed.secret !== 'string' ||
    typeof parsed.deviceName !== 'string'
  ) {
    throw new Error(translateNow('qr.error.notSallam'))
  }
  return { challengeId: parsed.challengeId, secret: parsed.secret, deviceName: parsed.deviceName }
}

export default function DeviceLinkPanel({ mode, onBack }: Props) {
  const t = useT()
  const [challenge, setChallenge] = useState<DeviceLinkChallenge | null>(null)
  const [creating, setCreating] = useState(false)
  const [status, setStatus] = useState<'idle' | 'waiting' | 'expired' | 'approved'>('idle')
  const [error, setError] = useState('')
  const [pairing, setPairing] = useState<PairingPayload | null>(null)
  const [manualPayload, setManualPayload] = useState('')
  const [cameraBusy, setCameraBusy] = useState(false)
  const [approving, setApproving] = useState(false)
  const [approved, setApproved] = useState(false)
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const scanTimerRef = useRef<number | null>(null)

  const stopCamera = () => {
    if (scanTimerRef.current !== null) {
      window.clearInterval(scanTimerRef.current)
      scanTimerRef.current = null
    }
    streamRef.current?.getTracks().forEach((track) => track.stop())
    streamRef.current = null
    if (videoRef.current) videoRef.current.srcObject = null
    setCameraBusy(false)
  }

  useEffect(() => () => {
    if (scanTimerRef.current !== null) window.clearInterval(scanTimerRef.current)
    streamRef.current?.getTracks().forEach((track) => track.stop())
  }, [])

  useEffect(() => {
    if (mode !== 'login' || !challenge || status !== 'waiting') return
    let active = true
    let checking = false
    let stopped = false

    const checkApproval = async () => {
      if (!active || checking || stopped) return
      if (Date.now() >= new Date(challenge.expiresAt).getTime()) {
        stopped = true
        setStatus('expired')
        return
      }
      checking = true
      try {
        const result = await claimLinkedWebDevice({
          challengeId: challenge.challengeId,
          secret: challenge.secret,
          installationId: getInstallationId(),
          deviceName: challenge.deviceName,
        })
        if (!active) return
        if ('accessToken' in result) {
          stopped = true
          saveSallamSession(result)
          setStatus('approved')
          window.location.reload()
        }
      } catch (caught) {
        if (!active) return
        stopped = true
        setError(caught instanceof Error ? caught.message : t('qr.error.check'))
      } finally {
        checking = false
      }
    }

    void checkApproval()
    const timer = window.setInterval(() => { void checkApproval() }, 1800)
    return () => {
      active = false
      window.clearInterval(timer)
    }
  }, [mode, challenge, status])

  const createChallenge = async () => {
    setCreating(true)
    setError('')
    setStatus('idle')
    setChallenge(null)
    try {
      const name = typeof navigator !== 'undefined' ? navigator.userAgent.slice(0, 110) : 'SALLAM GO Web'
      const result = await requestDeviceLinkChallenge(name || 'SALLAM GO Web')
      setChallenge(result)
      setStatus('waiting')
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t('qr.error.create'))
    } finally {
      setCreating(false)
    }
  }

  const acceptManualPayload = () => {
    setError('')
    try {
      setPairing(parsePairingPayload(manualPayload.trim()))
      stopCamera()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t('qr.error.format'))
    }
  }

  const startCamera = async () => {
    setError('')
    const Detector = (window as unknown as { BarcodeDetector?: BarcodeDetectorConstructor }).BarcodeDetector
    if (!Detector) {
      setError(t('qr.error.noScanner'))
      return
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      setError(t('qr.error.noCamera'))
      return
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false })
      streamRef.current = stream
      if (videoRef.current) {
        videoRef.current.srcObject = stream
        await videoRef.current.play()
      }
      const detector = new Detector({ formats: ['qr_code'] })
      setCameraBusy(true)
      let scanning = false
      scanTimerRef.current = window.setInterval(async () => {
        const video = videoRef.current
        if (!video || video.readyState < 2 || scanning) return
        scanning = true
        try {
          const codes = await detector.detect(video)
          if (codes[0]?.rawValue) {
            setManualPayload(codes[0].rawValue)
            setPairing(parsePairingPayload(codes[0].rawValue))
            stopCamera()
          }
        } catch {
          // Ignore individual camera frames; keep scanning.
        } finally {
          scanning = false
        }
      }, 350)
    } catch {
      stopCamera()
      setError(t('qr.error.openCamera'))
    }
  }

  const confirmPairing = async () => {
    if (!pairing) return
    setApproving(true)
    setError('')
    try {
      await approveDeviceLink({ challengeId: pairing.challengeId, secret: pairing.secret })
      setApproved(true)
      setPairing(null)
      setManualPayload('')
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t('qr.error.approve'))
    } finally {
      setApproving(false)
    }
  }

  if (mode === 'login') {
    return (
      <div className="space-y-5 text-center">
        <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl border border-cyan-200/30 bg-cyan-300/10 text-cyan-200">
          <QrCode size={28} />
        </div>
        <div>
          <h3 className="text-xl font-semibold text-white">{t('auth.title.qr')}</h3>
          <p className="mt-2 text-sm leading-6 text-slate-200/75">{t('qr.login.hint')}</p>
        </div>
        {challenge && status === 'waiting' ? (
          <div className="mx-auto w-fit rounded-3xl bg-white p-4 shadow-2xl">
            <QRCodeSVG value={challenge.qrPayload} size={224} level="M" />
          </div>
        ) : (
          <div className="mx-auto flex h-[256px] w-[256px] flex-col items-center justify-center rounded-3xl border border-white/15 bg-white/[0.06] text-white/60">
            {status === 'approved' ? <CheckCircle2 size={42} className="text-emerald-300" /> : <QrCode size={42} />}
            <span className="mt-3 text-sm">{status === 'expired' ? t('qr.expired') : t('qr.placeholder')}</span>
          </div>
        )}
        {status === 'waiting' && challenge && (
          <p className="text-xs text-cyan-100/80">{t('qr.validUntil', { time: new Date(challenge.expiresAt).toLocaleTimeString() })}</p>
        )}
        {status === 'expired' && <p className="text-sm text-amber-200">{t('qr.createNew')}</p>}
        {error && <p role="alert" className="rounded-xl border border-rose-300/20 bg-rose-400/10 px-4 py-3 text-sm text-rose-100">{error}</p>}
        <button type="button" onClick={() => void createChallenge()} disabled={creating || status === 'waiting'}
          className="flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-cyan-400 to-violet-600 font-semibold text-white shadow-lg disabled:opacity-60">
          {creating ? <LoaderCircle size={18} className="animate-spin" /> : <RefreshCw size={18} />}
          {creating ? t('qr.creating') : challenge && status === 'waiting' ? t('qr.waiting') : t('qr.create')}
        </button>
        <button type="button" onClick={onBack} className="w-full py-2 text-sm text-white/70 transition hover:text-white">
          <span className="inline-flex items-center gap-2"><ArrowLeft size={16} /> {t('qr.backToPassword')}</span>
        </button>
      </div>
    )
  }

  return (
    <div className="space-y-4 rounded-2xl border border-black/10 bg-white/80 p-4 text-gray-900 shadow-sm dark:border-white/10 dark:bg-white/[0.04] dark:text-white">
      <div className="flex items-start gap-3">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-cyan-300/10 text-cyan-200"><ShieldCheck size={21} /></div>
        <div>
          <h3 className="font-semibold text-gray-900 dark:text-white">{t('qr.approve.title')}</h3>
          <p className="mt-1 text-sm leading-5 text-gray-600 dark:text-white/65">{t('qr.approve.hint')}</p>
        </div>
      </div>
      {approved ? (
        <div className="flex items-center gap-3 rounded-xl border border-emerald-300/20 bg-emerald-400/10 p-4 text-sm text-emerald-100">
          <CheckCircle2 size={21} /> {t('qr.approved')}
        </div>
      ) : (
        <>
          <button type="button" onClick={() => void startCamera()} disabled={cameraBusy || Boolean(pairing)}
            className="flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-cyan-500/15 font-semibold text-cyan-800 hover:bg-cyan-500/25 disabled:opacity-50 dark:text-cyan-100">
            <Camera size={18} /> {cameraBusy ? t('qr.cameraOn') : t('qr.scan')}
          </button>
          <div className="overflow-hidden rounded-xl bg-black" style={{ display: cameraBusy ? "block" : "none" }}><video ref={videoRef} autoPlay playsInline muted className="max-h-64 w-full object-contain" /></div>
          <div className="space-y-2">
            <label className="block text-xs font-medium text-gray-600 dark:text-white/65" htmlFor="sallam-device-link-payload">{t('qr.paste.label')}</label>
            <textarea id="sallam-device-link-payload" value={manualPayload} onChange={(event) => setManualPayload(event.target.value)}
              rows={3} placeholder={t('qr.paste.placeholder')} className="w-full resize-none rounded-xl border border-black/10 bg-white px-3 py-2 text-xs text-gray-900 outline-none focus:border-cyan-300/60 dark:border-white/15 dark:bg-slate-950/50 dark:text-white" />
            <button type="button" onClick={acceptManualPayload} disabled={!manualPayload.trim() || Boolean(pairing)}
              className="w-full rounded-xl border border-black/10 px-4 py-2.5 text-sm font-medium text-gray-700 disabled:opacity-40 dark:border-white/15 dark:text-white/85">{t('qr.check')}</button>
          </div>
          {pairing && (
            <div className="space-y-3 rounded-xl border border-cyan-200/20 bg-cyan-300/10 p-4">
              <p className="text-sm text-gray-700 dark:text-white">{t('qr.request')}</p>
              <p className="font-semibold text-cyan-800 dark:text-cyan-100">{pairing.deviceName}</p>
              <p className="text-xs text-gray-600 dark:text-white/60">{t('qr.warn')}</p>
              <button type="button" onClick={() => void confirmPairing()} disabled={approving}
                className="flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-cyan-400 to-violet-600 font-semibold text-white disabled:opacity-60">
                {approving ? <LoaderCircle size={18} className="animate-spin" /> : <ShieldCheck size={18} />}
                {approving ? t('qr.approving') : t('qr.approve')}
              </button>
            </div>
          )}
        </>
      )}
      {error && <p role="alert" className="rounded-xl border border-rose-300/20 bg-rose-400/10 px-3 py-2 text-sm text-rose-100">{error}</p>}
      {cameraBusy && <button type="button" onClick={stopCamera} className="w-full py-1 text-xs text-gray-500 dark:text-white/60">{t('qr.cameraOff')}</button>}
    </div>
  )
}
