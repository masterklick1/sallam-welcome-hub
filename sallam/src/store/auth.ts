import { create } from 'zustand'
import { t } from '@/lib/i18n'
import { normalizeEmail } from '@/lib/phone-utils'
import {
  clearSallamSession, loginWithSallam, logoutSallam, readSallamSession,
  refreshSallamSession, saveSallamSession, startRegistration, verifyRegistration, getMySallamProfile, downloadMySallamAvatar,
  SallamApiError,
} from '@/lib/sallam-api'
import { useChatStore } from './chatStore'

interface AuthState {
  isAuthenticated: boolean
  userId: string | null
  displayName: string | null
  username: string | null
  avatar: string | null
  sallamGoNumber: string | null
  isLoading: boolean
  error: string | null
  emailForVerification: string | null
  loginForVerification: string | null
  passwordForVerification: string | null
  displayNameForVerification: string | null
  usernameForVerification: string | null
  registrationId: string | null
  challengeId: string | null
  verificationStep: 'none' | 'email-sent' | 'verified'
  login: (login: string, password: string) => Promise<void>
  checkLogin: (login: string) => Promise<boolean>
  registerWithProfile: (login: string, password: string, email: string, phone: string, displayName: string) => Promise<void>
  sendRegistrationEmail: (email: string, password: string, username: string, displayName: string) => Promise<void>
  verifyRegistrationEmail: (code: string) => Promise<void>
  logout: () => Promise<void>
  deleteAccount: () => Promise<void>
  tryAutoLogin: () => Promise<void>
  loadProfile: () => Promise<void>
}

let autoLoginInFlight: Promise<void> | null = null

// Hydrate auth state synchronously so a reload does not render LoginScreen first.
const savedSession = readSallamSession()

function authenticated(userId: string, displayName: string | null) {
  const previousUserId = useAuthStore.getState().userId
  if (previousUserId && previousUserId !== userId) {
    useChatStore.getState().cleanup()
  }
  useAuthStore.setState({
    isAuthenticated: true, userId, displayName, username: null, isLoading: false, error: null,
    emailForVerification: null, loginForVerification: null, passwordForVerification: null,
    registrationId: null, challengeId: null, displayNameForVerification: null, usernameForVerification: null, verificationStep: 'verified',
  })
}

export const useAuthStore = create<AuthState>((set, get) => ({
  isAuthenticated: false,
  userId: savedSession?.userId ?? null,
  displayName: null,
  username: null,
  avatar: null,
  sallamGoNumber: null,
  isLoading: Boolean(savedSession?.accessToken),
  error: null,
  emailForVerification: null,
  loginForVerification: null,
  passwordForVerification: null,
  displayNameForVerification: null,
  usernameForVerification: null,
  registrationId: null,
  challengeId: null,
  verificationStep: 'none',

  loadProfile: async () => {
    try {
      const profile = await getMySallamProfile()
      let avatarUrl: string | null = null
      if (profile.avatarKey) {
        try { avatarUrl = URL.createObjectURL(await downloadMySallamAvatar()) } catch (error) {
          console.warn('Could not load SALLAM profile avatar:', error)
        }
      }
      const previousAvatar = get().avatar
      set({ displayName: profile.displayName, username: profile.username, sallamGoNumber: profile.sallamGoNumber, avatar: avatarUrl })
      if (previousAvatar?.startsWith('blob:') && previousAvatar !== avatarUrl) URL.revokeObjectURL(previousAvatar)
    } catch (error) {
      console.warn('Could not load SALLAM profile details:', error)
    }
  },

  login: async (identifier, password) => {
    set({ isLoading: true, error: null })
    try {
      const tokens = await loginWithSallam(identifier.trim(), password)
      saveSallamSession(tokens)
      authenticated(tokens.userId, identifier.trim())
      void get().loadProfile()
    } catch (error) {
      set({ isLoading: false, error: error instanceof Error ? error.message : t('auth.error.login') })
    }
  },

  checkLogin: async (login) => /^[a-z0-9_]{3,32}$/.test(login.trim().toLowerCase()),

  sendRegistrationEmail: async (email, password, username, displayName) => {
    set({ isLoading: true, error: null })
    try {
      const normalizedEmail = normalizeEmail(email)
      const normalizedUsername = username.trim().toLowerCase()
      const normalizedDisplayName = displayName.trim()
      const result = await startRegistration({ email: normalizedEmail, password, username: normalizedUsername, displayName: normalizedDisplayName })
      set({
        isLoading: false, error: null,
        emailForVerification: normalizedEmail,
        loginForVerification: normalizedEmail,
        passwordForVerification: password,
        displayNameForVerification: normalizedDisplayName,
        usernameForVerification: normalizedUsername,
        registrationId: result.registrationId,
        challengeId: result.emailChallengeId,
        verificationStep: 'email-sent',
      })
    } catch (error) {
      set({ isLoading: false, error: error instanceof Error ? error.message : t('auth.error.register') })
    }
  },

  registerWithProfile: async (login, password, email, _phone, displayName) => {
    await get().sendRegistrationEmail(email, password, login, displayName)
  },

  verifyRegistrationEmail: async (code) => {
    const { registrationId, challengeId, loginForVerification, passwordForVerification, displayNameForVerification } = get()
    if (!registrationId || !challengeId || !loginForVerification || !passwordForVerification) {
      set({ error: t('auth.error.noRegistration') })
      return
    }
    set({ isLoading: true, error: null })
    try {
      const result = await verifyRegistration({ registrationId, challengeId, code })
      if (!result.accountCreated) throw new Error(t('err.accountNotCreated'))
      const tokens = await loginWithSallam(loginForVerification, passwordForVerification)
      saveSallamSession(tokens)
      authenticated(tokens.userId, displayNameForVerification)
      void get().loadProfile()
    } catch (error) {
      set({ isLoading: false, error: error instanceof Error ? error.message : t('auth.error.verify') })
    }
  },

  logout: async () => {
    const session = readSallamSession()
    try { if (session?.accessToken) await logoutSallam(session.accessToken) } catch { /* local sign-out must still complete */ }
    useChatStore.getState().cleanup()
    clearSallamSession()
    set({
      isAuthenticated: false, userId: null, displayName: null, username: null, avatar: null, sallamGoNumber: null,
      isLoading: false, error: null, emailForVerification: null, loginForVerification: null,
      passwordForVerification: null, displayNameForVerification: null, usernameForVerification: null, registrationId: null, challengeId: null, verificationStep: 'none',
    })
  },

  deleteAccount: async () => {
    // Account deletion endpoint is not implemented by the SALLAM API yet.
    await get().logout()
  },

  tryAutoLogin: () => {
    if (autoLoginInFlight) return autoLoginInFlight
    autoLoginInFlight = (async () => {
      const session = readSallamSession()
      if (!session) {
        set({ isLoading: false })
        return
      }
      set({ isLoading: true })
      try {
        if (session.expiresAt <= Date.now()) {
          const tokens = await refreshSallamSession(session.refreshToken)
          authenticated(tokens.userId, null)
          void get().loadProfile()
        } else {
          authenticated(session.userId, null)
          void get().loadProfile()
        }
        // Always refresh the authenticated inbox after restoring a session.
        // Cached chats may contain expired blob: avatar URLs after a hard reload;
        // initFromSallam rehydrates persistent group avatars from private R2.
        void useChatStore.getState().initFromSallam().catch((err) => {
          console.warn('Auto-login chat initialization failed:', err)
        })
      } catch (error) {
        // Only a definitive server rejection invalidates a saved login.
        // Network errors and 5xx responses must never sign the user out.
        const invalidRefresh = error instanceof SallamApiError &&
          error.status === 401 && error.code === 'INVALID_REFRESH_TOKEN'
        if (invalidRefresh) {
          clearSallamSession()
          set({ isLoading: false, isAuthenticated: false, userId: null })
        } else {
          console.warn('SALLAM session restore is temporarily unavailable; keeping saved session:', error)
          set({ isLoading: false })
        }
      }
    })().finally(() => { autoLoginInFlight = null })
    return autoLoginInFlight
  },
}))
