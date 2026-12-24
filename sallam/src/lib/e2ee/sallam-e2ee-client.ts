import {
  ProtocolAddress,
  createSignalProtocolClient,
  keys,
} from "@open-e2ee/signal-protocol-sdk";
export type { SallamE2EEMediaPayload } from "./media-crypto";
import { inMemoryStore } from "@open-e2ee/signal-protocol-sdk/local/store/memory";
import { indexedDbStore } from "@open-e2ee/signal-protocol-sdk/local/store/web";
import { webSqliteStore } from "@open-e2ee/signal-protocol-sdk/local/store/web-sqlite";

type ProtocolClient = Awaited<ReturnType<typeof createSignalProtocolClient>>;
type StorageAdapter =
  | ReturnType<typeof inMemoryStore>
  | Awaited<ReturnType<typeof indexedDbStore>>
  | Awaited<ReturnType<typeof webSqliteStore>>;

export type RelayDeviceBundle = {
  userId: string;
  deviceId: string;
  protocolVersion: 1;
  registrationId: number;
  protocolDeviceId: number;
  publicBundle: Record<string, unknown>;
  ecOneTimePreKey: { keyId: number; publicKey: string } | null;
  kemOneTimePreKey: { keyId: number; publicKey: string; signature: string } | null;
};

export type RelayEnvelope = {
  id: string;
  messageId: string;
  conversationId: string;
  senderUserId: string;
  senderDeviceId: string;
  senderProtocolDeviceId: number;
  protocolVersion: 1;
  ciphertext: string;
  createdAt: string;
};

export type RegisterDeviceKeysInput = {
  protocolVersion: 1;
  registrationId: number;
  publicBundle: Record<string, unknown>;
  oneTimePreKeys: Array<
    | { type: "EC"; keyId: number; publicKey: string }
    | { type: "KEM"; keyId: number; publicKey: string; signature: string }
  >;
};

export interface SallamE2EERelayApi {
  assignDeviceSlot(): Promise<{ protocolDeviceId: number }>;
  registerDeviceKeys(input: RegisterDeviceKeysInput): Promise<{
    protocolDeviceId: number;
    availablePrekeys: { ec: number; kem: number };
  }>;
  getConversationBundles(
    conversationId: string,
    options?: { claimPrekeys?: boolean; deviceIds?: string[] },
  ): Promise<RelayDeviceBundle[]>;
  sendEnvelopes(
    conversationId: string,
    clientEnvelopeId: string,
    envelopes: Array<{ recipientDeviceId: string; ciphertext: string }>,
    isForwarded?: boolean,
    options?: { kind?: "TEXT" | "IMAGE" | "VIDEO" | "AUDIO" | "VOICE" | "FILE"; uploadId?: string },
  ): Promise<{ messageId: string; accepted: number; envelopeIds: string[] }>;
  listPendingEnvelopes(): Promise<RelayEnvelope[]>;
  listConversationEnvelopes(conversationId: string): Promise<RelayEnvelope[]>;
  acknowledgeEnvelopes(envelopeIds: string[]): Promise<{ acknowledged: number }>;
}

export type SallamE2EEClientOptions = {
  userId: string;
  api: SallamE2EERelayApi;
  storage?: StorageAdapter;
  prekeyBatchSize?: number;
};

type CachedConversationDevice = Pick<RelayDeviceBundle, "deviceId" | "userId" | "protocolDeviceId">;

function conversationDeviceCacheKey(userId: string, conversationId: string): string {
  return `sallam-e2ee-devices:${encodeURIComponent(userId)}:${conversationId}`;
}

function isCachedConversationDevice(value: unknown): value is CachedConversationDevice {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const item = value as Record<string, unknown>;
  return typeof item.deviceId === "string" && typeof item.userId === "string" &&
    Number.isInteger(item.protocolDeviceId) && Number(item.protocolDeviceId) >= 1;
}

function readConversationDeviceCache(userId: string, conversationId: string): CachedConversationDevice[] | null {
  if (typeof localStorage === "undefined") return null;
  try {
    const raw = localStorage.getItem(conversationDeviceCacheKey(userId, conversationId));
    if (!raw) return null;
    const value = JSON.parse(raw) as unknown;
    if (!Array.isArray(value) || !value.every(isCachedConversationDevice)) return null;
    return value;
  } catch {
    return null;
  }
}

function writeConversationDeviceCache(userId: string, conversationId: string, devices: CachedConversationDevice[]): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(conversationDeviceCacheKey(userId, conversationId), JSON.stringify(devices));
  } catch {
    // The in-memory cache remains available when browser storage is disabled or full.
  }
}

function clearConversationDeviceCache(userId: string, conversationId: string): void {
  if (typeof localStorage === "undefined") return;
  try { localStorage.removeItem(conversationDeviceCacheKey(userId, conversationId)); } catch { /* storage is optional */ }
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let index = 0; index < bytes.length; index += 1) binary += String.fromCharCode(bytes[index]!);
  return btoa(binary);
}

function base64ToBytes(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function encodeWireValue(value: unknown): unknown {
  if (value instanceof Uint8Array) return { __sallamBytes: bytesToBase64(value) };
  if (value instanceof ArrayBuffer) return { __sallamBytes: bytesToBase64(new Uint8Array(value)) };
  if (Array.isArray(value)) return value.map(encodeWireValue);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, encodeWireValue(item)]),
    );
  }
  return value;
}

function decodeWireValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(decodeWireValue);
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    if (typeof record.__sallamBytes === "string" && Object.keys(record).length === 1) {
      return base64ToBytes(record.__sallamBytes);
    }
    return Object.fromEntries(
      Object.entries(record).map(([key, item]) => [key, decodeWireValue(item)]),
    );
  }
  return value;
}

function randomPreKeyStartId(): number {
  const bytes = crypto.getRandomValues(new Uint32Array(1));
  return (bytes[0]! % 900_000_000) + 100_000_000;
}

function nextPreKeyId(existing: Array<{ keyId: number }>): number {
  if (existing.length === 0) return randomPreKeyStartId();
  return Math.max(...existing.map((item) => item.keyId)) + 1;
}

function toPublicBundle(
  protocolDeviceId: number,
  registrationId: number,
  identity: Awaited<ReturnType<StorageAdapter["getIdentityKey"]>>,
  ecSignedPreKey: NonNullable<Awaited<ReturnType<StorageAdapter["getEcSignedPreKey"]>>>,
  kemLastResortPreKey: NonNullable<Awaited<ReturnType<StorageAdapter["getKyberPreKey"]>>>,
): Record<string, unknown> {
  if (!identity) throw new Error("Local protocol identity is missing");
  return encodeWireValue({
    deviceId: protocolDeviceId,
    registrationId,
    identity: keys.createCompositeIdentityV1(identity),
    ecSignedPreKey: {
      keyId: ecSignedPreKey.keyId,
      publicKey: ecSignedPreKey.publicKey,
      signature: ecSignedPreKey.signature,
    },
    kemLastResortPreKey: {
      keyId: kemLastResortPreKey.keyId,
      publicKey: kemLastResortPreKey.publicKey,
      signature: kemLastResortPreKey.signature,
    },
  }) as Record<string, unknown>;
}

export class SallamE2EEClient {
  readonly userId: string;
  readonly protocolDeviceId: number;
  readonly storage: StorageAdapter;
  readonly protocol: ProtocolClient;
  private readonly api: SallamE2EERelayApi;
  private readonly decryptedMessages = new Map<string, string>();
  private readonly decryptingMessages = new Map<string, Promise<string>>();
  private readonly conversationDevicesCache = new Map<string, CachedConversationDevice[]>();
  private readonly confirmedSessionAddresses = new Set<string>();
  private readonly conversationSessionAddresses = new Map<string, Set<string>>();

  private constructor(args: {
    userId: string;
    protocolDeviceId: number;
    storage: StorageAdapter;
    protocol: ProtocolClient;
    api: SallamE2EERelayApi;
  }) {
    this.userId = args.userId;
    this.protocolDeviceId = args.protocolDeviceId;
    this.storage = args.storage;
    this.protocol = args.protocol;
    this.api = args.api;
  }

  static async create(options: SallamE2EEClientOptions): Promise<SallamE2EEClient> {
    const batchSize = options.prekeyBatchSize ?? 100;
    if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 100) {
      throw new Error("Prekey batch size must be between 1 and 100.");
    }

    const assigned = await options.api.assignDeviceSlot();
    if (!Number.isInteger(assigned.protocolDeviceId) || assigned.protocolDeviceId < 1 || assigned.protocolDeviceId > 5) {
      throw new Error("Relay returned an invalid server-assigned protocol device slot.");
    }

    const storage = options.storage ?? await indexedDbStore();
    const protocol = await createSignalProtocolClient({
      identity: { userId: options.userId, deviceId: assigned.protocolDeviceId },
      adapters: { storage },
      logger: {},
    });

    try {
      const identity = await storage.getIdentityKey("aci");
      if (!identity) throw new Error("Protocol client did not initialize a local identity.");

      let ecSignedPreKey = await storage.getEcSignedPreKey(undefined, "aci");
      if (!ecSignedPreKey) {
        ecSignedPreKey = await keys.generateEcSignedPreKey(identity, await keys.generateEcSignedPreKeyId());
        await storage.storeEcSignedPreKey(ecSignedPreKey, "aci");
      }

      let kemLastResortPreKey = await storage.getKyberPreKey("aci");
      if (!kemLastResortPreKey) {
        kemLastResortPreKey = await keys.generateKyberLastResortPreKey(identity, 1);
        await storage.storeKyberPreKey(kemLastResortPreKey, "aci");
      }

      let ecPrekeys = await storage.getEcOneTimePreKeys("aci");
      if (ecPrekeys.length < batchSize) {
        const generated = await keys.generateEcOneTimePreKeys(
          batchSize - ecPrekeys.length,
          nextPreKeyId(ecPrekeys),
        );
        await storage.storeEcOneTimePreKeys(generated, "aci");
        ecPrekeys = [...ecPrekeys, ...generated];
      }

      let kemPrekeys = await storage.getKemOneTimePreKeys("aci");
      if (kemPrekeys.length < batchSize) {
        const generated = await keys.generateKemOneTimePreKeys(
          identity,
          batchSize - kemPrekeys.length,
          nextPreKeyId(kemPrekeys),
        );
        await storage.storeKemOneTimePreKeys(generated, "aci");
        kemPrekeys = [...kemPrekeys, ...generated];
      }

      const publicBundle = toPublicBundle(
        assigned.protocolDeviceId,
        identity.registrationId,
        identity,
        ecSignedPreKey,
        kemLastResortPreKey,
      );
      const register = async (
        ecKeys: typeof ecPrekeys,
        kemKeys: typeof kemPrekeys,
      ) => options.api.registerDeviceKeys({
        protocolVersion: 1,
        registrationId: identity.registrationId,
        publicBundle,
        oneTimePreKeys: [
          ...ecKeys.slice(-batchSize).map((key) => ({
            type: "EC" as const,
            keyId: key.keyId,
            publicKey: key.publicKey,
          })),
          ...kemKeys.slice(-batchSize).map((key) => ({
            type: "KEM" as const,
            keyId: key.keyId,
            publicKey: key.publicKey,
            signature: key.signature,
          })),
        ],
      });

      let inventory = await register(ecPrekeys, kemPrekeys);
      if (inventory.protocolDeviceId !== assigned.protocolDeviceId) {
        throw new Error("Relay key registration returned a different protocol device slot.");
      }

      const additionalEcCount = Math.max(0, batchSize - inventory.availablePrekeys.ec);
      const additionalKemCount = Math.max(0, batchSize - inventory.availablePrekeys.kem);
      if (additionalEcCount > 0 || additionalKemCount > 0) {
        const additionalEc = additionalEcCount > 0
          ? await keys.generateEcOneTimePreKeys(additionalEcCount, nextPreKeyId(ecPrekeys))
          : [];
        const additionalKem = additionalKemCount > 0
          ? await keys.generateKemOneTimePreKeys(identity, additionalKemCount, nextPreKeyId(kemPrekeys))
          : [];
        if (additionalEc.length) await storage.storeEcOneTimePreKeys(additionalEc, "aci");
        if (additionalKem.length) await storage.storeKemOneTimePreKeys(additionalKem, "aci");
        inventory = await register(additionalEc, additionalKem);
      }

      return new SallamE2EEClient({
        userId: options.userId,
        protocolDeviceId: assigned.protocolDeviceId,
        storage,
        protocol,
        api: options.api,
      });
    } catch (error) {
      await protocol.stop().catch(() => undefined);
      throw error;
    }
  }

  forgetDecryptedMessage(messageId: string): void {
    this.decryptedMessages.delete(messageId);
  }

  invalidateConversationDevices(conversationId: string): void {
    const addresses = this.conversationSessionAddresses.get(conversationId);
    if (addresses) {
      for (const address of addresses) this.confirmedSessionAddresses.delete(address);
      this.conversationSessionAddresses.delete(conversationId);
    } else {
      const devices = this.conversationDevicesCache.get(conversationId) ?? readConversationDeviceCache(this.userId, conversationId);
      for (const device of devices ?? []) this.confirmedSessionAddresses.delete(`${device.userId}:${device.protocolDeviceId}`);
    }
    this.conversationDevicesCache.delete(conversationId);
    clearConversationDeviceCache(this.userId, conversationId);
  }

  async prepareEncryptedMessage(
    conversationId: string,
    plaintext: string,
    clientEnvelopeId = crypto.randomUUID(),
  ): Promise<{ clientEnvelopeId: string; envelopes: Array<{ recipientDeviceId: string; ciphertext: string }> }> {
    // Persist only public device routing metadata. Signal sessions and private
    // ratchet state remain in the protocol store; this cache avoids a bundle-list
    // HTTP round-trip on every message and survives a page reload.
    let devices = this.conversationDevicesCache.get(conversationId) ??
      readConversationDeviceCache(this.userId, conversationId);
    if (devices === null) {
      const bundles = await this.api.getConversationBundles(conversationId, {});
      devices = bundles.map(({ deviceId, userId, protocolDeviceId }) => ({ deviceId, userId, protocolDeviceId }));
      this.conversationDevicesCache.set(conversationId, devices);
      writeConversationDeviceCache(this.userId, conversationId, devices);
    } else {
      this.conversationDevicesCache.set(conversationId, devices);
    }
    const conversationAddresses = this.conversationSessionAddresses.get(conversationId) ?? new Set<string>();
    const sessionStates = await Promise.all(devices.map(async (device) => {
      const key = `${device.userId}:${device.protocolDeviceId}`;
      conversationAddresses.add(key);
      if (this.confirmedSessionAddresses.has(key)) return true;
      const hasSession = await this.protocol.hasSession(ProtocolAddress.create(device.userId, device.protocolDeviceId));
      if (hasSession) this.confirmedSessionAddresses.add(key);
      return hasSession;
    }));
    this.conversationSessionAddresses.set(conversationId, conversationAddresses);
    const missing: CachedConversationDevice[] = devices.filter((_, index) => !sessionStates[index]);

    if (missing.length) {
      const claimed = await this.api.getConversationBundles(conversationId, {
        claimPrekeys: true,
        deviceIds: missing.map((device) => device.deviceId),
      });
      const claimedById = new Map(claimed.map((device) => [device.deviceId, device]));
      for (const device of missing) {
        const bundle = claimedById.get(device.deviceId);
        if (!bundle) throw new Error("Relay did not return a prekey bundle for an active device.");
        const publicBundle = decodeWireValue(bundle.publicBundle) as Record<string, unknown>;
        const preKeyBundle = {
          ...publicBundle,
          registrationId: bundle.registrationId,
          deviceId: bundle.protocolDeviceId,
          ...(bundle.ecOneTimePreKey ? {
            ecOneTimePreKey: {
              keyId: bundle.ecOneTimePreKey.keyId,
              publicKey: typeof bundle.ecOneTimePreKey.publicKey === "string"
                ? bundle.ecOneTimePreKey.publicKey
                : bytesToBase64(bundle.ecOneTimePreKey.publicKey),
            },
          } : {}),
          ...(bundle.kemOneTimePreKey ? {
            kemOneTimePreKey: {
              keyId: bundle.kemOneTimePreKey.keyId,
              publicKey: typeof bundle.kemOneTimePreKey.publicKey === "string"
                ? bundle.kemOneTimePreKey.publicKey
                : bytesToBase64(bundle.kemOneTimePreKey.publicKey),
              signature: typeof bundle.kemOneTimePreKey.signature === "string"
                ? bundle.kemOneTimePreKey.signature
                : bytesToBase64(bundle.kemOneTimePreKey.signature),
            },
          } : {}),
        };
        const address = ProtocolAddress.create(bundle.userId, bundle.protocolDeviceId);
        await this.protocol.establishSession(address, preKeyBundle as Parameters<ProtocolClient["establishSession"]>[1]);
        const sessionKey = `${device.userId}:${device.protocolDeviceId}`;
        this.confirmedSessionAddresses.add(sessionKey);
        conversationAddresses.add(sessionKey);
      }
    }

    // Ratchet encryption is independent per recipient device. Run it in parallel
    // so multi-device accounts do not pay one crypto round-trip per device.
    const envelopes = await Promise.all(devices.map(async (device) => {
      const address = ProtocolAddress.create(device.userId, device.protocolDeviceId);
      const ciphertext = await this.protocol.encryptMessage(address, plaintext);
      const serialized = JSON.stringify(encodeWireValue(ciphertext));
      return {
        recipientDeviceId: device.deviceId,
        ciphertext: bytesToBase64(new TextEncoder().encode(serialized)),
      };
    }));
    return { clientEnvelopeId, envelopes };
  }

  async submitPreparedMessage(
    conversationId: string,
    prepared: { clientEnvelopeId: string; envelopes: Array<{ recipientDeviceId: string; ciphertext: string }> },
    isForwarded = false,
    options: { kind?: "TEXT" | "IMAGE" | "VIDEO" | "AUDIO" | "VOICE" | "FILE"; uploadId?: string } = {},
  ): Promise<{ messageId: string; accepted: number; envelopeIds: string[] }> {
    return this.api.sendEnvelopes(conversationId, prepared.clientEnvelopeId, prepared.envelopes, isForwarded, options);
  }

  async decryptEnvelope(envelope: RelayEnvelope): Promise<string> {
    const cached = this.decryptedMessages.get(envelope.messageId);
    if (cached !== undefined) {
      void this.api.acknowledgeEnvelopes([envelope.id]).catch(() => undefined);
      return cached;
    }
    const inFlight = this.decryptingMessages.get(envelope.messageId);
    if (inFlight) {
      const plaintext = await inFlight;
      void this.api.acknowledgeEnvelopes([envelope.id]).catch(() => undefined);
      return plaintext;
    }
    const decrypting = (async () => {
      const serialized = new TextDecoder().decode(base64ToBytes(envelope.ciphertext));
      const ciphertext = decodeWireValue(JSON.parse(serialized));
      const address = ProtocolAddress.create(envelope.senderUserId, envelope.senderProtocolDeviceId);
      return this.protocol.decryptMessage(
        address,
        ciphertext as Parameters<ProtocolClient["decryptMessage"]>[1],
      );
    })();
    this.decryptingMessages.set(envelope.messageId, decrypting);
    try {
      const plaintext = await decrypting;
      this.decryptedMessages.set(envelope.messageId, plaintext);
      void this.api.acknowledgeEnvelopes([envelope.id]).catch(() => undefined);
      return plaintext;
    } finally {
      this.decryptingMessages.delete(envelope.messageId);
    }
  }

  async loadConversationHistory(conversationId: string, knownMessageIds: ReadonlySet<string> = new Set()): Promise<Array<{ envelopeId: string; messageId: string; conversationId: string; senderUserId: string; createdAt: string; plaintext: string }>> {
    const envelopes = await this.api.listConversationEnvelopes(conversationId);
    const decrypted: Array<{ envelopeId: string; messageId: string; conversationId: string; senderUserId: string; createdAt: string; plaintext: string }> = [];
    for (const envelope of envelopes) {
      if (knownMessageIds.has(envelope.messageId)) continue;
      try {
        const plaintext = await this.decryptEnvelope(envelope);
        decrypted.push({
          envelopeId: envelope.id,
          messageId: envelope.messageId,
          conversationId: envelope.conversationId,
          senderUserId: envelope.senderUserId,
          createdAt: envelope.createdAt,
          plaintext,
        });
      } catch (error) {
        console.warn('SALLAM skipped an encrypted history envelope that could not be decrypted:', error);
      }
    }
    return decrypted;
  }

  async receivePending(): Promise<Array<{ envelopeId: string; messageId: string; conversationId: string; senderUserId: string; createdAt: string; plaintext: string }>> {
    const pending = await this.api.listPendingEnvelopes();
    const decrypted: Array<{ envelopeId: string; messageId: string; conversationId: string; senderUserId: string; createdAt: string; plaintext: string }> = [];
    for (const envelope of pending) {
      const plaintext = await this.decryptEnvelope(envelope);
      decrypted.push({
        envelopeId: envelope.id,
        messageId: envelope.messageId,
        conversationId: envelope.conversationId,
        senderUserId: envelope.senderUserId,
        createdAt: envelope.createdAt,
        plaintext,
      });
    }
    return decrypted;
  }

  async stop(): Promise<void> {
    await this.protocol.stop();
  }
}

export const sallamE2EEWire = { encode: encodeWireValue, decode: decodeWireValue };
