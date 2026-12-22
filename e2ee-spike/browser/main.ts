import {
  ProtocolAddress,
  createSignalProtocolClient,
  keys,
} from "@open-e2ee/signal-protocol-sdk";
import { indexedDbStore } from "@open-e2ee/signal-protocol-sdk/local/store/web";

type ProtocolClient = Awaited<ReturnType<typeof createSignalProtocolClient>>;
type ProtocolStore = Awaited<ReturnType<typeof indexedDbStore>>;

let client: ProtocolClient | null = null;
let storage: ProtocolStore | null = null;
let currentUserId: string | null = null;

function encode(value: unknown): unknown {
  if (value instanceof Uint8Array) return { __sallamBytes: Array.from(value) };
  if (value instanceof ArrayBuffer) return { __sallamBytes: Array.from(new Uint8Array(value)) };
  if (Array.isArray(value)) return value.map(encode);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, encode(item)]));
  }
  return value;
}

function decode(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(decode);
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    if (Array.isArray(record.__sallamBytes)) return new Uint8Array(record.__sallamBytes as number[]);
    return Object.fromEntries(Object.entries(record).map(([key, item]) => [key, decode(item)]));
  }
  return value;
}

function serialize(value: unknown): string {
  return JSON.stringify(encode(value));
}

function deserialize<T>(value: string): T {
  return decode(JSON.parse(value)) as T;
}

async function start(userId: string): Promise<void> {
  if (client) await client.stop();
  storage = await indexedDbStore();
  client = await createSignalProtocolClient({
    identity: { userId, deviceId: 1 },
    adapters: { storage },
    logger: {},
  });
  currentUserId = userId;
  document.querySelector("#status")!.textContent = `ready: ${userId}`;
}

async function exportPublicBundle(): Promise<string> {
  if (!client || !storage) throw new Error("Harness client is not started");
  const identity = await storage.getIdentityKey("aci");
  if (!identity) throw new Error("Local identity key is missing");
  const signedPreKey = await keys.generateEcSignedPreKey(identity, 1);
  const kemPreKey = await keys.generateKyberLastResortPreKey(identity, 1);
  await storage.storeEcSignedPreKey(signedPreKey, "aci");
  await storage.storeKyberPreKey(kemPreKey, "aci");

  return serialize({
    registrationId: identity.registrationId,
    deviceId: client.deviceId,
    identity: keys.createCompositeIdentityV1(identity),
    ecSignedPreKey: {
      keyId: signedPreKey.keyId,
      publicKey: signedPreKey.publicKey,
      signature: signedPreKey.signature,
    },
    kemLastResortPreKey: {
      keyId: kemPreKey.keyId,
      publicKey: kemPreKey.publicKey,
      signature: kemPreKey.signature,
    },
  });
}

async function establish(peerUserId: string, peerDeviceId: number, bundleJson: string): Promise<void> {
  if (!client) throw new Error("Harness client is not started");
  await client.establishSession(
    ProtocolAddress.create(peerUserId, peerDeviceId),
    deserialize(bundleJson),
  );
}

async function encrypt(peerUserId: string, peerDeviceId: number, plaintext: string): Promise<string> {
  if (!client) throw new Error("Harness client is not started");
  const address = ProtocolAddress.create(peerUserId, peerDeviceId);
  const ciphertext = await client.encryptMessage(address, plaintext);
  return serialize(ciphertext);
}

async function decrypt(senderUserId: string, senderDeviceId: number, ciphertextJson: string): Promise<string> {
  if (!client) throw new Error("Harness client is not started");
  return client.decryptMessage(
    ProtocolAddress.create(senderUserId, senderDeviceId),
    deserialize(ciphertextJson),
  );
}

async function stop(): Promise<void> {
  if (client) await client.stop();
  client = null;
  storage = null;
  document.querySelector("#status")!.textContent = "stopped";
}

declare global {
  interface Window {
    sallamE2eeHarness: {
      start(userId: string): Promise<void>;
      exportPublicBundle(): Promise<string>;
      establish(peerUserId: string, peerDeviceId: number, bundleJson: string): Promise<void>;
      encrypt(peerUserId: string, peerDeviceId: number, plaintext: string): Promise<string>;
      decrypt(senderUserId: string, senderDeviceId: number, ciphertextJson: string): Promise<string>;
      stop(): Promise<void>;
      currentUserId(): string | null;
    };
  }
}

window.sallamE2eeHarness = {
  start,
  exportPublicBundle,
  establish,
  encrypt,
  decrypt,
  stop,
  currentUserId: () => currentUserId,
};
