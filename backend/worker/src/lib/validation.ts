export function normalizeSallamGoLoginNumber(identifier: string): string | null {
  const compact = identifier.trim().replace(/[\\s()-]/g, "");
  const digits = compact.replace(/^\\+/, "");
  return /^999[0-9]{9}$/.test(digits) ? "+" + digits : null;
}

export type RegistrationInput = {
  username: string;
  displayName: string;
  email: string;
  phone?: string;
  password: string;
};

export type DeviceInput = {
  platform: "WEB" | "ANDROID" | "WINDOWS" | "IOS";
  installationId: string;
  name?: string;
  appVersion?: string;
};

export type ValidationIssue = { field: string; code: string; message: string };
export type ValidationResult<T> = { success: true; value: T } | { success: false; issues: ValidationIssue[] };
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const USERNAME_PATTERN = /^[a-z0-9_]{3,32}$/;
const E164_PATTERN = /^\+[1-9][0-9]{7,14}$/;
function issue(field: string, code: string, message: string): ValidationIssue { return { field, code, message }; }
function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === "object" && value !== null && !Array.isArray(value); }

export function validateRegistrationInput(input: unknown): ValidationResult<RegistrationInput> {
  if (!isRecord(input)) return { success: false, issues: [issue("body", "INVALID_OBJECT", "Request body must be a JSON object.")] };
  const suppliedUsername = typeof input.username === "string" ? input.username.trim().toLowerCase() : "";
  const suppliedDisplayName = typeof input.displayName === "string" ? input.displayName.trim() : "";
  const email = typeof input.email === "string" ? input.email.trim().toLowerCase() : "";
  const phone = typeof input.phone === "string" ? input.phone.trim() : "";
  const password = typeof input.password === "string" ? input.password : "";
  const issues: ValidationIssue[] = [];
  if (suppliedUsername && !USERNAME_PATTERN.test(suppliedUsername)) issues.push(issue("username", "INVALID_USERNAME", "Username must be 3–32 characters: lowercase letters, numbers or underscore."));
  if (suppliedDisplayName.length > 80) issues.push(issue("displayName", "INVALID_DISPLAY_NAME", "Display name must not exceed 80 characters."));
  if (email.length > 254 || !EMAIL_PATTERN.test(email)) issues.push(issue("email", "INVALID_EMAIL", "Enter a valid email address."));
  if (phone && !E164_PATTERN.test(phone)) issues.push(issue("phone", "INVALID_PHONE", "Phone number must use international E.164 format."));
  if (password.length < 8 || password.length > 128) issues.push(issue("password", "INVALID_PASSWORD", "Password must contain 8–128 characters."));
  if (issues.length) return { success: false, issues };
  // Profile fields are optional at signup; keep the legacy required DB columns populated internally.
  const username = suppliedUsername || `user_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`;
  const displayName = suppliedDisplayName || "Новый пользователь";
  return { success: true, value: { username, displayName, email, ...(phone ? { phone } : {}), password } };
}

export function validateDeviceInput(input: unknown): ValidationResult<DeviceInput> {
  if (!isRecord(input)) return { success: false, issues: [issue("device", "INVALID_OBJECT", "Device must be a JSON object.")] };
  const platform = input.platform;
  const installationId = typeof input.installationId === "string" ? input.installationId.trim() : "";
  const name = typeof input.name === "string" ? input.name.trim() : undefined;
  const appVersion = typeof input.appVersion === "string" ? input.appVersion.trim() : undefined;
  const issues: ValidationIssue[] = [];
  if (platform !== "WEB" && platform !== "ANDROID" && platform !== "WINDOWS" && platform !== "IOS") issues.push(issue("device.platform", "INVALID_PLATFORM", "Platform must be WEB, ANDROID, WINDOWS or IOS."));
  if (installationId.length < 8 || installationId.length > 128) issues.push(issue("device.installationId", "INVALID_INSTALLATION_ID", "Installation ID must contain 8–128 characters."));
  if (name !== undefined && name.length > 120) issues.push(issue("device.name", "INVALID_DEVICE_NAME", "Device name must not exceed 120 characters."));
  if (appVersion !== undefined && appVersion.length > 40) issues.push(issue("device.appVersion", "INVALID_APP_VERSION", "App version must not exceed 40 characters."));
  if (issues.length || (platform !== "WEB" && platform !== "ANDROID" && platform !== "WINDOWS" && platform !== "IOS")) return { success: false, issues };
  return { success: true, value: { platform, installationId, ...(name ? { name } : {}), ...(appVersion ? { appVersion } : {}) } };
}

export function parseJsonBody(value: string): { success: true; value: unknown } | { success: false } {
  try { return { success: true, value: JSON.parse(value) as unknown }; } catch { return { success: false }; }
}
