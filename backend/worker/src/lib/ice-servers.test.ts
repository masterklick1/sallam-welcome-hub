import { describe, expect, it, vi } from "vitest";
import { buildSallamIceServers } from "./ice-servers";

describe("buildSallamIceServers", () => {
  it("always returns Cloudflare and Google public STUN servers", async () => {
    const result = await buildSallamIceServers({});
    expect(result).toEqual([{
      urls: [
        "stun:stun.cloudflare.com:3478",
        "stun:stun.cloudflare.com:443",
        "stun:stun.l.google.com:19302",
        "stun:stun1.l.google.com:19302",
      ],
    }]);
  });

  it("requests short-lived Cloudflare TURN credentials server-side", async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      iceServers: [
        { urls: ["stun:stun.cloudflare.com:3478"] },
        { urls: ["turn:turn.cloudflare.com:3478?transport=udp"], username: "temporary-user", credential: "temporary-password" },
      ],
    }), { status: 201, headers: { "content-type": "application/json" } }));
    const result = await buildSallamIceServers({
      TURN_KEY_ID: "test-key-id",
      TURN_KEY_API_TOKEN: "test-secret",
    }, fetcher);
    expect(fetcher).toHaveBeenCalledWith(
      "https://rtc.live.cloudflare.com/v1/turn/keys/test-key-id/credentials/generate-ice-servers",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({ Authorization: "Bearer test-secret" }),
        body: JSON.stringify({ ttl: 86400 }),
      }),
    );
    expect(result).toHaveLength(2);
    expect(result[1]).toMatchObject({
      username: "temporary-user",
      credential: "temporary-password",
    });
  });

  it("falls back to STUN when Cloudflare TURN is unavailable", async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response("unavailable", { status: 502 }));
    const result = await buildSallamIceServers({
      TURN_KEY_ID: "test-key-id",
      TURN_KEY_API_TOKEN: "test-secret",
    }, fetcher);
    expect(result).toHaveLength(1);
  });

  it("keeps support for the legacy TURN configuration", async () => {
    const result = await buildSallamIceServers({
      TURN_URL: "turn:relay.example.com:3478",
      TURN_USERNAME: "sallam-user",
      TURN_CREDENTIAL: "private-secret",
    });
    expect(result).toHaveLength(2);
    expect(result[1]).toMatchObject({
      urls: ["turn:relay.example.com:3478"],
      username: "sallam-user",
      credential: "private-secret",
    });
  });
});
