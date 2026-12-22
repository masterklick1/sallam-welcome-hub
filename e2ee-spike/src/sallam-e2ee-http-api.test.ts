import { describe, expect, it, vi } from "vitest";
import { SallamE2EERelayHttpApi } from "./sallam-e2ee-http-api";

describe("SALLAM E2EE HTTP relay client", () => {
  it("maps the client contract to authenticated, no-store relay endpoints", async () => {
    const responses = [
      { success: true, data: { protocolDeviceId: 2 }, error: null },
      { success: true, data: { protocolDeviceId: 2, availablePrekeys: { ec: 100, kem: 100 } }, error: null },
      { success: true, data: [], error: null },
      { success: true, data: { accepted: 1, envelopeIds: ["env-1"] }, error: null },
      { success: true, data: [], error: null },
      { success: true, data: { acknowledged: 1 }, error: null },
    ];
    const fetcher = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify(responses.shift()), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }));
    const api = new SallamE2EERelayHttpApi({
      baseUrl: "https://sallam.example/",
      getAccessToken: () => "access-token",
      fetcher,
    });

    await expect(api.assignDeviceSlot()).resolves.toEqual({ protocolDeviceId: 2 });
    await expect(api.registerDeviceKeys({
      protocolVersion: 1,
      registrationId: 12,
      publicBundle: { deviceId: 2 },
      oneTimePreKeys: [],
    })).resolves.toMatchObject({ availablePrekeys: { ec: 100, kem: 100 } });
    await expect(api.getConversationBundles("chat/one", { claimPrekeys: true, deviceIds: ["device-2"] })).resolves.toEqual([]);
    await expect(api.sendEnvelopes("chat/one", "client-id-1", [
      { recipientDeviceId: "device-2", ciphertext: "opaque-ciphertext" },
    ])).resolves.toEqual({ accepted: 1, envelopeIds: ["env-1"] });
    await expect(api.listPendingEnvelopes()).resolves.toEqual([]);
    await expect(api.acknowledgeEnvelopes(["env-1"])).resolves.toEqual({ acknowledged: 1 });

    const calls = fetcher.mock.calls;
    expect(calls).toHaveLength(6);
    expect(String(calls[0]![0])).toBe("https://sallam.example/api/v1/e2ee/devices/slot");
    expect(calls[0]![1]).toMatchObject({ method: "POST" });
    expect(calls[0]![1]?.headers).toMatchObject({ Authorization: "Bearer access-token" });
    expect(String(calls[2]![0])).toBe("https://sallam.example/api/v1/e2ee/conversations/chat%2Fone/bundles");
    expect(JSON.parse(String(calls[2]![1]?.body))).toEqual({ claimPrekeys: true, deviceIds: ["device-2"] });
    expect(JSON.parse(String(calls[3]![1]?.body))).toMatchObject({
      clientEnvelopeId: "client-id-1",
      protocolVersion: 1,
      envelopes: [{ recipientDeviceId: "device-2", ciphertext: "opaque-ciphertext" }],
    });
    expect(calls[4]![1]).toMatchObject({ method: "GET" });
    expect(calls[4]![1]?.body).toBeUndefined();
    expect(JSON.parse(String(calls[5]![1]?.body))).toEqual({ envelopeIds: ["env-1"] });
  });

  it("surfaces relay errors and refuses requests without an access token", async () => {
    const fetcher = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify({
      success: false,
      data: null,
      error: { code: "CONFLICT", message: "Device slot limit reached." },
    }), { status: 409, headers: { "Content-Type": "application/json" } }));
    const api = new SallamE2EERelayHttpApi({
      baseUrl: "https://sallam.example",
      getAccessToken: () => "valid-token",
      fetcher,
    });
    await expect(api.assignDeviceSlot()).rejects.toThrow("Device slot limit reached.");

    const noToken = new SallamE2EERelayHttpApi({
      baseUrl: "https://sallam.example",
      getAccessToken: () => "",
      fetcher,
    });
    await expect(noToken.assignDeviceSlot()).rejects.toThrow("access token is missing");
    expect(fetcher).toHaveBeenCalledOnce();
  });
});
