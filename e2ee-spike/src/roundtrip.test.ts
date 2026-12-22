import "fake-indexeddb/auto";
import { afterEach, describe, expect, it } from "vitest";
import {
  ProtocolAddress,
  createSignalProtocolClient,
  keys,
} from "@open-e2ee/signal-protocol-sdk";
import { inMemoryStore } from "@open-e2ee/signal-protocol-sdk/local/store/memory";
import { indexedDbStore } from "@open-e2ee/signal-protocol-sdk/local/store/web";

const DATABASE_NAME = "signal-protocol-storage";

async function clearProtocolDatabase(): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase(DATABASE_NAME);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error ?? new Error("Could not clear protocol test database"));
    request.onblocked = () => reject(new Error("Protocol test database is still open"));
  });
}

async function createPublicBundle(
  storage: Awaited<ReturnType<typeof indexedDbStore>> | ReturnType<typeof inMemoryStore>,
  client: Awaited<ReturnType<typeof createSignalProtocolClient>>,
) {
  const identity = await storage.getIdentityKey("aci");
  if (!identity) throw new Error("Recipient identity key was not initialized");

  const signedPreKey = await keys.generateEcSignedPreKey(identity, 1);
  const kemPreKey = await keys.generateKyberLastResortPreKey(identity, 1);
  await storage.storeEcSignedPreKey(signedPreKey, "aci");
  await storage.storeKyberPreKey(kemPreKey, "aci");

  return {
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
  };
}

afterEach(async () => {
  await clearProtocolDatabase();
});

describe("SALLAM E2EE protocol spike", () => {
  it("establishes a PQXDH session and decrypts a device-to-device message", async () => {
    const aliceStorage = inMemoryStore();
    const bobStorage = inMemoryStore();

    const alice = await createSignalProtocolClient({
      identity: { userId: "sallam-spike-alice", deviceId: 1 },
      adapters: { storage: aliceStorage },
      logger: {},
    });
    const bob = await createSignalProtocolClient({
      identity: { userId: "sallam-spike-bob", deviceId: 1 },
      adapters: { storage: bobStorage },
      logger: {},
    });

    try {
      const bundle = await createPublicBundle(bobStorage, bob);
      const bobAddress = ProtocolAddress.create(bob.userId, bob.deviceId);
      await alice.establishSession(bobAddress, bundle);

      const ciphertext = await alice.encryptMessage(bobAddress, "SALLAM E2EE round-trip");
      expect(ciphertext).toBeDefined();
      expect(JSON.stringify(ciphertext)).not.toContain("SALLAM E2EE round-trip");
      expect(await bob.decryptMessage(alice.address(), ciphertext)).toBe("SALLAM E2EE round-trip");

      const secondCiphertext = await alice.encryptMessage(bobAddress, "second message");
      expect(await bob.decryptMessage(alice.address(), secondCiphertext)).toBe("second message");
    } finally {
      await alice.stop();
      await bob.stop();
    }
  });

  it("restores the sender ratchet from IndexedDB after closing and reopening the client", async () => {
    const aliceStorage = await indexedDbStore();
    const alice = await createSignalProtocolClient({
      identity: { userId: "sallam-persist-sender", deviceId: 1 },
      adapters: { storage: aliceStorage },
      logger: {},
    });
    const bobStorage = inMemoryStore();
    const bob = await createSignalProtocolClient({
      identity: { userId: "sallam-persist-sender-peer", deviceId: 1 },
      adapters: { storage: bobStorage },
      logger: {},
    });

    try {
      const bobAddress = ProtocolAddress.create(bob.userId, bob.deviceId);
      await alice.establishSession(bobAddress, await createPublicBundle(bobStorage, bob));

      const first = await alice.encryptMessage(bobAddress, "before sender restart");
      expect(await bob.decryptMessage(alice.address(), first)).toBe("before sender restart");
      const aliceAddress = alice.address();
      await alice.stop();

      const reopenedStorage = await indexedDbStore();
      const reopenedAlice = await createSignalProtocolClient({
        identity: { userId: "sallam-persist-sender", deviceId: 1 },
        adapters: { storage: reopenedStorage },
        logger: {},
      });
      try {
        const second = await reopenedAlice.encryptMessage(bobAddress, "after sender restart");
        expect(JSON.stringify(second)).not.toContain("after sender restart");
        expect(await bob.decryptMessage(aliceAddress, second)).toBe("after sender restart");
      } finally {
        await reopenedAlice.stop();
      }
    } finally {
      await alice.stop().catch(() => undefined);
      await bob.stop();
    }
  });

  it("restores the recipient ratchet from IndexedDB after receiving, closing, and reopening", async () => {
    const bobStorage = await indexedDbStore();
    const bob = await createSignalProtocolClient({
      identity: { userId: "sallam-persist-recipient", deviceId: 1 },
      adapters: { storage: bobStorage },
      logger: {},
    });
    const aliceStorage = inMemoryStore();
    const alice = await createSignalProtocolClient({
      identity: { userId: "sallam-persist-recipient-peer", deviceId: 1 },
      adapters: { storage: aliceStorage },
      logger: {},
    });

    try {
      const bobAddress = ProtocolAddress.create(bob.userId, bob.deviceId);
      await alice.establishSession(bobAddress, await createPublicBundle(bobStorage, bob));
      const first = await alice.encryptMessage(bobAddress, "before recipient restart");
      expect(await bob.decryptMessage(alice.address(), first)).toBe("before recipient restart");
      const aliceAddress = alice.address();
      await bob.stop();

      const reopenedStorage = await indexedDbStore();
      const reopenedBob = await createSignalProtocolClient({
        identity: { userId: "sallam-persist-recipient", deviceId: 1 },
        adapters: { storage: reopenedStorage },
        logger: {},
      });
      try {
        const second = await alice.encryptMessage(bobAddress, "after recipient restart");
        expect(await reopenedBob.decryptMessage(aliceAddress, second)).toBe("after recipient restart");
      } finally {
        await reopenedBob.stop();
      }
    } finally {
      await bob.stop().catch(() => undefined);
      await alice.stop();
    }
  });
});
