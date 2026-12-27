export function normalizeEmail(value) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

export function isAllowedOwner(identity, configuredOwnerEmail) {
  const email = normalizeEmail(identity?.email);
  const owner = normalizeEmail(configuredOwnerEmail);
  return Boolean(email && owner && email === owner);
}

export async function getVerifiedAccessIdentity(context) {
  if (!context || !context.access || typeof context.access.getIdentity !== "function") {
    return null;
  }

  try {
    const identity = await context.access.getIdentity();
    if (!identity || typeof identity.email !== "string") return null;
    return { email: identity.email, name: typeof identity.name === "string" ? identity.name : "" };
  } catch {
    return null;
  }
}
