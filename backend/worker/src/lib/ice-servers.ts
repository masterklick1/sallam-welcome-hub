export type IceServerConfig = {
  TURN_URL?: string;
  TURN_USERNAME?: string;
  TURN_CREDENTIAL?: string;
  TURN_KEY_ID?: string;
  TURN_KEY_API_TOKEN?: string;
};

export type SallamIceServer = {
  urls: string | string[];
  username?: string;
  credential?: string;
};

const PUBLIC_STUN_URLS = [
  "stun:stun.cloudflare.com:3478",
  "stun:stun.cloudflare.com:443",
  "stun:stun.l.google.com:19302",
  "stun:stun1.l.google.com:19302",
] as const;

const CLOUDFLARE_TURN_URLS = [
  "turn:turn.cloudflare.com:3478?transport=udp",
  "turn:turn.cloudflare.com:3478?transport=tcp",
  "turns:turn.cloudflare.com:5349?transport=tcp",
  "turn:turn.cloudflare.com:443?transport=udp",
  "turn:turn.cloudflare.com:80?transport=tcp",
  "turns:turn.cloudflare.com:443?transport=tcp",
] as const;

type CloudflareCredentialsResponse = { iceServers?: SallamIceServer[] };

export async function buildSallamIceServers(
  env: IceServerConfig,
  fetcher: typeof fetch = fetch,
): Promise<SallamIceServer[]> {
  const servers: SallamIceServer[] = [{ urls: [...PUBLIC_STUN_URLS] }];

  if (env.TURN_KEY_ID?.trim() && env.TURN_KEY_API_TOKEN?.trim()) {
    try {
      const response = await fetcher(
        `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(env.TURN_KEY_ID.trim())}/credentials/generate-ice-servers`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${env.TURN_KEY_API_TOKEN.trim()}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ ttl: 86400 }),
        },
      );
      if (!response.ok) {
        console.error("[SALLAM_ICE] Cloudflare TURN credential request failed", response.status);
        return servers;
      }
      const payload = await response.json() as CloudflareCredentialsResponse;
      const turnServers = payload.iceServers?.filter((server) =>
        (Array.isArray(server.urls) ? server.urls : [server.urls])
          .some((url) => /^turns?:|^turn:/i.test(url)),
      ) ?? [];
      if (turnServers.length) return [...servers, ...turnServers];
      console.error("[SALLAM_ICE] Cloudflare returned no TURN servers");
      return servers;
    } catch (error) {
      console.error("[SALLAM_ICE] Cloudflare TURN credential request failed", String(error));
      return servers;
    }
  }

  // Backward compatibility while existing deployments migrate to Cloudflare TURN keys.
  const urls = (env.TURN_URL ?? "").split(",").map((value) => value.trim()).filter(Boolean);
  const username = env.TURN_USERNAME?.trim();
  const credential = env.TURN_CREDENTIAL?.trim();
  if (!urls.length || !username || !credential) return servers;
  const validUrls = urls.filter((value) => /^turns?:[^\\s,]+$/i.test(value));
  if (validUrls.length !== urls.length) return servers;
  return [...servers, { urls: validUrls, username, credential }];
}
