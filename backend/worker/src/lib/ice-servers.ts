export type IceServerConfig = {
  TURN_URL?: string;
  TURN_USERNAME?: string;
  TURN_CREDENTIAL?: string;
};

export type SallamIceServer = {
  urls: string | string[];
  username?: string;
  credential?: string;
};

const PUBLIC_STUN_URLS = [
  "stun:stun.l.google.com:19302",
  "stun:stun1.l.google.com:19302",
] as const;

/**
 * Builds the authenticated ICE configuration returned to SALLAM clients.
 * TURN is enabled only when all three secret values are present and valid;
 * incomplete secrets never leak a relay URL or partial credentials.
 */
export function buildSallamIceServers(env: IceServerConfig): SallamIceServer[] {
  const servers: SallamIceServer[] = [{ urls: [...PUBLIC_STUN_URLS] }];
  const urls = (env.TURN_URL ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
  const username = env.TURN_USERNAME?.trim();
  const credential = env.TURN_CREDENTIAL?.trim();

  if (!urls.length || !username || !credential) return servers;

  const validUrls = urls.filter((value) => /^turns?:[^\s,]+$/i.test(value));
  if (validUrls.length !== urls.length) return servers;

  servers.push({ urls: validUrls, username, credential });
  return servers;
}
