import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import {
  ProtocolAddress,
  createSignalProtocolClient,
  keys,
} from "@open-e2ee/signal-protocol-sdk";
import { inMemoryStore } from "@open-e2ee/signal-protocol-sdk/local/store/memory";
import { indexedDbStore } from "@open-e2ee/signal-protocol-sdk/local/store/web";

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
      const bobIdentity = await bobStorage.getIdentityKey("aci");
      expect(bobIdentity).not.toBeNull();
      if (!bobIdentity) throw new Error("Bob identity key was not initialized");

      const signedPreKey = await keys.generateEcSignedPreKey(bobIdentity, 1);
      const kemPreKey = await keys.generateKyberLastResortPreKey(bobIdentity, 1);
      await bobStorage.storeEcSignedPreKey(signedPreKey, "aci");
      await bobStorage.storeKyberPreKey(kemPreKey, "aci");

      const bundle = {
        registrationId: bobIdentity.registrationId,
        deviceId: bob.deviceId,
        identity: keys.createCompositeIdentityV1(bobIdentity),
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

      const bobAddress = ProtocolAddress.create(bob.userId, bob.deviceId);
      await alice.establishSession(bobAddress, bundle);
      const ciphertext = await alice.encryptMessage(bobAddress, "SALLAM E2EE round-trip");
      expect(ciphertext).toBeDefined();
      expect(JSON.stringify(ciphertext)).not.toContain("SALLAM E2EE round-trip");

      const plaintext = await bob.decryptMessage(alice.address(), ciphertext);
      expect(plaintext).toBe("SALLAM E2EE round-trip");

      // Ratchet state must advance and allow a second message in the same session.
      const secondCiphertext = await alice.encryptMessage(bobAddress, "second message");
      expect(await bob.decryptMessage(alice.address(), secondCiphertext)).toBe("second message");
    } finally {
      await alice.stop();
      await bob.stop();
    }
  });

  it("retains the device identity in IndexedDB after reopening the store", async () => {
    const firstStorage = await indexedDbStore();
    const firstClient = await createSignalProtocolClient({
      identity: { userId: "sallam-spike-persistent-device", deviceId: 1 },
      adapters: { storage: firstStorage },
      logger: {},
    });

    const firstIdentity = await firstStorage.getIdentityKey("aci");
    expect(firstIdentity).not.toBeNull();
    if (!firstIdentity) throw new Error("Initial device identity was not created");
    const originalPublicKey = firstIdentity.dhKey.publicKey;
    const originalRegistrationId = firstIdentity.registrationId;
    await firstClient.stop();

    const reopenedStorage = await indexedDbStore();
    const reopenedClient = await createSignalProtocolClient({
      identity: { userId: "sallam-spike-persistent-device", deviceId: 1 },
      adapters: { storage: reopenedStorage },
      logger: {},
    });

    try {
      const reopenedIdentity = await reopenedStorage.getIdentityKey("aci");
      expect(reopenedIdentity).not.toBeNull();
      expect(reopenedIdentity?.dhKey.publicKey).toEqual(originalPublicKey);
      expect(reopenedIdentity?.registrationId).toBe(originalRegistrationId);
    } finally {
      await reopenedClient.stop();
    }
  });

});
