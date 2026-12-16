import { useEffect, useRef, useState } from 'react'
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
    throw new Error('Это не QR-код подключения SALLAM.')
  }
  return { challengeId: parsed.challengeId, secret: parsed.secret, deviceName: parsed.deviceName }
}

export default function DeviceLinkPanel({ mode, onBack }: Props) {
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
        setError(caught instanceof Error ? caught.message : 'Не удалось проверить подтверждение.')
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
      setError(caught instanceof Error ? caught.message : 'Не удалось создать QR-код.')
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
      setError(caught instanceof Error ? caught.message : 'QR-код имеет неверный формат.')
    }
  }

  const startCamera = async () => {
    setError('')
    const Detector = (window as unknown as { BarcodeDetector?: BarcodeDetectorConstructor }).BarcodeDetector
    if (!Detector) {
      setError('Сканирование камерой не поддерживается этим браузером. Вставьте содержимое QR-кода вручную.')
      return
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      setError('Браузер не предоставляет доступ к камере. Вставьте содержимое QR-кода вручную.')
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
      setError('Не удалось открыть камеру. Разрешите доступ к камере или вставьте QR-код вручную.')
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
      setError(caught instanceof Error ? caught.message : 'Не удалось подтвердить подключение.')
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
          <h3 className="text-xl font-semibold text-white">Вход по QR-коду</h3>
          <p className="mt-2 text-sm leading-6 text-slate-200/75">Откройте SALLAM на телефоне, отсканируйте этот код и подтвердите вход.</p>
        </div>
        {challenge && status === 'waiting' ? (
          <div className="mx-auto w-fit rounded-3xl bg-white p-4 shadow-2xl">
            <QRCodeSVG value={challenge.qrPayload} size={224} level="M" />
          </div>
        ) : (
          <div className="mx-auto flex h-[256px] w-[256px] flex-col items-center justify-center rounded-3xl border border-white/15 bg-white/[0.06] text-white/60">
            {status === 'approved' ? <CheckCircle2 size={42} className="text-emerald-300" /> : <QrCode size={42} />}
            <span className="mt-3 text-sm">{status === 'expired' ? 'Срок действия кода истёк' : 'QR-код появится здесь'}</span>
          </div>
        )}
        {status === 'waiting' && challenge && (
          <p className="text-xs text-cyan-100/80">Код действует до {new Date(challenge.expiresAt).toLocaleTimeString()} · ожидаем подтверждение…</p>
        )}
        {status === 'expired' && <p className="text-sm text-amber-200">Создайте новый код и повторите попытку.</p>}
        {error && <p role="alert" className="rounded-xl border border-rose-300/20 bg-rose-400/10 px-4 py-3 text-sm text-rose-100">{error}</p>}
        <button type="button" onClick={() => void createChallenge()} disabled={creating || status === 'waiting'}
          className="flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-cyan-400 to-violet-600 font-semibold text-white shadow-lg disabled:opacity-60">
          {creating ? <LoaderCircle size={18} className="animate-spin" /> : <RefreshCw size={18} />}
          {creating ? 'Создаём код…' : challenge && status === 'waiting' ? 'Ожидаем подтверждение' : 'Создать QR-код'}
        </button>
        <button type="button" onClick={onBack} className="w-full py-2 text-sm text-white/70 transition hover:text-white">
          <span className="inline-flex items-center gap-2"><ArrowLeft size={16} /> Вернуться ко входу по паролю</span>
        </button>
      </div>
    )
  }

  return (
    <div className="space-y-4 rounded-2xl border border-black/10 bg-white/80 p-4 text-gray-900 shadow-sm dark:border-white/10 dark:bg-white/[0.04] dark:text-white">
      <div className="flex items-start gap-3">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-cyan-300/10 text-cyan-200"><ShieldCheck size={21} /></div>
        <div>
          <h3 className="font-semibold text-gray-900 dark:text-white">Подтвердить вход на другом устройстве</h3>
          <p className="mt-1 text-sm leading-5 text-gray-600 dark:text-white/65">Отсканируйте QR-код на экране нового устройства. Подключение будет подтверждено только после вашего согласия.</p>
        </div>
      </div>
      {approved ? (
        <div className="flex items-center gap-3 rounded-xl border border-emerald-300/20 bg-emerald-400/10 p-4 text-sm text-emerald-100">
          <CheckCircle2 size={21} /> Подключение подтверждено. Новое устройство завершит вход автоматически.
        </div>
      ) : (
        <>
          <button type="button" onClick={() => void startCamera()} disabled={cameraBusy || Boolean(pairing)}
            className="flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-cyan-500/15 font-semibold text-cyan-800 hover:bg-cyan-500/25 disabled:opacity-50 dark:text-cyan-100">
            <Camera size={18} /> {cameraBusy ? 'Камера включена — наведите на QR' : 'Сканировать QR камерой'}
          </button>
          <div className="overflow-hidden rounded-xl bg-black" style={{ display: cameraBusy ? "block" : "none" }}><video ref={videoRef} autoPlay playsInline muted className="max-h-64 w-full object-contain" /></div>
          <div className="space-y-2">
            <label className="block text-xs font-medium text-gray-600 dark:text-white/65" htmlFor="sallam-device-link-payload">Или вставьте содержимое QR-кода</label>
            <textarea id="sallam-device-link-payload" value={manualPayload} onChange={(event) => setManualPayload(event.target.value)}
              rows={3} placeholder="Код подключения SALLAM" className="w-full resize-none rounded-xl border border-black/10 bg-white px-3 py-2 text-xs text-gray-900 outline-none focus:border-cyan-300/60 dark:border-white/15 dark:bg-slate-950/50 dark:text-white" />
            <button type="button" onClick={acceptManualPayload} disabled={!manualPayload.trim() || Boolean(pairing)}
              className="w-full rounded-xl border border-black/10 px-4 py-2.5 text-sm font-medium text-gray-700 disabled:opacity-40 dark:border-white/15 dark:text-white/85">Проверить код</button>
          </div>
          {pairing && (
            <div className="space-y-3 rounded-xl border border-cyan-200/20 bg-cyan-300/10 p-4">
              <p className="text-sm text-gray-700 dark:text-white">Запрос на вход с устройства:</p>
              <p className="font-semibold text-cyan-800 dark:text-cyan-100">{pairing.deviceName}</p>
              <p className="text-xs text-gray-600 dark:text-white/60">Подтверждайте только если сами начали вход на этом устройстве.</p>
              <button type="button" onClick={() => void confirmPairing()} disabled={approving}
                className="flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-cyan-400 to-violet-600 font-semibold text-white disabled:opacity-60">
                {approving ? <LoaderCircle size={18} className="animate-spin" /> : <ShieldCheck size={18} />}
                {approving ? 'Подтверждаем…' : 'Подтвердить вход'}
              </button>
            </div>
          )}
        </>
      )}
      {error && <p role="alert" className="rounded-xl border border-rose-300/20 bg-rose-400/10 px-3 py-2 text-sm text-rose-100">{error}</p>}
      {cameraBusy && <button type="button" onClick={stopCamera} className="w-full py-1 text-xs text-gray-500 dark:text-white/60">Выключить камеру</button>}
    </div>
  )
}
