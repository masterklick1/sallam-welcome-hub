import { createRemoteJWKSet, jwtVerify } from "jose";

const jwksByIssuer = new Map();

function getAccessJwks(issuer) {
  let jwks = jwksByIssuer.get(issuer);
  if (!jwks) {
    const certsUrl = new URL("/cdn-cgi/access/certs", issuer);
    jwks = createRemoteJWKSet(certsUrl);
    jwksByIssuer.set(issuer, jwks);
  }
  return jwks;
}

async function verifyCloudflareAccessJwt(token, issuer, audience) {
  const { payload } = await jwtVerify(token, getAccessJwks(issuer), {
    issuer,
    audience,
  });
  return payload;
}

export function normalizeEmail(value) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

export function isAllowedOwner(identity, configuredOwnerEmail) {
  const email = normalizeEmail(identity?.email);
  const owner = normalizeEmail(configuredOwnerEmail);
  return Boolean(email && owner && email === owner);
}

export async function getVerifiedAccessIdentity(request, env, verifyToken = verifyCloudflareAccessJwt) {
  const token = request?.headers?.get?.("cf-access-jwt-assertion");
  const issuer = typeof env?.ACCESS_ISSUER === "string" ? env.ACCESS_ISSUER.trim() : "";
  const audience = typeof env?.ACCESS_AUD === "string" ? env.ACCESS_AUD.trim() : "";

  if (!token || !issuer || !audience) return null;

  try {
    const issuerUrl = new URL(issuer);
    if (issuerUrl.protocol !== "https:" || issuerUrl.hostname !== "wispy-hill-a034.cloudflareaccess.com") {
      return null;
    }

    const payload = await verifyToken(token, issuer, audience);
    if (!payload || typeof payload.email !== "string") return null;

    return {
      email: payload.email,
      name: typeof payload.name === "string" ? payload.name : "",
    };
  } catch {
    return null;
  }
}
