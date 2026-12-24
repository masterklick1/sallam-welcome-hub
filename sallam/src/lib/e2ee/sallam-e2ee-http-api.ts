import type {
  RegisterDeviceKeysInput,
  RelayDeviceBundle,
  RelayEnvelope,
  SallamE2EERelayApi,
} from "./sallam-e2ee-client";

type ApiResponse<T> = {
  success: boolean;
  data?: T;
  error?: { message?: string; code?: string };
};

export type SallamE2EEHttpOptions = {
  baseUrl: string;
  getAccessToken: () => string;
  fetcher?: typeof fetch;
};

export class SallamE2EERelayHttpApi implements SallamE2EERelayApi {
  private readonly baseUrl: string;
  private readonly getAccessToken: () => string;
  private readonly fetcher: typeof fetch;

  constructor(options: SallamE2EEHttpOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.getAccessToken = options.getAccessToken;
    this.fetcher = options.fetcher ?? fetch;
  }

  private async request<T>(path: string, method: "GET" | "POST", body?: unknown): Promise<T> {
    const token = this.getAccessToken();
    if (!token) throw new Error("SALLAM access token is missing.");
    const response = await this.fetcher(new URL(path, this.baseUrl), {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
        ...(method === "POST" ? { "Content-Type": "application/json" } : {}),
      },
      ...(method === "POST" ? { body: JSON.stringify(body ?? {}) } : {}),
    });
    let payload: ApiResponse<T>;
    try {
      payload = await response.json() as ApiResponse<T>;
    } catch {
      throw new Error(`SALLAM E2EE relay returned invalid JSON (HTTP ${response.status}).`);
    }
    if (!response.ok || !payload.success || payload.data === undefined) {
      const error = new Error(payload.error?.message ?? `SALLAM E2EE relay request failed (HTTP ${response.status}).`);
      if (payload.error?.code) Object.assign(error, { code: payload.error.code });
      throw error;
    }
    return payload.data;
  }

  assignDeviceSlot(): Promise<{ protocolDeviceId: number }> {
    return this.request("/api/v1/e2ee/devices/slot", "POST", {});
  }

  registerDeviceKeys(input: RegisterDeviceKeysInput): Promise<{
    protocolDeviceId: number;
    availablePrekeys: { ec: number; kem: number };
  }> {
    return this.request("/api/v1/e2ee/devices/keys", "POST", input);
  }

  async getConversationBundles(
    conversationId: string,
    options: { claimPrekeys?: boolean; deviceIds?: string[] } = {},
  ): Promise<RelayDeviceBundle[]> {
    const data = await this.request<
      { protocolVersion: number; bundles: RelayDeviceBundle[] } | RelayDeviceBundle[]
    >(
      `/api/v1/e2ee/conversations/${encodeURIComponent(conversationId)}/bundles`,
      "POST",
      options,
    );
    return Array.isArray(data) ? data : (Array.isArray(data?.bundles) ? data.bundles : []);
  }

  sendEnvelopes(
    conversationId: string,
    clientEnvelopeId: string,
    envelopes: Array<{ recipientDeviceId: string; ciphertext: string }>,
    isForwarded = false,
    options: { kind?: "TEXT" | "IMAGE" | "VIDEO" | "AUDIO" | "VOICE" | "FILE"; uploadId?: string } = {},
  ): Promise<{ messageId: string; accepted: number; envelopeIds: string[] }> {
    return this.request(
      `/api/v1/e2ee/conversations/${encodeURIComponent(conversationId)}/envelopes`,
      "POST",
      {
        clientEnvelopeId, protocolVersion: 1, envelopes,
        ...(isForwarded ? { isForwarded: true } : {}),
        ...(options.kind ? { kind: options.kind } : {}),
        ...(options.uploadId ? { uploadId: options.uploadId } : {}),
      },
    );
  }

  listPendingEnvelopes(): Promise<RelayEnvelope[]> {
    return this.request("/api/v1/e2ee/envelopes/pending", "GET");
  }

  listConversationEnvelopes(conversationId: string): Promise<RelayEnvelope[]> {
    return this.request(
      `/api/v1/e2ee/conversations/${encodeURIComponent(conversationId)}/envelopes`,
      "GET",
    );
  }

  acknowledgeEnvelopes(envelopeIds: string[]): Promise<{ acknowledged: number }> {
    return this.request("/api/v1/e2ee/envelopes/ack", "POST", { envelopeIds });
  }
}
