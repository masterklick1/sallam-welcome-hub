// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  decryptE2EMessage,
  e2eSafetyFingerprint,
  encryptE2EMessage,
  generateE2EKeyPair,
  packE2ECiphertext,
} from "./e2e-crypto";

describe("SALLAM E2E cryptographic primitives", () => {
  it("round-trips a direct message between two independently generated key pairs", async () => {
    const alice = await generateE2EKeyPair();
    const bob = await generateE2EKeyPair();
    const ciphertext = await encryptE2EMessage({
      plaintext: "Привет, SALLAM 👋",
      ownPrivateKey: alice.privateKey,
      peerPublicKey: bob.publicKey,
      conversationId: "conversation-1",
      ownUserId: "alice",
      peerUserId: "bob",
      messageId: "message-1",
    });

    await expect(decryptE2EMessage({
      ciphertext,
      ownPrivateKey: bob.privateKey,
      peerPublicKey: alice.publicKey,
      conversationId: "conversation-1",
      ownUserId: "bob",
      peerUserId: "alice",
      messageId: "message-1",
    })).resolves.toBe("Привет, SALLAM 👋");
  });

  it("rejects ciphertext modified after encryption", async () => {
    const alice = await generateE2EKeyPair();
    const bob = await generateE2EKeyPair();
    const ciphertext = await encryptE2EMessage({
      plaintext: "do not alter",
      ownPrivateKey: alice.privateKey,
      peerPublicKey: bob.publicKey,
      conversationId: "conversation-1",
      ownUserId: "alice",
      peerUserId: "bob",
      messageId: "message-1",
    });
    const data = ciphertext.data.split("");
    data[data.length - 1] = data[data.length - 1] === "A" ? "B" : "A";

    await expect(decryptE2EMessage({
      ciphertext: { ...ciphertext, data: data.join("") },
      ownPrivateKey: bob.privateKey,
      peerPublicKey: alice.publicKey,
      conversationId: "conversation-1",
      ownUserId: "bob",
      peerUserId: "alice",
      messageId: "message-1",
    })).rejects.toThrow();
  });

  it("binds ciphertext to its conversation and message identifiers", async () => {
    const alice = await generateE2EKeyPair();
    const bob = await generateE2EKeyPair();
    const ciphertext = await encryptE2EMessage({
      plaintext: "bound context",
      ownPrivateKey: alice.privateKey,
      peerPublicKey: bob.publicKey,
      conversationId: "conversation-1",
      ownUserId: "alice",
      peerUserId: "bob",
      messageId: "message-1",
    });

    await expect(decryptE2EMessage({
      ciphertext,
      ownPrivateKey: bob.privateKey,
      peerPublicKey: alice.publicKey,
      conversationId: "conversation-2",
      ownUserId: "bob",
      peerUserId: "alice",
      messageId: "message-1",
    })).rejects.toThrow();

    await expect(decryptE2EMessage({
      ciphertext,
      ownPrivateKey: bob.privateKey,
      peerPublicKey: alice.publicKey,
      conversationId: "conversation-1",
      ownUserId: "bob",
      peerUserId: "alice",
      messageId: "message-2",
    })).rejects.toThrow();
  });

  it("rejects decryption with a different peer key", async () => {
    const alice = await generateE2EKeyPair();
    const bob = await generateE2EKeyPair();
    const mallory = await generateE2EKeyPair();
    const ciphertext = await encryptE2EMessage({
      plaintext: "private",
      ownPrivateKey: alice.privateKey,
      peerPublicKey: bob.publicKey,
      conversationId: "conversation-1",
      ownUserId: "alice",
      peerUserId: "bob",
      messageId: "message-1",
    });

    await expect(decryptE2EMessage({
      ciphertext,
      ownPrivateKey: mallory.privateKey,
      peerPublicKey: alice.publicKey,
      conversationId: "conversation-1",
      ownUserId: "mallory",
      peerUserId: "alice",
      messageId: "message-1",
    })).rejects.toThrow();
  });

  it("packs the IV and authenticated ciphertext into the realtime wire format", async () => {
    const alice = await generateE2EKeyPair();
    const bob = await generateE2EKeyPair();
    const ciphertext = await encryptE2EMessage({
      plaintext: "wire format",
      ownPrivateKey: alice.privateKey,
      peerPublicKey: bob.publicKey,
      conversationId: "conversation-1",
      ownUserId: "alice",
      peerUserId: "bob",
      messageId: "message-1",
    });
    const packed = packE2ECiphertext(ciphertext);
    expect(packed).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(packed.length).toBeGreaterThan(20);
  });

  it("produces the same safety fingerprint for the same public identity", async () => {
    const alice = await generateE2EKeyPair();
    const first = await e2eSafetyFingerprint(alice.publicKey, "alice");
    const second = await e2eSafetyFingerprint(alice.publicKey, "alice");
    const otherIdentity = await e2eSafetyFingerprint(alice.publicKey, "bob");

    expect(first).toBe(second);
    expect(first).not.toBe(otherIdentity);
    expect(first.split(" ").join("")).toMatch(/^[A-F0-9]{40}$/);
  });
});
