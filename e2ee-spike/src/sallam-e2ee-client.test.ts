import { afterEach, describe, expect, it } from "vitest";
import { inMemoryStore } from "@open-e2ee/signal-protocol-sdk/local/store/memory";
import {
  SallamE2EEClient,
  type RegisterDeviceKeysInput,
  type RelayDeviceBundle,
  type RelayEnvelope,
  type SallamE2EERelayApi,
} from "./sallam-e2ee-client";

type StoredDevice = {
  userId: string;
  deviceId: string;
  protocolDeviceId: number;
  registrationId: number;
  publicBundle: Record<string, unknown>;
  ecPrekeys: Array<{ keyId: number; publicKey: string }>;
  kemPrekeys: Array<{ keyId: number; publicKey: string; signature: string }>;
};

class MemoryRelay {
  private readonly devices = new Map<string, StoredDevice>();
  private readonly userSlots = new Map<string, number>();
  private readonly conversations = new Map<string, Set<string>>();
  private readonly pending = new Map<string, RelayEnvelope[]>();
  readonly registrationPayloads: RegisterDeviceKeysInput[] = [];

  addConversation(conversationId: string, userIds: string[]): void {
    this.conversations.set(conversationId, new Set(userIds));
  }

  bind(userId: string, deviceId: string): SallamE2EERelayApi {
    return {
      assignDeviceSlot: async () => {
        const existing = this.devices.get(deviceId);
        if (existing) return { protocolDeviceId: existing.protocolDeviceId };
        const next = (this.userSlots.get(userId) ?? 0) + 1;
        if (next > 5) throw new Error("Device limit reached");
        this.userSlots.set(userId, next);
        return { protocolDeviceId: next };
      },
      registerDeviceKeys: async (input) => {
        this.registrationPayloads.push(input);
        const protocolDeviceId = Number(input.publicBundle.deviceId);
        const existing = this.devices.get(deviceId);
        const device: StoredDevice = existing ?? {
          userId,
          deviceId,
          protocolDeviceId,
          registrationId: input.registrationId,
          publicBundle: input.publicBundle,
          ecPrekeys: [],
          kemPrekeys: [],
        };
        if (device.protocolDeviceId !== protocolDeviceId) throw new Error("Protocol slot mismatch");
        device.registrationId = input.registrationId;
        device.publicBundle = input.publicBundle;
        for (const prekey of input.oneTimePreKeys) {
          if (prekey.type === "EC") {
            if (!device.ecPrekeys.some((item) => item.keyId === prekey.keyId)) {
              device.ecPrekeys.push({ keyId: prekey.keyId, publicKey: prekey.publicKey });
            }
          } else if (!device.kemPrekeys.some((item) => item.keyId === prekey.keyId)) {
            device.kemPrekeys.push({
              keyId: prekey.keyId,
              publicKey: prekey.publicKey,
              signature: prekey.signature,
            });
          }
        }
        this.devices.set(deviceId, device);
        return {
          protocolDeviceId,
          availablePrekeys: { ec: device.ecPrekeys.length, kem: device.kemPrekeys.length },
        };
      },
      getConversationBundles: async (conversationId, options = {}) => {
        const members = this.conversations.get(conversationId);
        if (!members?.has(userId)) throw new Error("Conversation access denied");
        const requested = options.deviceIds ? new Set(options.deviceIds) : null;
        const bundles: RelayDeviceBundle[] = [];
        for (const device of this.devices.values()) {
          if (device.deviceId === deviceId || !members.has(device.userId)) continue;
          if (requested && !requested.has(device.deviceId)) continue;
          const ecOneTimePreKey = options.claimPrekeys ? device.ecPrekeys.shift() ?? null : null;
          const kemOneTimePreKey = options.claimPrekeys ? device.kemPrekeys.shift() ?? null : null;
          bundles.push({
            userId: device.userId,
            deviceId: device.deviceId,
            protocolVersion: 1,
            registrationId: device.registrationId,
            protocolDeviceId: device.protocolDeviceId,
            publicBundle: device.publicBundle,
            ecOneTimePreKey,
            kemOneTimePreKey,
          });
        }
        return bundles;
      },
      sendEnvelopes: async (conversationId, _clientEnvelopeId, envelopes) => {
        const sender = this.devices.get(deviceId);
        if (!sender) throw new Error("Sender device is not registered");
        const members = this.conversations.get(conversationId);
        if (!members?.has(userId)) throw new Error("Conversation access denied");
        const envelopeIds: string[] = [];
        for (const item of envelopes) {
          const recipient = this.devices.get(item.recipientDeviceId);
          if (!recipient || !members.has(recipient.userId)) throw new Error("Recipient device is not a member");
          const id = crypto.randomUUID();
          const envelope: RelayEnvelope = {
            id,
            conversationId,
            senderUserId: sender.userId,
            senderDeviceId: sender.deviceId,
            senderProtocolDeviceId: sender.protocolDeviceId,
            protocolVersion: 1,
            ciphertext: item.ciphertext,
            createdAt: new Date().toISOString(),
          };
          this.pending.set(recipient.deviceId, [...(this.pending.get(recipient.deviceId) ?? []), envelope]);
          envelopeIds.push(id);
        }
        return { accepted: envelopeIds.length, envelopeIds };
      },
      listPendingEnvelopes: async () => [...(this.pending.get(deviceId) ?? [])],
      acknowledgeEnvelopes: async (ids) => {
        const existing = this.pending.get(deviceId) ?? [];
        const next = existing.filter((item) => !ids.includes(item.id));
        this.pending.set(deviceId, next);
        return { acknowledged: existing.length - next.length };
      },
    };
  }
}

describe("SALLAM client-to-relay E2EE mapping", () => {
  const clients: SallamE2EEClient[] = [];

  afterEach(async () => {
    await Promise.all(clients.splice(0).map((client) => client.stop()));
  });

  it("registers public-only EC/KEM keys and exchanges encrypted messages in both directions", async () => {
    const relay = new MemoryRelay();
    const conversationId = "direct-chat";
    const aliceUserId = "alice";
    const bobUserId = "bob";
    const aliceDeviceId = "00000000-0000-4000-8000-0000000000a1";
    const bobDeviceId = "00000000-0000-4000-8000-0000000000b1";
    relay.addConversation(conversationId, [aliceUserId, bobUserId]);

    const alice = await SallamE2EEClient.create({
      userId: aliceUserId,
      api: relay.bind(aliceUserId, aliceDeviceId),
      storage: inMemoryStore(),
      prekeyBatchSize: 3,
    });
    clients.push(alice);
    const bob = await SallamE2EEClient.create({
      userId: bobUserId,
      api: relay.bind(bobUserId, bobDeviceId),
      storage: inMemoryStore(),
      prekeyBatchSize: 3,
    });
    clients.push(bob);

    expect(alice.protocolDeviceId).toBe(1);
    expect(bob.protocolDeviceId).toBe(1);
    expect(relay.registrationPayloads).toHaveLength(2);
    for (const payload of relay.registrationPayloads) {
      const serialized = JSON.stringify(payload);
      expect(serialized).not.toMatch(/privateKey|secretKey|seed/i);
      expect(payload.oneTimePreKeys.some((item) => item.type === "EC")).toBe(true);
      expect(payload.oneTimePreKeys.some((item) => item.type === "KEM" && item.signature.length > 0)).toBe(true);
    }

    const alicePrepared = await alice.prepareEncryptedMessage(
      conversationId,
      JSON.stringify({ text: "Alice to Bob — encrypted" }),
    );
    expect(alicePrepared.envelopes).toHaveLength(1);
    expect(JSON.stringify(alicePrepared.envelopes)).not.toContain("Alice to Bob");
    await expect(alice.submitPreparedMessage(conversationId, alicePrepared)).resolves.toMatchObject({ accepted: 1 });

    const bobIncoming = await bob.receivePending();
    expect(bobIncoming).toHaveLength(1);
    expect(JSON.parse(bobIncoming[0]!.plaintext)).toEqual({ text: "Alice to Bob — encrypted" });

    const bobPrepared = await bob.prepareEncryptedMessage(
      conversationId,
      JSON.stringify({ text: "Bob to Alice — ratchet continued" }),
    );
    await expect(bob.submitPreparedMessage(conversationId, bobPrepared)).resolves.toMatchObject({ accepted: 1 });

    const aliceIncoming = await alice.receivePending();
    expect(aliceIncoming).toHaveLength(1);
    expect(JSON.parse(aliceIncoming[0]!.plaintext)).toEqual({ text: "Bob to Alice — ratchet continued" });
    expect(await bob.receivePending()).toHaveLength(0);
  });
});
