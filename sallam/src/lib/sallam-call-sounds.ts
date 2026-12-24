let audioContext: AudioContext | null = null
let activeNodes: OscillatorNode[] = []
let stopTimer: number | null = null
let soundMode: 'ringback' | 'incoming' | null = null

function context(): AudioContext | null {
  if (typeof window === 'undefined') return null
  const AudioCtor = window.AudioContext
  if (!AudioCtor) return null
  try {
    if (!audioContext || audioContext.state === 'closed') audioContext = new AudioCtor()
    if (audioContext.state === 'suspended') void audioContext.resume().catch(() => undefined)
    return audioContext
  } catch { return null }
}

function tone(frequencies: number[], duration: number, delay = 0): void {
  const ctx = context()
  if (!ctx) return
  const start = ctx.currentTime + delay
  const gain = ctx.createGain()
  gain.gain.setValueAtTime(0.0001, start)
  gain.gain.exponentialRampToValueAtTime(0.075, start + 0.08)
  gain.gain.setValueAtTime(0.075, start + Math.max(0.09, duration - 0.12))
  gain.gain.exponentialRampToValueAtTime(0.0001, start + duration)
  gain.connect(ctx.destination)
  for (const frequency of frequencies) {
    const oscillator = ctx.createOscillator()
    oscillator.type = 'sine'
    oscillator.frequency.value = frequency
    oscillator.connect(gain)
    oscillator.start(start)
    oscillator.stop(start + duration + 0.02)
    activeNodes.push(oscillator)
    oscillator.onended = () => { oscillator.disconnect(); gain.disconnect() }
  }
}

export function stopAllSounds(): void {
  if (stopTimer !== null) window.clearTimeout(stopTimer)
  stopTimer = null
  soundMode = null
  for (const node of activeNodes) {
    try { node.stop() } catch { /* already stopped */ }
  }
  activeNodes = []
}

function schedule(mode: 'ringback' | 'incoming'): void {
  stopAllSounds()
  soundMode = mode
  const play = () => {
    if (soundMode !== mode) return
    if (mode === 'ringback') {
      tone([425], 1)
      stopTimer = window.setTimeout(play, 4000)
    } else {
      tone([523.25, 659.25, 783.99], 0.42)
      tone([659.25, 783.99, 987.77], 0.42, 0.48)
      stopTimer = window.setTimeout(play, 2200)
    }
  }
  play()
}

export function playRingback(): void { schedule('ringback') }
export function playIncomingRingtone(): void { schedule('incoming') }
