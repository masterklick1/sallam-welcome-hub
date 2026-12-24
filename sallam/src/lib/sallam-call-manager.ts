import { playIncomingRingtone, playRingback, stopAllSounds } from '@/lib/sallam-call-sounds'
import {
  acceptSallamCallRealtime,
  cancelSallamCallRealtime,
  endSallamCallRealtime,
  rejectSallamCallRealtime,
  sendSallamCallAnswerRealtime,
  sendSallamCallIceCandidateRealtime,
  sendSallamCallOfferRealtime,
  startSallamCallRealtime,
  type SallamCallMediaType,
} from '@/lib/sallam-realtime'
import { authorizeSallamCall, getSallamIceServers, readSallamSession, recordSallamCallHistory, type SallamCallHistoryStatus } from '@/lib/sallam-api'
import { useChatStore } from '@/store/chatStore'
import { t } from '@/lib/i18n'

export type SallamCallStatus = 'idle' | 'incoming' | 'outgoing' | 'connecting' | 'ringing' | 'active'
export type SallamCallViewState = {
  status: SallamCallStatus
  callId?: string
  conversationId?: string
  mediaType?: SallamCallMediaType
  peerName?: string
  localStream?: MediaStream
  remoteStream?: MediaStream
  muted: boolean
  cameraEnabled: boolean
  error?: string
  callerId?: string
  calleeId?: string
  startedAt?: number
  answeredAt?: number
  connectedAt?: number
  localFacingMode?: string
}

type CallEvent = {
  event?: string
  callId?: string
  conversationId?: string
  callerId?: string
  calleeId?: string
  userId?: string
  mediaType?: SallamCallMediaType
  expiresAt?: number
  createdAt?: number
  sdp?: string
  candidate?: string
  sdpMid?: string | null
  sdpMLineIndex?: number | null
}

const idleState = (): SallamCallViewState => ({
  status: 'idle',
  muted: false,
  cameraEnabled: true,
})

/** Owns one WebRTC peer connection for the current signed-in device. */
class SallamCallManager {
  private state: SallamCallViewState = idleState()
  private peer: RTCPeerConnection | null = null
  private pendingCandidates: RTCIceCandidateInit[] = []
  private listeners = new Set<(state: SallamCallViewState) => void>()
  private started = false
  private disconnectTimer: number | null = null
  private readonly onPageExit = (): void => { this.stop() }

  getState(): SallamCallViewState {
    return this.state
  }

  clearError(): void {
    if (this.state.status === 'idle' && this.state.error) this.setState(idleState())
  }

  subscribe(listener: (state: SallamCallViewState) => void): () => void {
    this.listeners.add(listener)
    listener(this.state)
    return () => this.listeners.delete(listener)
  }

  start(): () => void {
    if (!this.started) {
      this.started = true
      window.addEventListener('sallam-call', this.onCallEvent as EventListener)
      window.addEventListener('pagehide', this.onPageExit)
      window.addEventListener('beforeunload', this.onPageExit)
    }
    return () => this.stop()
  }

  stop(): void {
    if (!this.started) return
    this.started = false
    window.removeEventListener('sallam-call', this.onCallEvent as EventListener)
    window.removeEventListener('pagehide', this.onPageExit)
    window.removeEventListener('beforeunload', this.onPageExit)
    const current = this.state
    if (current.status === 'incoming') this.recordHistory(current, 'REJECTED')
    else if (current.status === 'outgoing' || current.status === 'connecting' || current.status === 'ringing') this.recordHistory(current, 'CANCELLED')
    else if (current.status === 'active') this.recordHistory(current, 'COMPLETED')
    if (current.callId && current.conversationId) {
      const close = ['outgoing', 'connecting', 'ringing'].includes(current.status)
        ? cancelSallamCallRealtime(current.conversationId, current.callId)
        : current.status === 'incoming'
          ? rejectSallamCallRealtime(current.conversationId, current.callId)
          : endSallamCallRealtime(current.conversationId, current.callId)
      void close.catch(() => undefined)
    }
    stopAllSounds()
    this.releaseMedia()
    this.setState(idleState())
  }

  async startCall(conversationId: string, mediaType: SallamCallMediaType, peerName?: string): Promise<void> {
    if (this.state.status !== 'idle') throw new Error(t('call.error.active'))
    const callId = crypto.randomUUID()
    this.setState({ status: 'connecting', callId, conversationId, mediaType, peerName: peerName || this.peerName(conversationId), muted: false, cameraEnabled: mediaType === 'video', callerId: readSallamSession()?.userId, startedAt: Date.now() })
    try {
      await this.preparePeer(mediaType, callId)
      if (this.state.callId !== callId || !['connecting', 'outgoing'].includes(this.state.status)) return
      // Validate the one-to-one conversation once and prime the durable AccessSnapshot.
      await authorizeSallamCall(conversationId)
      if (this.state.callId !== callId || !['connecting', 'outgoing'].includes(this.state.status)) return
      const started = await startSallamCallRealtime({ conversationId, callId, mediaType })
      if (this.state.callId !== callId || !['connecting', 'outgoing'].includes(this.state.status)) return
      if (this.state.answeredAt) {
        this.setState({ ...this.state, calleeId: started.calleeId })
        return
      }
      this.setState({ ...this.state, status: 'ringing', calleeId: started.calleeId })
      playRingback()
    } catch (error) {
      if (this.state.callId !== callId) return
      this.fail(error)
      throw error
    }
  }

  async acceptIncoming(): Promise<void> {
    const current = this.state
    if (current.status !== 'incoming' || !current.callId || !current.conversationId || !current.mediaType) return
    stopAllSounds()
    try {
      await this.preparePeer(current.mediaType)
      this.setState({ ...this.state, status: 'connecting', answeredAt: Date.now() })
      await acceptSallamCallRealtime(current.conversationId, current.callId)
    } catch (error) {
      this.fail(error)
      throw error
    }
  }

  async rejectIncoming(): Promise<void> {
    const current = this.state
    if (current.status !== 'incoming' || !current.callId || !current.conversationId) return
    stopAllSounds()
    try { await rejectSallamCallRealtime(current.conversationId, current.callId) }
    finally { this.finish('REJECTED') }
  }

  async cancelOutgoing(): Promise<void> {
    const current = this.state
    if (!['outgoing', 'connecting', 'ringing'].includes(current.status) || !current.callId || !current.conversationId) return
    stopAllSounds()
    try { await cancelSallamCallRealtime(current.conversationId, current.callId) }
    finally { this.finish('CANCELLED') }
  }

  async endCall(): Promise<void> {
    const current = this.state
    if (!current.callId || !current.conversationId) return
    const historyStatus: SallamCallHistoryStatus = current.status === 'incoming' ? 'REJECTED'
      : current.status === 'active' ? 'COMPLETED' : 'CANCELLED'
    stopAllSounds()
    try {
      if (current.status === 'incoming') await rejectSallamCallRealtime(current.conversationId, current.callId)
      else if (['outgoing', 'connecting', 'ringing'].includes(current.status)) await cancelSallamCallRealtime(current.conversationId, current.callId)
      else await endSallamCallRealtime(current.conversationId, current.callId)
    } finally { this.finish(historyStatus) }
  }

  toggleMute(): void {
    const muted = !this.state.muted
    this.state.localStream?.getAudioTracks().forEach((track) => { track.enabled = !muted })
    this.setState({ ...this.state, muted })
  }

  toggleCamera(): void {
    const cameraEnabled = !this.state.cameraEnabled
    this.state.localStream?.getVideoTracks().forEach((track) => { track.enabled = cameraEnabled })
    this.setState({ ...this.state, cameraEnabled })
  }

  private peerName(conversationId: string): string {
    return useChatStore.getState().chats.find((chat) => chat.id === conversationId)?.name || t('call.contact')
  }

  private async preparePeer(mediaType: SallamCallMediaType, expectedCallId?: string): Promise<void> {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error(t('call.error.media'))
    // Request media directly from the user's click/answer gesture before network work.
    const videoConstraints: MediaTrackConstraints = { facingMode: 'user', width: { ideal: 1280, max: 1920 }, height: { ideal: 720, max: 1080 }, frameRate: { ideal: 30, max: 60 } }
    const localStream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: mediaType === 'video' ? videoConstraints : false })
    let iceServers: RTCIceServer[]
    try {
      ({ iceServers } = await getSallamIceServers())
      if (expectedCallId && this.state.callId !== expectedCallId) {
        localStream.getTracks().forEach((track) => track.stop())
        return
      }
    } catch (error) {
      localStream.getTracks().forEach((track) => track.stop())
      throw error
    }
    const peer = new RTCPeerConnection({ iceServers })
    this.peer = peer
    this.pendingCandidates = []
    localStream.getTracks().forEach((track) => peer.addTrack(track, localStream))
    peer.onicecandidate = (event) => {
      if (!event.candidate || !this.state.callId || !this.state.conversationId) return
      void sendSallamCallIceCandidateRealtime({
        conversationId: this.state.conversationId,
        callId: this.state.callId,
        candidate: event.candidate.candidate,
        sdpMid: event.candidate.sdpMid,
        sdpMLineIndex: event.candidate.sdpMLineIndex,
      }).catch((error) => console.warn('SALLAM call ICE relay failed:', error))
    }
    peer.ontrack = (event) => {
      const stream = event.streams[0]
      if (stream) this.setState({ ...this.state, remoteStream: stream })
    }
    peer.onconnectionstatechange = () => {
      if (peer.connectionState === 'connected') {
        if (this.disconnectTimer !== null) window.clearTimeout(this.disconnectTimer)
        this.disconnectTimer = null
        stopAllSounds()
        this.setState({ ...this.state, status: 'active', connectedAt: this.state.connectedAt ?? Date.now() })
      } else if (peer.connectionState === 'failed' || peer.connectionState === 'closed') {
        void this.endCall()
      } else if (peer.connectionState === 'disconnected') {
        if (this.disconnectTimer !== null) window.clearTimeout(this.disconnectTimer)
        this.disconnectTimer = window.setTimeout(() => { void this.endCall() }, 8000)
      }
    }
    const facingMode = localStream.getVideoTracks()[0]?.getSettings().facingMode
    this.setState({ ...this.state, localStream, localFacingMode: facingMode })
  }

  private onCallEvent = (event: Event): void => {
    const frame = (event as CustomEvent<CallEvent>).detail
    if (!frame?.event || !frame.callId) return
    if (frame.event === 'call_invite') {
      if (this.state.status !== 'idle') {
        if (frame.conversationId) void rejectSallamCallRealtime(frame.conversationId, frame.callId).catch(() => undefined)
        return
      }
      this.setState({
        status: 'incoming',
        callId: frame.callId,
        conversationId: frame.conversationId,
        callerId: frame.callerId,
        calleeId: frame.calleeId,
        startedAt: frame.createdAt,
        mediaType: frame.mediaType || 'audio',
        peerName: frame.conversationId ? this.peerName(frame.conversationId) : t('call.contact'),
        muted: false,
        cameraEnabled: frame.mediaType === 'video',
      })
      playIncomingRingtone()
      return
    }
    if (frame.callId !== this.state.callId) return
    if (frame.event === 'call_accepted') {
      if (!['outgoing', 'connecting', 'ringing'].includes(this.state.status) || !this.peer) return
      this.setState({ ...this.state, answeredAt: this.state.answeredAt ?? Date.now() })
      void this.createOffer()
    } else if (frame.event === 'call_offer') {
      void this.receiveOffer(frame.sdp || '')
    } else if (frame.event === 'call_answer') {
      void this.receiveAnswer(frame.sdp || '')
    } else if (frame.event === 'call_ice_candidate') {
      void this.receiveCandidate(frame)
    } else if (frame.event === 'call_rejected') {
      this.finish('REJECTED')
    } else if (frame.event === 'call_canceled') {
      this.finish('CANCELLED')
    } else if (frame.event === 'call_ended') {
      this.finish('COMPLETED')
    } else if (frame.event === 'call_missed') {
      this.finish('MISSED')
    } else if (frame.event === 'call_answered_elsewhere') {
      this.finish()
    }
  }

  private async createOffer(): Promise<void> {
    if (!this.peer || !this.state.callId || !this.state.conversationId) return
    try {
      const offer = await this.peer.createOffer()
      await this.peer.setLocalDescription(offer)
      await sendSallamCallOfferRealtime(this.state.conversationId, this.state.callId, offer.sdp || '')
    } catch (error) { this.fail(error) }
  }

  private async receiveOffer(sdp: string): Promise<void> {
    if (!this.peer || !sdp) return
    try {
      await this.peer.setRemoteDescription({ type: 'offer', sdp })
      await this.flushCandidates()
      const answer = await this.peer.createAnswer()
      await this.peer.setLocalDescription(answer)
      if (this.state.callId && this.state.conversationId) {
        await sendSallamCallAnswerRealtime(this.state.conversationId, this.state.callId, answer.sdp || '')
      }
    } catch (error) { this.fail(error) }
  }

  private async receiveAnswer(sdp: string): Promise<void> {
    if (!this.peer || !sdp) return
    try {
      await this.peer.setRemoteDescription({ type: 'answer', sdp })
      await this.flushCandidates()
    } catch (error) { this.fail(error) }
  }

  private async receiveCandidate(frame: CallEvent): Promise<void> {
    if (!frame.candidate) return
    const candidate: RTCIceCandidateInit = {
      candidate: frame.candidate,
      sdpMid: frame.sdpMid ?? null,
      sdpMLineIndex: frame.sdpMLineIndex ?? null,
    }
    if (!this.peer?.remoteDescription) {
      this.pendingCandidates.push(candidate)
      return
    }
    try { await this.peer.addIceCandidate(candidate) }
    catch (error) { console.warn('SALLAM call ICE candidate could not be applied:', error) }
  }

  private async flushCandidates(): Promise<void> {
    if (!this.peer) return
    const candidates = this.pendingCandidates.splice(0)
    for (const candidate of candidates) {
      try { await this.peer.addIceCandidate(candidate) }
      catch (error) { console.warn('SALLAM queued ICE candidate could not be applied:', error) }
    }
  }

  private fail(error: unknown): void {
    const current = this.state
    const message = error instanceof Error ? error.message : t('call.error.setup')
    if (current.callId && current.conversationId) {
      if (current.status === 'incoming') {
        void rejectSallamCallRealtime(current.conversationId, current.callId).catch(() => undefined)
      } else if (['outgoing', 'connecting', 'ringing'].includes(current.status)) {
        void cancelSallamCallRealtime(current.conversationId, current.callId)
          .catch(() => endSallamCallRealtime(current.conversationId!, current.callId!))
          .catch(() => undefined)
      } else {
        void endSallamCallRealtime(current.conversationId, current.callId).catch(() => undefined)
      }
    }
    stopAllSounds()
    this.recordHistory(current, current.status === 'incoming' ? 'REJECTED' : 'FAILED')
    this.releaseMedia()
    this.setState({ ...idleState(), error: message })
  }

  private finish(status?: SallamCallHistoryStatus): void {
    if (status) this.recordHistory(this.state, status)
    stopAllSounds()
    this.releaseMedia()
    this.setState(idleState())
  }

  private recordHistory(current: SallamCallViewState, status: SallamCallHistoryStatus): void {
    if (!current.callId || !current.conversationId || !current.callerId || !current.calleeId || !current.startedAt) return
    const endedAt = Date.now()
    const durationSeconds = current.answeredAt ? Math.max(0, Math.floor((endedAt - current.answeredAt) / 1000)) : null
    void recordSallamCallHistory({
      callId: current.callId,
      conversationId: current.conversationId,
      callerId: current.callerId,
      calleeId: current.calleeId,
      mediaType: current.mediaType === 'video' ? 'VIDEO' : 'AUDIO',
      status,
      startedAt: current.startedAt,
      answeredAt: current.answeredAt ?? null,
      endedAt,
      durationSeconds,
    }).catch((error) => console.warn('SALLAM call history could not be saved:', error))
  }

  private releaseMedia(): void {
    if (this.disconnectTimer !== null) window.clearTimeout(this.disconnectTimer)
    this.disconnectTimer = null
    if (this.peer) {
      this.peer.onicecandidate = null
      this.peer.ontrack = null
      this.peer.onconnectionstatechange = null
      try { this.peer.close() } catch { /* already closed */ }
      this.peer = null
    }
    this.state.localStream?.getTracks().forEach((track) => track.stop())
    this.pendingCandidates = []
  }

  private setState(next: SallamCallViewState): void {
    this.state = next
    for (const listener of this.listeners) listener(next)
    window.dispatchEvent(new CustomEvent('sallam-call-state', { detail: next }))
  }
}

export const sallamCallManager = new SallamCallManager()
