import { describe, expect, it, vi } from "vitest";
import { SallamE2EERelayHttpApi } from "./sallam-e2ee-http-api";
import type { RelayDeviceBundle } from "./sallam-e2ee-client";

const bundle = {
  userId: "00000000-0000-4000-8000-000000000001",
  deviceId: "00000000-0000-4000-8000-000000000002",
  protocolVersion: 1,
  registrationId: 7,
  protocolDeviceId: 1,
  publicBundle: {},
  ecOneTimePreKey: null,
  kemOneTimePreKey: null,
} as unknown as RelayDeviceBundle;

function makeApi(data: unknown) {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
    new Response(JSON.stringify({ success: true, data, error: null }), {
      status: 200,
      headers: { "content-type": "application/json" },
    }),
  );
  return {
    api: new SallamE2EERelayHttpApi({
      baseUrl: "https://sallam.example",
      getAccessToken: () => "test-token",
      fetcher,
    }),
    fetcher,
  };
}

describe("SALLAM E2EE relay HTTP bundle parsing", () => {
  it("unwraps the server's protocolVersion/bundles response object", async () => {
    const { api, fetcher } = makeApi({ protocolVersion: 1, bundles: [bundle] });

    await expect(api.getConversationBundles("conversation-id")).resolves.toEqual([bundle]);
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("continues to accept a direct bundle array response", async () => {
    const { api } = makeApi([bundle]);

    await expect(api.getConversationBundles("conversation-id")).resolves.toEqual([bundle]);
  });

  it("returns an empty array for a malformed bundles field instead of a non-iterable value", async () => {
    const { api } = makeApi({ protocolVersion: 1, bundles: { claimed: "not-an-array" } });

    await expect(api.getConversationBundles("conversation-id")).resolves.toEqual([]);
  });
});
