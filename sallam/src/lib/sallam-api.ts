const API_BASE = 'https://sallam-api.masterklick1.workers.dev';

type ApiEnvelope<T> = { success: boolean; data: T | null; error: { code?: string; message?: string } | null };

export type RegistrationStart = { registrationId: string; emailChallengeId: string; expiresAt: string };
export type AuthTokens = { userId: string; accessToken: string; refreshToken: string; tokenType: 'Bearer'; expiresIn: number };

function installationId(): string {
  const key = 'sallam-installation-id';
  let value = localStorage.getItem(key);
  if (!value) {
    value = crypto.randomUUID();
    localStorage.setItem(key, value);
  }
  return value;
}

async function request<T>(path: string, body: unknown, accessToken?: string): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
      },
      body: JSON.stringify(body),
    });
  } catch {
    throw new Error('Не удалось связаться с сервером SALLAM. Проверьте подключение к интернету.');
  }
  const payload = await response.json().catch(() => null) as ApiEnvelope<T> | null;
  if (!response.ok || !payload?.success || payload.data === null) {
    throw new Error(payload?.error?.message || `Ошибка сервера SALLAM (${response.status})`);
  }
  return payload.data;
}

export function startRegistration(input: {
  username: string; displayName: string; email: string; phone?: string; password: string;
}): Promise<RegistrationStart> {
  return request('/api/v1/auth/register/start', input);
}

export function verifyRegistration(input: {
  registrationId: string; challengeId: string; code: string;
}): Promise<{ emailVerified: boolean; phoneVerified: boolean; accountCreated: boolean; userId?: string }> {
  return request('/api/v1/auth/register/verify', { ...input, channel: 'EMAIL' });
}

export function loginWithSallam(identifier: string, password: string): Promise<AuthTokens> {
  return request('/api/v1/auth/login', {
    identifier,
    password,
    device: {
      platform: 'WEB',
      installationId: installationId(),
      name: typeof navigator !== 'undefined' ? navigator.userAgent.slice(0, 110) : 'SALLAM Web',
    },
  });
}

export function refreshSallamSession(refreshToken: string): Promise<AuthTokens> {
  return request('/api/v1/auth/refresh', { refreshToken });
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
