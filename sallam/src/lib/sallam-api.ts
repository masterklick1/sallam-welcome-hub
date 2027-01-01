import { apiErrorText, t } from '@/lib/i18n';
import { cacheMediaBlob, getCachedMediaBlob } from '@/lib/media-cache';

export const API_BASE = 'https://sallam-api.masterklick1.workers.dev';

type ApiEnvelope<T> = { success: boolean; data: T | null; error: { code?: string; message?: string } | null };

export type RegistrationStart = { registrationId: string; emailChallengeId: string; expiresAt: string };
export type AuthTokens = { userId: string; accessToken: string; refreshToken: string; tokenType: 'Bearer'; expiresIn: number };

export type SallamUser = {
  id: string;
  isBot?: boolean;
  username: string;
  displayName: string;
  sallamGoNumber: string;
  avatarKey?: string | null;
  bio?: string | null;
  online?: boolean;
  lastSeenAt?: string | null;
  typing?: boolean;
  /** The person does not show when they are online (their choice or a block). */
  presenceHidden?: boolean;
  /** I blocked this person. */
  blockedByMe?: boolean;
};

export type SallamContact = SallamUser & {
  userId: string;
  alias?: string | null;
  createdAt: string;
};

export type SallamInlineKeyboardButton =
  | { text: string; callback_data: string }
  | { text: string; url: string };
export type SallamInlineKeyboardMarkup = { inline_keyboard: SallamInlineKeyboardButton[][] };
export type SallamReplyKeyboardMarkup = { keyboard: string[][]; resize_keyboard?: boolean; one_time_keyboard?: boolean };
export type SallamReplyMarkup = SallamInlineKeyboardMarkup | SallamReplyKeyboardMarkup | { remove_keyboard: true };

export type SallamMessage = {
  id: string;
  conversationId: string;
  senderId: string;
  kind: 'TEXT' | 'IMAGE' | 'VIDEO' | 'AUDIO' | 'VOICE' | 'FILE' | 'SYSTEM';
  text?: string | null;
  encryptionVersion?: number | null;
  isForwarded?: boolean;
  poll?: { id: string; question: string; options: Array<{ text: string; voter_count: number }>; isAnonymous: boolean; allowsMultipleAnswers: boolean; isClosed: boolean; closedAt?: string | null; votes?: Array<{ optionIds: number[] }>; total_voter_count?: number } | null;
  createdAt: string;
  editedAt?: string | null;
  deletedAt?: string | null;
  originalText?: string | null;
  translatedFrom?: string | null;
  translatedTo?: string | null;
  /** Disappearing message: the moment it stops being shown. */
  expiresAt?: string | null;
  sender: SallamUser;
  reply_markup?: SallamReplyMarkup | null;
  replyTo?: {
    id: string;
    conversationId: string;
    senderId: string;
    kind: 'TEXT' | 'IMAGE' | 'VIDEO' | 'AUDIO' | 'VOICE' | 'FILE' | 'SYSTEM';
    text?: string | null;
    deletedAt?: string | null;
    sender: Pick<SallamUser, 'id' | 'username' | 'displayName'>;
  } | null;
  attachments?: Array<{
    id: string; fileName: string; mimeType: string;
    sizeBytes: number; width?: number | null; height?: number | null; durationMs?: number | null;
  }>;
  receipts?: Array<{ userId: string; status: 'SENT' | 'DELIVERED' | 'READ'; deliveredAt?: string | null; readAt?: string | null }>;
  /** One reaction per person. Absent when the server did not load reactions for this event. */
  reactions?: Array<{ userId: string; emoji: string }>;
};

export type SallamMessageSync = {
  messages: SallamMessage[];
  hasMore: boolean;
  nextCursor: string | null;
  /** Every current reaction in the conversation (newest 500). */
  reactionUpdates?: Array<{ messageId: string; userId: string; emoji: string }>;
  receiptUpdates?: Array<{ messageId: string; receipts: Array<{ userId: string; status: 'SENT' | 'DELIVERED' | 'READ'; deliveredAt?: string | null; readAt?: string | null }> }>;
};

export type SallamConversation = {
  id: string;
  type: 'DIRECT' | 'GROUP';
  title?: string | null;
  description?: string | null;
  avatarKey?: string | null;
  createdAt: string;
  lastMessageAt?: string | null;
  /** Lifetime of new messages in seconds; null or absent keeps them forever. */
  disappearAfterSeconds?: number | null;
  encryptionMode?: 'PLAINTEXT' | 'E2EE';
  pinnedMessageId?: string | null;
  pinnedMessage?: Pick<SallamMessage, 'id' | 'kind' | 'text' | 'deletedAt' | 'createdAt' | 'attachments'> | null;
  e2eeAcceptedByMe?: boolean;
  e2eeConsentRequestedBy?: string;
  members: SallamUser[];
  lastMessage: Pick<SallamMessage, 'id' | 'senderId' | 'kind' | 'text' | 'encryptionVersion' | 'createdAt'> | null;
};

function installationId(): string {
  const key = 'sallam-installation-id';
  let value = localStorage.getItem(key);
  if (!value) {
    value = crypto.randomUUID();
    localStorage.setItem(key, value);
  }
  return value;
}

export function getSallamInstallationId(): string {
  return installationId();
}

export class SallamApiError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) {
    super(message);
    this.name = 'SallamApiError';
  }
}

let refreshInFlight: Promise<AuthTokens> | null = null;

async function performRefresh(refreshToken: string): Promise<AuthTokens> {
  // Web Locks coordinates tabs and installed browser windows sharing this origin.
  // Re-read localStorage only after acquiring the lock: another tab may already
  // have rotated the token while this tab was waiting.
  const current = readSallamSession();
  if (current?.refreshToken && current.refreshToken !== refreshToken) {
    return {
      userId: current.userId,
      accessToken: current.accessToken,
      refreshToken: current.refreshToken,
      tokenType: 'Bearer',
      expiresIn: Math.max(1, Math.ceil((current.expiresAt - Date.now()) / 1000)),
    };
  }

  const tokens = await request<AuthTokens>('/api/v1/auth/refresh', { refreshToken: current?.refreshToken || refreshToken });
  saveSallamSession(tokens);
  return tokens;
}

async function refreshAndPersist(refreshToken: string): Promise<AuthTokens> {
  if (!refreshInFlight) {
    refreshInFlight = (async () => {
      if (typeof navigator !== 'undefined' && navigator.locks?.request) {
        return navigator.locks.request('sallam-auth-refresh', () => performRefresh(refreshToken));
      }
      return performRefresh(refreshToken);
    })().finally(() => { refreshInFlight = null; });
  }
  return refreshInFlight;
}

function clearSessionIfRefreshTokenMatches(refreshToken: string): void {
  // A stale tab must never erase a newer session written by another tab.
  if (readSallamSession()?.refreshToken === refreshToken) clearSallamSession();
}

async function parseResponse<T>(response: Response): Promise<T> {
  const payload = await response.json().catch(() => null) as ApiEnvelope<T> | null;
  if (!response.ok || !payload?.success || payload.data === null) {
    throw new SallamApiError(
      apiErrorText(payload?.error?.code, response.status, payload?.error?.message),
      response.status,
      payload?.error?.code,
    );
  }
  return payload.data;
}

async function sendJson(path: string, body: unknown, accessToken?: string, method: 'POST' | 'PATCH' | 'DELETE' = 'POST'): Promise<Response> {
  try {
    return await fetch(`${API_BASE}${path}`, {
      method,
      headers: {
        'content-type': 'application/json',
        ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
      },
      body: JSON.stringify(body),
    });
  } catch {
    throw new Error(t('auth.error.network'));
  }
}

async function request<T>(path: string, body: unknown, accessToken?: string, method: 'POST' | 'PATCH' | 'DELETE' = 'POST'): Promise<T> {
  const response = await sendJson(path, body, accessToken, method);
  if (response.status === 401 && accessToken) {
    const session = readSallamSession();
    if (!session?.refreshToken) throw new SallamApiError(t('err.session'), 401, 'INVALID_REFRESH_TOKEN');
    try {
      const tokens = await refreshAndPersist(session.refreshToken);
      return parseResponse<T>(await sendJson(path, body, tokens.accessToken, method));
    } catch (error) {
      if (error instanceof SallamApiError && error.code === 'INVALID_REFRESH_TOKEN') clearSessionIfRefreshTokenMatches(session.refreshToken);
      throw error;
    }
  }
  return parseResponse<T>(response);
}

async function get<T>(path: string, accessToken: string): Promise<T> {
  const send = async (token: string) => {
    try {
      return await fetch(`${API_BASE}${path}`, { method: 'GET', headers: { authorization: `Bearer ${token}` } });
    } catch {
      throw new Error(t('auth.error.network'));
    }
  };
  const response = await send(accessToken);
  if (response.status === 401) {
    const session = readSallamSession();
    if (!session?.refreshToken) throw new SallamApiError(t('err.session'), 401, 'INVALID_REFRESH_TOKEN');
    try {
      const tokens = await refreshAndPersist(session.refreshToken);
      return parseResponse<T>(await send(tokens.accessToken));
    } catch (error) {
      if (error instanceof SallamApiError && error.code === 'INVALID_REFRESH_TOKEN') clearSessionIfRefreshTokenMatches(session.refreshToken);
      throw error;
    }
  }
  return parseResponse<T>(response);
}

function requireAccessToken(): string {
  const session = readSallamSession();
  if (!session?.accessToken) throw new Error(t('err.session'));
  return session.accessToken;
}

export function startRegistration(input: {
  email: string; password: string; username: string; displayName: string;
}): Promise<RegistrationStart> {
  return request('/api/v1/auth/register/start', input);
}

export function verifyRegistration(input: {
  registrationId: string; challengeId: string; code: string;
}): Promise<{ emailVerified: boolean; phoneVerified: boolean; accountCreated: boolean; userId?: string; sallamGoNumber?: string }> {
  return request('/api/v1/auth/register/verify', { ...input, channel: 'EMAIL' });
}

export function loginWithSallam(identifier: string, password: string): Promise<AuthTokens> {
  return request('/api/v1/auth/login', {
    identifier,
    password,
    // The "new sign-in" email is written in the language chosen in the app.
    locale: document.documentElement.lang || 'ru',
    device: {
      platform: 'WEB',
      installationId: installationId(),
      name: typeof navigator !== 'undefined' ? navigator.userAgent.slice(0, 110) : 'SALLAM Web',
    },
  });
}

export function refreshSallamSession(refreshToken: string): Promise<AuthTokens> {
  return refreshAndPersist(refreshToken);
}

export async function logoutSallam(accessToken: string): Promise<void> {
  await request('/api/v1/auth/logout', {}, accessToken);
}

export function saveSallamSession(tokens: AuthTokens): void {
  localStorage.setItem('sallam-session', JSON.stringify({
    userId: tokens.userId,
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken,
    expiresAt: Date.now() + tokens.expiresIn * 1000,
  }));
}

export function readSallamSession(): { userId: string; accessToken: string; refreshToken: string; expiresAt: number } | null {
  try {
    const value = localStorage.getItem('sallam-session');
    return value ? JSON.parse(value) : null;
  } catch { return null; }
}

export function clearSallamSession(): void {
  localStorage.removeItem('sallam-session');
}

// Authenticated SALLAM messenger API. Tinode remains untouched until the UI migration is verified.
export function searchSallamUsers(query: string): Promise<SallamUser[]> {
  return get(`/api/v1/users/search?q=${encodeURIComponent(query)}`, requireAccessToken());
}

export function listSallamContacts(query?: string): Promise<SallamContact[]> {
  const suffix = query?.trim() ? `?q=${encodeURIComponent(query.trim())}` : '';
  return get(`/api/v1/contacts${suffix}`, requireAccessToken());
}

export function addSallamContact(userId: string, alias?: string): Promise<SallamContact> {
  return request('/api/v1/contacts', { userId, alias }, requireAccessToken());
}

export type SallamIceServer = {
  urls: string | string[];
  username?: string;
  credential?: string;
};

/** Loads the authenticated ICE configuration; TURN credentials are never stored in the client bundle. */
export function getSallamIceServers(): Promise<{ iceServers: SallamIceServer[] }> {
  return get('/api/calls/ice-servers', requireAccessToken());
}

export type SallamCallHistoryStatus = 'MISSED' | 'REJECTED' | 'CANCELLED' | 'COMPLETED' | 'FAILED'
export type SallamCallHistoryRecord = {
  id: string
  conversationId: string
  callerId: string
  calleeId: string
  mediaType: 'AUDIO' | 'VIDEO'
  status: SallamCallHistoryStatus
  startedAt: string
  answeredAt?: string | null
  endedAt?: string | null
  durationSeconds?: number | null
}

export function authorizeSallamCall(conversationId: string): Promise<{ authorized: true; peerId: string }> {
  return request('/api/v1/calls/authorize', { conversationId }, requireAccessToken())
}

export function recordSallamCallHistory(input: {
  callId: string
  conversationId: string
  callerId: string
  calleeId: string
  mediaType: 'AUDIO' | 'VIDEO'
  status: SallamCallHistoryStatus
  startedAt: number
  answeredAt?: number | null
  endedAt?: number | null
  durationSeconds?: number | null
}): Promise<SallamCallHistoryRecord> {
  return request('/api/v1/calls/history', input, requireAccessToken())
}

export function listSallamCallHistory(conversationId: string): Promise<SallamCallHistoryRecord[]> {
  return get(`/api/v1/conversations/${encodeURIComponent(conversationId)}/calls`, requireAccessToken())
}

export function requestSallamRealtimeTicket(): Promise<{ ticket: string; expiresIn: number }> {
  return request('/api/v1/realtime/ticket', {}, requireAccessToken());
}

export function heartbeatSallamPresence(): Promise<{ lastActiveAt: string }> {
  return request('/api/v1/presence/heartbeat', {}, requireAccessToken());
}

export function setSallamTyping(conversationId: string, typing: boolean): Promise<{ typing: boolean }> {
  return request('/api/v1/conversations/' + encodeURIComponent(conversationId) + '/typing', { typing }, requireAccessToken());
}

export function listSallamConversations(): Promise<SallamConversation[]> {
  return get('/api/v1/conversations', requireAccessToken());
}

export type SallamE2EEAcceptance = {
  enabled: boolean;
  acceptedByAll: boolean;
  acceptedCount?: number;
  missingDeviceCount: number;
};

export function acceptSallamConversationE2EE(conversationId: string): Promise<SallamE2EEAcceptance> {
  return request(
    `/api/v1/e2ee/conversations/${encodeURIComponent(conversationId)}/accept`,
    {},
    requireAccessToken(),
  );
}

export function disableSallamConversationE2EE(conversationId: string): Promise<{ success: boolean }> {
  return request(
    `/api/v1/e2ee/conversations/${encodeURIComponent(conversationId)}/disable`,
    {},
    requireAccessToken(),
  );
}

export function declineSallamConversationE2EE(conversationId: string): Promise<{ success: boolean }> {
  return request(
    `/api/v1/e2ee/conversations/${encodeURIComponent(conversationId)}/decline`,
    {},
    requireAccessToken(),
  );
}

export function createSallamDirectConversation(userId: string): Promise<{ id: string; created: boolean }> {
  return request('/api/v1/conversations', { userId }, requireAccessToken());
}

export type SallamGroupMember = SallamUser & { role: 'OWNER' | 'ADMIN' | 'MEMBER'; joinedAt: string };
export type SallamGroupDetails = {
  id: string; title: string; description: string | null; visibility: "PRIVATE" | "PUBLIC"; avatarKey: string | null;
  inviteCode: string | null; inviteLink: string | null; createdAt: string;
  members: SallamGroupMember[];
};

export function createSallamGroup(input: { title: string; memberIds: string[]; description?: string; visibility?: "PRIVATE" | "PUBLIC" }): Promise<{ conversationId: string; inviteCode: string }> {
  return request('/api/v1/groups', input, requireAccessToken());
}
export async function uploadSallamGroupAvatar(groupId: string, file: File): Promise<{ conversationId: string; avatarKey: string }> {
  const response = await authenticatedBinaryRequest(`/api/v1/groups/${encodeURIComponent(groupId)}/avatar`, {
    method: 'POST',
    headers: { 'content-type': file.type || 'application/octet-stream', 'x-file-name': encodeURIComponent(file.name) },
    body: file,
  });
  const payload = await response.json() as ApiEnvelope<{ conversationId: string; avatarKey: string }>;
  if (!payload.success || !payload.data) throw new Error(apiErrorText(payload.error?.code, response.status, payload.error?.message));
  return payload.data;
}
export async function downloadSallamGroupAvatar(groupId: string): Promise<Blob> {
  const response = await authenticatedBinaryRequest(`/api/v1/groups/${encodeURIComponent(groupId)}/avatar`, { method: 'GET' });
  return response.blob();
}
export function getSallamGroupDetails(groupId: string): Promise<SallamGroupDetails> {
  return get(`/api/v1/groups/${encodeURIComponent(groupId)}`, requireAccessToken());
}
export function updateSallamGroup(groupId: string, input: { title?: string; description?: string | null; visibility?: "PRIVATE" | "PUBLIC" }): Promise<{ id: string; title: string; description: string | null; visibility: "PRIVATE" | "PUBLIC"; avatarKey: string | null }> {
  return request(`/api/v1/groups/${encodeURIComponent(groupId)}`, input, requireAccessToken(), 'PATCH');
}
export function addSallamGroupMember(groupId: string, userId: string): Promise<{ conversationId: string; addedUserId: string }> {
  return request(`/api/v1/groups/${encodeURIComponent(groupId)}/members`, { userId }, requireAccessToken());
}

export function addSallamGroupBot(groupId: string, botId: string): Promise<{ conversationId: string; addedBotId: string }> {
  return request(`/api/v1/groups/${encodeURIComponent(groupId)}/bots`, { botId }, requireAccessToken());
}
export function removeSallamGroupMember(groupId: string, userId: string): Promise<{ conversationId: string; removedUserId: string; left: boolean }> {
  return request(`/api/v1/groups/${encodeURIComponent(groupId)}/members/${encodeURIComponent(userId)}`, {}, requireAccessToken(), 'DELETE');
}
export function changeSallamGroupMemberRole(groupId: string, userId: string, role: 'ADMIN' | 'MEMBER'): Promise<{ conversationId: string; userId: string; role: 'ADMIN' | 'MEMBER' }> {
  return request(`/api/v1/groups/${encodeURIComponent(groupId)}/members/${encodeURIComponent(userId)}`, { role }, requireAccessToken(), 'PATCH');
}
export function transferSallamGroupOwnership(groupId: string, userId: string): Promise<{ conversationId: string; ownerUserId: string }> {
  return request(`/api/v1/groups/${encodeURIComponent(groupId)}/owner`, { userId }, requireAccessToken(), 'PATCH');
}
export function deleteSallamGroup(groupId: string): Promise<{ conversationId: string; deleted: boolean }> {
  return request(`/api/v1/groups/${encodeURIComponent(groupId)}`, {}, requireAccessToken(), 'DELETE');
}
export function regenerateSallamGroupInvite(groupId: string): Promise<{ inviteCode: string; inviteLink: string }> {
  return request(`/api/v1/groups/${encodeURIComponent(groupId)}/invite/regenerate`, {}, requireAccessToken());
}
export type SallamPublicGroup = { id: string; title: string; description: string | null; avatarKey: string | null; createdAt: string; memberCount: number };
export function discoverSallamPublicGroups(query?: string): Promise<SallamPublicGroup[]> {
  const suffix = query?.trim() ? `?q=${encodeURIComponent(query.trim())}` : "";
  return get(`/api/v1/groups/discover${suffix}`, requireAccessToken());
}
export function joinSallamPublicGroup(groupId: string): Promise<{ conversationId: string; joined: boolean }> {
  return request(`/api/v1/groups/${encodeURIComponent(groupId)}/join`, {}, requireAccessToken());
}
export function joinSallamGroupByInvite(inviteCode: string): Promise<{ conversationId: string; joined: boolean }> {
  return request(`/api/v1/groups/join/${encodeURIComponent(inviteCode)}`, {}, requireAccessToken());
}

export function listSallamMessages(conversationId: string, before?: string): Promise<SallamMessage[]> {
  const suffix = before ? `?before=${encodeURIComponent(before)}` : '';
  return get(`/api/v1/conversations/${encodeURIComponent(conversationId)}/messages${suffix}`, requireAccessToken());
}

export function syncSallamMessages(conversationId: string, after?: string): Promise<SallamMessageSync> {
  const suffix = after ? `?after=${encodeURIComponent(after)}` : '';
  return get(`/api/v1/conversations/${encodeURIComponent(conversationId)}/sync${suffix}`, requireAccessToken());
}

export type TranslationLanguage = 'ru' | 'en' | 'uz' | 'kk' | 'ar' | 'tr' | 'zh' | 'de' | 'fr' | 'es';

export function translateSallamText(text: string, sourceLanguage: TranslationLanguage, targetLanguage: TranslationLanguage): Promise<{ text: string; sourceLanguage: TranslationLanguage; targetLanguage: TranslationLanguage }> {
  return request('/api/v1/translate', { text, sourceLanguage, targetLanguage }, requireAccessToken());
}

export function answerSallamBotCallback(messageId: string, data: string): Promise<{ callback_query_id: string; accepted: boolean }> {
  return request('/api/v1/bot-callbacks/answer', { message_id: messageId, data }, requireAccessToken());
}

export function voteSallamPoll(pollId: string, optionIds: number[]): Promise<{ id: string; question: string; options: Array<{ text: string; voter_count: number }>; is_closed: boolean; is_anonymous: boolean; allows_multiple_answers: boolean; total_voter_count: number }> {
  return request(`/api/v1/polls/${encodeURIComponent(pollId)}/vote`, { option_ids: optionIds }, requireAccessToken());
}

export function sendSallamMessage(input: {
  conversationId: string; text: string; kind?: SallamMessage['kind']; uploadId?: string; replyToId?: string;
  clientMessageId?: string; translateFrom?: TranslationLanguage; translateTo?: TranslationLanguage; isForwarded?: boolean; sourceAttachmentIds?: string[];
}): Promise<SallamMessage & { duplicate: boolean }> {
  return request('/api/v1/messages', {
    ...input,
    clientMessageId: input.clientMessageId || crypto.randomUUID(),
    kind: input.kind || 'TEXT',
  }, requireAccessToken());
}

export function pinSallamConversationMessage(conversationId: string, messageId: string): Promise<{ conversationId: string; pinnedMessageId: string }> {
  return request(`/api/v1/conversations/${encodeURIComponent(conversationId)}/pin`, { messageId }, requireAccessToken());
}

export function unpinSallamConversationMessage(conversationId: string): Promise<{ conversationId: string; pinnedMessageId: null }> {
  return request(`/api/v1/conversations/${encodeURIComponent(conversationId)}/pin`, {}, requireAccessToken(), 'DELETE');
}

export function editSallamMessage(messageId: string, text: string): Promise<{ id: string; conversationId: string; senderId: string; kind: 'TEXT'; text: string; editedAt: string | null; deletedAt: string | null; createdAt: string; updatedAt: string }> {
  return request(`/api/v1/messages/${encodeURIComponent(messageId)}`, { text }, requireAccessToken(), 'PATCH');
}

export function deleteSallamMessage(messageId: string): Promise<{
  id: string; conversationId: string; senderId: string; deletedAt: string;
}> {
  return request(`/api/v1/messages/${encodeURIComponent(messageId)}`, {}, requireAccessToken(), 'DELETE');
}

/** Sets my one reaction on a message; `null` removes it. */
export function setSallamReaction(messageId: string, emoji: string | null): Promise<{ id: string; conversationId: string; userId: string; emoji: string | null }> {
  return request(`/api/v1/messages/${encodeURIComponent(messageId)}/reaction`, { emoji }, requireAccessToken());
}

/** "Delete for me": the message disappears only from my account. */
export function hideSallamMessage(messageId: string): Promise<{ id: string; conversationId: string; hidden: boolean }> {
  return request(`/api/v1/messages/${encodeURIComponent(messageId)}/hide`, {}, requireAccessToken());
}

export function markSallamConversationRead(conversationId: string): Promise<{
  conversationId: string; readAt: string;
  receiptUpdates: Array<{ messageId: string; senderId: string; receipts: Array<{ userId: string; status: 'SENT' | 'DELIVERED' | 'READ'; deliveredAt?: string | null; readAt?: string | null }> }>;
}> {
  return request('/api/v1/receipts/read', { conversationId }, requireAccessToken());
}


export function getMySallamProfile(): Promise<SallamUser> {
  return get('/api/v1/users/me', requireAccessToken());
}

export function updateMySallamProfile(input: { displayName?: string; bio?: string | null }): Promise<SallamUser> {
  return request('/api/v1/users/me', input, requireAccessToken(), 'PATCH');
}

export async function uploadMySallamAvatar(file: File): Promise<{ avatarKey: string }> {
  const response = await authenticatedBinaryRequest('/api/v1/users/me/avatar', {
    method: 'POST',
    headers: { 'content-type': file.type || 'application/octet-stream', 'x-file-name': encodeURIComponent(file.name) },
    body: file,
  });
  const payload = await response.json() as ApiEnvelope<{ avatarKey: string }>;
  if (!payload.success || !payload.data) throw new Error(apiErrorText(payload.error?.code, response.status, payload.error?.message));
  return payload.data;
}

export async function downloadSallamUserAvatar(userId: string): Promise<Blob> {
  if (!/^[0-9a-f-]{36}$/i.test(userId)) throw new Error("Invalid user ID");
  const response = await authenticatedBinaryRequest(`/api/v1/users/${encodeURIComponent(userId)}/avatar`, { method: 'GET' });
  return response.blob();
}

export async function downloadMySallamAvatar(): Promise<Blob> {
  const response = await authenticatedBinaryRequest('/api/v1/users/me/avatar', { method: 'GET' });
  return response.blob();
}

export type SallamAudience = 'EVERYONE' | 'CONTACTS' | 'NOBODY';
export type SallamPrivacy = { showOnlineTo: SallamAudience; messagesFrom: SallamAudience };
export type SallamBlockedUser = Pick<SallamUser, 'id' | 'username' | 'displayName' | 'sallamGoNumber'> & { blockedAt: string };

export function getSallamPrivacy(): Promise<SallamPrivacy> {
  return get('/api/v1/privacy', requireAccessToken());
}

export function updateSallamPrivacy(input: Partial<SallamPrivacy>): Promise<SallamPrivacy> {
  return request('/api/v1/privacy', input, requireAccessToken(), 'PATCH');
}

export function listSallamBlocked(): Promise<SallamBlockedUser[]> {
  return get('/api/v1/blocks', requireAccessToken());
}

export function blockSallamUser(userId: string): Promise<{ userId: string; blocked: boolean }> {
  return request('/api/v1/blocks', { userId }, requireAccessToken());
}

export function unblockSallamUser(userId: string): Promise<{ userId: string; blocked: boolean }> {
  return request(`/api/v1/blocks/${encodeURIComponent(userId)}`, {}, requireAccessToken(), 'DELETE');
}

/** How long new messages in a chat live: 86400 (24 hours), 604800 (7 days) or null (forever). */
export function setSallamDisappearing(conversationId: string, disappearAfterSeconds: number | null): Promise<{ conversationId: string; disappearAfterSeconds: number | null }> {
  return request(`/api/v1/conversations/${encodeURIComponent(conversationId)}`, { disappearAfterSeconds }, requireAccessToken(), 'PATCH');
}

export function changeSallamPassword(currentPassword: string, newPassword: string): Promise<{ passwordUpdated: boolean; revokedSessions: number }> {
  return request('/api/v1/auth/password', { currentPassword, newPassword }, requireAccessToken());
}

/** Signs the account out on every device except this one. */
export function revokeOtherSallamSessions(): Promise<{ revokedSessions: number }> {
  return request('/api/v1/devices/revoke-others', {}, requireAccessToken());
}

export function requestPasswordReset(email: string): Promise<{ accepted: boolean; message: string; challengeId: string }> {
  return request('/api/v1/auth/password-reset/request', { email });
}

export function confirmPasswordReset(input: { email: string; challengeId: string; code: string; password: string }): Promise<{ passwordUpdated: boolean; sessionsRevoked: boolean }> {
  return request('/api/v1/auth/password-reset/confirm', input);
}

export type DeviceLinkChallenge = {
  challengeId: string;
  secret: string;
  expiresAt: string;
  deviceName: string;
  qrPayload: string;
};

export function requestDeviceLinkChallenge(deviceName = 'SALLAM GO Web'): Promise<DeviceLinkChallenge> {
  return request('/api/v1/devices/link/request', { deviceName });
}

export function approveDeviceLink(challenge: { challengeId: string; secret: string }): Promise<{ approved: boolean }> {
  return request('/api/v1/devices/link/approve', challenge, requireAccessToken());
}

export function claimLinkedWebDevice(input: {
  challengeId: string;
  secret: string;
  installationId: string;
  deviceName?: string;
}): Promise<{ status: 'pending' } | AuthTokens> {
  return request('/api/v1/devices/link/claim', input);
}


export type SallamDevice = {
  id: string;
  platform: 'WEB' | 'ANDROID' | 'WINDOWS' | 'IOS';
  name: string;
  lastActiveAt: string | null;
  createdAt: string;
  sessions: Array<{ id: string; createdAt: string; lastUsedAt: string | null; current: boolean }>;
};

export function listSallamDevices(): Promise<SallamDevice[]> {
  return get('/api/v1/devices', requireAccessToken());
}

export function revokeSallamDevice(deviceId: string): Promise<{
  deviceId: string; revokedSessions: number; currentSessionRevoked: boolean;
}> {
  const token = requireAccessToken();
  return fetch(`${API_BASE}/api/v1/devices/${encodeURIComponent(deviceId)}`, {
    method: 'DELETE',
    headers: { authorization: `Bearer ${token}` },
  }).then(async (response) => {
    const payload = await response.json().catch(() => null) as ApiEnvelope<{
      deviceId: string; revokedSessions: number; currentSessionRevoked: boolean;
    }> | null;
    if (!response.ok || !payload?.success || payload.data === null) {
      throw new Error(apiErrorText(payload?.error?.code, response.status, payload?.error?.message));
    }
    return payload.data;
  });
}


export type SallamUploadedFile = {
  uploadId: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
};

async function authenticatedBinaryRequest(path: string, init: RequestInit): Promise<Response> {
  const token = requireAccessToken();
  const send = (accessToken: string) => fetch(`${API_BASE}${path}`, {
    ...init,
    headers: { ...(init.headers || {}), authorization: `Bearer ${accessToken}` },
  });
  let response = await send(token);
  if (response.status === 401) {
    const session = readSallamSession();
    if (!session?.refreshToken) throw new SallamApiError(t('err.session'), 401, 'INVALID_REFRESH_TOKEN');
    const refreshed = await refreshAndPersist(session.refreshToken);
    response = await send(refreshed.accessToken);
  }
  if (!response.ok) {
    const payload = await response.clone().json().catch(() => null) as ApiEnvelope<unknown> | null;
    throw new SallamApiError(apiErrorText(payload?.error?.code, response.status, payload?.error?.message), response.status, payload?.error?.code);
  }
  return response;
}

export async function uploadSallamFile(
  file: File,
  onProgress?: (progress: number) => void,
  options: { encrypted?: boolean } = {},
): Promise<SallamUploadedFile> {
  const send = (accessToken: string) => new Promise<SallamUploadedFile>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `${API_BASE}/api/v1/media/upload`);
    xhr.setRequestHeader('authorization', `Bearer ${accessToken}`);
    xhr.setRequestHeader('content-type', file.type || 'application/octet-stream');
    xhr.setRequestHeader('x-file-name', encodeURIComponent(file.name));
    if (options.encrypted) xhr.setRequestHeader('x-sallam-e2ee-media', '1');
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) onProgress?.(Math.min(99, Math.round(event.loaded / event.total * 100)));
    };
    xhr.onerror = () => reject(new Error(t('auth.error.network')));
    xhr.onabort = () => reject(new Error(t('input.sendFailed')));
    xhr.onload = () => {
      let payload: ApiEnvelope<SallamUploadedFile> | null = null;
      try { payload = JSON.parse(xhr.responseText) as ApiEnvelope<SallamUploadedFile>; } catch { /* handled below */ }
      if (xhr.status < 200 || xhr.status >= 300 || !payload?.success || !payload.data) {
        reject(new SallamApiError(apiErrorText(payload?.error?.code, xhr.status, payload?.error?.message), xhr.status, payload?.error?.code));
        return;
      }
      onProgress?.(100);
      resolve(payload.data);
    };
    xhr.send(file);
  });
  try {
    return await send(requireAccessToken());
  } catch (error) {
    if (!(error instanceof SallamApiError) || error.status !== 401) throw error;
    const session = readSallamSession();
    if (!session?.refreshToken) throw new SallamApiError(t('err.session'), 401, 'INVALID_REFRESH_TOKEN');
    const refreshed = await refreshAndPersist(session.refreshToken);
    return send(refreshed.accessToken);
  }
}

export function discardSallamUpload(uploadId: string): Promise<{ deleted: boolean }> {
  return request(`/api/v1/media/upload/${encodeURIComponent(uploadId)}`, {}, requireAccessToken(), 'DELETE');
}

export function attachSallamFile(messageId: string, uploadId: string): Promise<{
  id: string; fileName: string; mimeType: string; sizeBytes: number;
}> {
  return request(`/api/v1/messages/${encodeURIComponent(messageId)}/attachments`, { uploadId }, requireAccessToken());
}

const attachmentDownloadsInFlight = new Map<string, Promise<Blob>>();

export async function downloadSallamAttachment(
  attachmentId: string,
  options: { cache?: boolean } = {},
): Promise<Blob> {
  const session = readSallamSession();
  const cacheEnabled = options.cache !== false && !!session?.userId;
  const userId = session?.userId || '';
  const cacheKey = cacheEnabled ? `${userId}:${attachmentId}` : `no-cache:${userId}:${attachmentId}`;

  if (cacheEnabled) {
    const cached = await getCachedMediaBlob(userId, attachmentId);
    if (cached) return cached;
  }

  const pending = attachmentDownloadsInFlight.get(cacheKey);
  if (pending) return pending;

  const download = (async () => {
    const response = await authenticatedBinaryRequest(`/api/v1/media/${encodeURIComponent(attachmentId)}`, { method: 'GET' });
    const blob = await response.blob();
    if (cacheEnabled && blob.size > 0) {
      // Disk caching is best-effort and must not delay media rendering.
      void cacheMediaBlob(userId, attachmentId, blob);
    }
    return blob;
  })();
  attachmentDownloadsInFlight.set(cacheKey, download);
  try {
    return await download;
  } finally {
    if (attachmentDownloadsInFlight.get(cacheKey) === download) attachmentDownloadsInFlight.delete(cacheKey);
  }
}
