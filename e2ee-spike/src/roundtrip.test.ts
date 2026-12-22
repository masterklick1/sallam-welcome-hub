import { describe, expect, it } from "vitest";
import {
  ProtocolAddress,
  createSignalProtocolClient,
  keys,
} from "@open-e2ee/signal-protocol-sdk";
import { inMemoryStore } from "@open-e2ee/signal-protocol-sdk/local/store/memory";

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
});
