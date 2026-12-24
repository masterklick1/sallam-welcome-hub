import { describe, expect, it } from "vitest";
import { inMemoryStore } from "@open-e2ee/signal-protocol-sdk/local/store/memory";
import {
  SallamE2EEClient,
  type RegisterDeviceKeysInput,
  type RelayDeviceBundle,
  type RelayEnvelope,
  type SallamE2EERelayApi,
} from "./sallam-e2ee-client";
import {
  decryptMediaBlob,
  encryptMediaFile,
  mediaBase64ToBytes,
  mediaBytesToBase64,
  parseSallamE2EEMediaPayload,
} from "./media-crypto";

const USER_A = "00000000-0000-4000-8000-0000000000a1";
const USER_B = "00000000-0000-4000-8000-0000000000b1";
const DEVICE_A = "00000000-0000-4000-8000-0000000000a2";
const DEVICE_B = "00000000-0000-4000-8000-0000000000b2";
const CONVERSATION = "00000000-0000-4000-8000-0000000000c1";
const UPLOAD_ID = "00000000-0000-4000-8000-0000000000d1";

type RegisteredDevice = {
  deviceId: string;
  userId: string;
  protocolVersion: 1;
  registrationId: number;
  protocolDeviceId: number;
  publicBundle: Record<string, unknown>;
  ecOneTimePreKey: { keyId: number; publicKey: string };
  kemOneTimePreKey: { keyId: number; publicKey: string; signature: string };
};

function createInMemoryRelay() {
  const devices = new Map<string, RegisteredDevice>();
  let lastEnvelope: RelayEnvelope | null = null;
  let sentOptions: { kind?: string; uploadId?: string } | null = null;

  const apiFor = (userId: string): SallamE2EERelayApi => ({
    assignDeviceSlot: async () => ({ protocolDeviceId: 1 }),
    registerDeviceKeys: async (input: RegisterDeviceKeysInput) => {
      const ec = input.oneTimePreKeys.find((item) => item.type === "EC");
      const kem = input.oneTimePreKeys.find((item) => item.type === "KEM");
      if (!ec || !kem) throw new Error("The Signal client did not register both prekey families.");
      devices.set(userId, {
        deviceId: userId === USER_A ? DEVICE_A : DEVICE_B,
        userId,
        protocolVersion: 1,
        registrationId: input.registrationId,
        protocolDeviceId: 1,
        publicBundle: input.publicBundle,
        ecOneTimePreKey: { keyId: ec.keyId, publicKey: ec.publicKey },
        kemOneTimePreKey: { keyId: kem.keyId, publicKey: kem.publicKey, signature: kem.signature },
      });
      return { protocolDeviceId: 1, availablePrekeys: { ec: 100, kem: 100 } };
    },
    getConversationBundles: async (_conversationId, options) => {
      const targetUserId = userId === USER_A ? USER_B : USER_A;
      const device = devices.get(targetUserId);
      if (!device) return [];
      const bundle: RelayDeviceBundle = {
        ...device,
        ...(options?.claimPrekeys ? {} : { ecOneTimePreKey: null, kemOneTimePreKey: null }),
      } as RelayDeviceBundle;
      return options?.claimPrekeys ? [bundle] : [{ ...bundle, ecOneTimePreKey: null, kemOneTimePreKey: null }];
    },
    sendEnvelopes: async (conversationId, _clientEnvelopeId, envelopes, _isForwarded, options) => {
      sentOptions = options ?? null;
      const messageId = crypto.randomUUID();
      const first = envelopes[0];
      if (!first) throw new Error("No Signal envelope was produced.");
      lastEnvelope = {
        id: crypto.randomUUID(),
        messageId,
        conversationId,
        senderUserId: userId,
        senderDeviceId: userId === USER_A ? DEVICE_A : DEVICE_B,
        senderProtocolDeviceId: 1,
        protocolVersion: 1,
        ciphertext: first.ciphertext,
        createdAt: new Date().toISOString(),
      };
      return { messageId, accepted: envelopes.length, envelopeIds: [lastEnvelope.id] };
    },
    listPendingEnvelopes: async () => lastEnvelope ? [lastEnvelope] : [],
    listConversationEnvelopes: async () => lastEnvelope ? [lastEnvelope] : [],
    acknowledgeEnvelopes: async (ids) => ({ acknowledged: ids.length }),
  });

  return {
    apiFor,
    getLastEnvelope: () => lastEnvelope,
    getSentOptions: () => sentOptions,
  };
}

describe("SALLAM E2EE media two-client round trip", () => {
  it("sends an AES-GCM media key inside a real Signal envelope and decrypts the file on the second client", async () => {
    const relay = createInMemoryRelay();
    const receiver = await SallamE2EEClient.create({
      userId: USER_B,
      api: relay.apiFor(USER_B),
      storage: inMemoryStore(),
      prekeyBatchSize: 5,
    });
    const sender = await SallamE2EEClient.create({
      userId: USER_A,
      api: relay.apiFor(USER_A),
      storage: inMemoryStore(),
      prekeyBatchSize: 5,
    });

    try {
      const original = new File(["two-user encrypted attachment payload"], "private-photo.jpg", { type: "image/jpeg" });
      const encryptedFile = await encryptMediaFile(original);
      const mediaPayload = JSON.stringify({
        v: 1,
        type: "media",
        text: "secure caption",
        mediaKey: mediaBytesToBase64(encryptedFile.rawKey),
        iv: mediaBytesToBase64(encryptedFile.iv),
        fileName: original.name,
        mimeType: original.type,
        sizeBytes: original.size,
        kind: "IMAGE",
      });
      encryptedFile.rawKey.fill(0);

      const prepared = await sender.prepareEncryptedMessage(CONVERSATION, mediaPayload, "message-media-two-user-01");
      const sent = await sender.submitPreparedMessage(CONVERSATION, prepared, false, { kind: "IMAGE", uploadId: UPLOAD_ID });
      const envelope = relay.getLastEnvelope();
      expect(sent.accepted).toBe(1);
      expect(envelope).not.toBeNull();
      expect(relay.getSentOptions()).toEqual({ kind: "IMAGE", uploadId: UPLOAD_ID });

      const receivedPlaintext = await receiver.decryptEnvelope(envelope!);
      const receivedPayload = parseSallamE2EEMediaPayload(receivedPlaintext);
      expect(receivedPayload).toMatchObject({
        text: "secure caption",
        fileName: "private-photo.jpg",
        mimeType: "image/jpeg",
        kind: "IMAGE",
        sizeBytes: original.size,
      });
      expect(receivedPayload).not.toBeNull();

      const decryptedFile = await decryptMediaBlob(
        await encryptedFile.encryptedBlob.arrayBuffer(),
        mediaBase64ToBytes(receivedPayload!.mediaKey),
        mediaBase64ToBytes(receivedPayload!.iv),
        receivedPayload!.mimeType,
      );
      expect(await decryptedFile.text()).toBe("two-user encrypted attachment payload");
      expect(decryptedFile.type).toBe("image/jpeg");
    } finally {
      await sender.protocol.stop().catch(() => undefined);
      await receiver.protocol.stop().catch(() => undefined);
    }
  });
});
