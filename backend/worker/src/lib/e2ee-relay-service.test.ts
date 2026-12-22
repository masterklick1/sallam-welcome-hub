import { describe, expect, it, vi } from "vitest";
import { E2EERelayService } from "./e2ee-relay-service";

const USER = "00000000-0000-4000-8000-0000000000a1";
const PEER = "00000000-0000-4000-8000-0000000000b1";
const DEVICE = "00000000-0000-4000-8000-0000000000a2";
const PEER_DEVICE = "00000000-0000-4000-8000-0000000000b2";
const CHAT = "00000000-0000-4000-8000-0000000000c1";
const KEY = btoa(String.fromCharCode(...new Uint8Array(32).map((_, index) => index + 1)));
const KEM_KEY = btoa(String.fromCharCode(...new Uint8Array(1569).fill(6)));
const KEM_SIGNATURE = btoa(String.fromCharCode(...new Uint8Array(64).fill(7)));
const PUBLIC_BUNDLE = {
  deviceId: 3,
  registrationId: 123,
  identity: { publicKey: KEY },
  ecSignedPreKey: { keyId: 7, publicKey: KEY, signature: KEY },
  kemLastResortPreKey: { keyId: 8, publicKey: KEY, signature: KEY },
};

describe("E2EERelayService server-owned device slots", () => {
  it("returns an existing protocol slot without reallocating it", async () => {
    const aggregate = vi.fn();
    const service = new E2EERelayService({
      $transaction: vi.fn(async (callback: (tx: unknown) => Promise<unknown>) => callback({
        $queryRawUnsafe: vi.fn(),
        device: { findFirst: vi.fn().mockResolvedValue({ protocolDeviceId: 3 }), aggregate },
      })),
    } as never);
    await expect(service.getOrAssignProtocolDeviceId(USER, DEVICE)).resolves.toEqual({ protocolDeviceId: 3 });
    expect(aggregate).not.toHaveBeenCalled();
  });

  it("refuses to allocate a sixth protocol device slot", async () => {
    const updateMany = vi.fn();
    const service = new E2EERelayService({
      $transaction: vi.fn(async (callback: (tx: unknown) => Promise<unknown>) => callback({
        $queryRawUnsafe: vi.fn(),
        device: {
          findFirst: vi.fn().mockResolvedValue({ protocolDeviceId: null }),
          aggregate: vi.fn().mockResolvedValue({ _max: { protocolDeviceId: 5 } }),
          updateMany,
        },
      })),
    } as never);
    await expect(service.getOrAssignProtocolDeviceId(USER, DEVICE)).rejects.toMatchObject({ status: 409 });
    expect(updateMany).not.toHaveBeenCalled();
  });

  it("allocates the next account-scoped slot while holding the account row lock", async () => {
    const lock = vi.fn().mockResolvedValue([]);
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const service = new E2EERelayService({
      $transaction: vi.fn(async (callback: (tx: unknown) => Promise<unknown>) => callback({
        $queryRawUnsafe: lock,
        device: {
          findFirst: vi.fn().mockResolvedValue({ protocolDeviceId: null }),
          aggregate: vi.fn().mockResolvedValue({ _max: { protocolDeviceId: 3 } }),
          updateMany,
        },
      })),
    } as never);
    await expect(service.getOrAssignProtocolDeviceId(USER, DEVICE)).resolves.toEqual({ protocolDeviceId: 4 });
    expect(lock).toHaveBeenCalledOnce();
    expect(updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: DEVICE, userId: USER, protocolDeviceId: null },
      data: { protocolDeviceId: 4 },
    }));
  });
});

describe("E2EERelayService device key registration", () => {
  it("stores only a validated public bundle and uploads one-time prekeys", async () => {
    const upsert = vi.fn().mockResolvedValue({});
    const createMany = vi.fn().mockResolvedValue({ count: 3 });
    const count = vi.fn().mockResolvedValueOnce(2).mockResolvedValueOnce(1);
    const txCount = vi.fn().mockResolvedValueOnce(2).mockResolvedValueOnce(1);
    const db = {
      $transaction: vi.fn(async (callback: (tx: unknown) => Promise<unknown>) => callback({
        deviceKeyBundle: { upsert },
        deviceOneTimePreKey: { createMany, count: txCount },
      })),
      device: { findFirst: vi.fn().mockResolvedValue({ protocolDeviceId: 3 }) },
      deviceOneTimePreKey: { count },
    };
    const service = new E2EERelayService(db as never);

    const result = await service.registerDeviceKeys(USER, DEVICE, {
      protocolVersion: 1,
      registrationId: 123,
      publicBundle: PUBLIC_BUNDLE,
      oneTimePreKeys: [
        { type: "EC", keyId: 1, publicKey: KEY },
        { type: "EC", keyId: 2, publicKey: KEY },
        { type: "KEM", keyId: 3, publicKey: KEM_KEY, signature: KEM_SIGNATURE },
      ],
    });

    expect(result).toMatchObject({ registered: true, protocolVersion: 1, uploadedPrekeys: 3, availablePrekeys: { ec: 2, kem: 1 } });
    expect(upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { deviceId: DEVICE },
      create: expect.objectContaining({ userId: USER, deviceId: DEVICE, publicBundle: PUBLIC_BUNDLE }),
    }));
    expect(createMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.arrayContaining([
        expect.objectContaining({ deviceId: DEVICE, type: "EC", keyId: 1 }),
        expect.objectContaining({ deviceId: DEVICE, type: "KEM", keyId: 3, signature: expect.any(Uint8Array) }),
      ]),
      skipDuplicates: true,
    }));
  });

  it("rolls back registration when the device would exceed the unused-prekey cap", async () => {
    const service = new E2EERelayService({
      $transaction: vi.fn(async (callback: (tx: unknown) => Promise<unknown>) => callback({
        deviceKeyBundle: { upsert: vi.fn().mockResolvedValue({}) },
        deviceOneTimePreKey: {
          createMany: vi.fn().mockResolvedValue({ count: 100 }),
          count: vi.fn().mockResolvedValue(2_001),
        },
      })),
      device: { findFirst: vi.fn().mockResolvedValue({ protocolDeviceId: 3 }) },
    } as never);
    await expect(service.registerDeviceKeys(USER, DEVICE, {
      protocolVersion: 1, registrationId: 123, publicBundle: PUBLIC_BUNDLE,
      oneTimePreKeys: [{ type: "EC", keyId: 1, publicKey: KEY }],
    })).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
  });

  it("returns a conflict when a device key bundle conflicts", async () => {
    const service = new E2EERelayService({
      device: { findFirst: vi.fn().mockResolvedValue({ protocolDeviceId: 3 }) },
      $transaction: vi.fn().mockRejectedValue({ code: "P2002" }),
    } as never);
    await expect(service.registerDeviceKeys(USER, DEVICE, {
      protocolVersion: 1,
      registrationId: 123,
      publicBundle: PUBLIC_BUNDLE,
    })).rejects.toMatchObject({ status: 409, code: "CONFLICT" });
  });

  it("rejects private key material and duplicate prekey identifiers", async () => {
    const service = new E2EERelayService({
      device: { findFirst: vi.fn().mockResolvedValue({ protocolDeviceId: 3 }) },
    } as never);
    await expect(service.registerDeviceKeys(USER, DEVICE, {
      protocolVersion: 1,
      registrationId: 123,
      publicBundle: { ...PUBLIC_BUNDLE, privateKey: KEY },
    })).rejects.toMatchObject({ code: "VALIDATION_FAILED" });

    await expect(service.registerDeviceKeys(USER, DEVICE, {
      protocolVersion: 1,
      registrationId: 123,
      publicBundle: PUBLIC_BUNDLE,
      oneTimePreKeys: [{ type: "EC", keyId: 1, publicKey: KEY }, { type: "EC", keyId: 1, publicKey: KEY }],
    })).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
  });
});

describe("E2EERelayService conversation bundles", () => {
  it("atomically claims a one-time prekey and returns only active conversation devices", async () => {
    const findFirst = vi.fn().mockResolvedValue({
      type: "DIRECT",
      members: [{ userId: USER }, { userId: PEER }],
    });
    const deviceFindMany = vi.fn().mockResolvedValue([{ id: PEER_DEVICE, userId: PEER, protocolDeviceId: 4 }]);
    const bundleFindMany = vi.fn().mockResolvedValue([{
      deviceId: PEER_DEVICE, userId: PEER, registrationId: 321, publicBundle: { ...PUBLIC_BUNDLE, deviceId: 4, registrationId: 321 },
    }]);
    const prekeyFindFirst = vi.fn()
      .mockResolvedValueOnce({ id: "prekey-row", keyId: 44, publicKey: new Uint8Array(32).fill(9), signature: null })
      .mockResolvedValueOnce(null);
    const prekeyUpdateMany = vi.fn().mockResolvedValue({ count: 1 });
    const db = {
      conversation: { findFirst },
      device: { findMany: deviceFindMany },
      deviceKeyBundle: { findMany: bundleFindMany },
      deviceOneTimePreKey: { findFirst: prekeyFindFirst, updateMany: prekeyUpdateMany },
      userBlock: { findFirst: vi.fn().mockResolvedValue(null) },
    };
    const service = new E2EERelayService(db as never);

    const result = await service.getConversationBundles(USER, DEVICE, CHAT, { claimPrekeys: true });

    expect(result.bundles).toHaveLength(1);
    expect(result.bundles[0]).toMatchObject({
      userId: PEER, deviceId: PEER_DEVICE, protocolVersion: 1, registrationId: 321, protocolDeviceId: 4,
      ecOneTimePreKey: { keyId: 44, publicKey: btoa(String.fromCharCode(...new Uint8Array(32).fill(9))) },
      kemOneTimePreKey: null,
    });
    expect(prekeyUpdateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: "prekey-row", deviceId: PEER_DEVICE, type: "EC", consumedAt: null }),
    }));
  });

  it("retries another prekey when a concurrent request wins the first claim", async () => {
    const prekeyFindFirst = vi.fn()
      .mockResolvedValueOnce({ id: "prekey-first", keyId: 44, publicKey: new Uint8Array(32).fill(4), signature: null })
      .mockResolvedValueOnce({ id: "prekey-second", keyId: 45, publicKey: new Uint8Array(32).fill(5), signature: null })
      .mockResolvedValueOnce(null);
    const prekeyUpdateMany = vi.fn()
      .mockResolvedValueOnce({ count: 0 })
      .mockResolvedValueOnce({ count: 1 });
    const service = new E2EERelayService({
      conversation: { findFirst: vi.fn().mockResolvedValue({ type: "DIRECT", members: [{ userId: USER }, { userId: PEER }] }) },
      device: { findMany: vi.fn().mockResolvedValue([{ id: PEER_DEVICE, userId: PEER, protocolDeviceId: 4 }]) },
      deviceKeyBundle: { findMany: vi.fn().mockResolvedValue([{ deviceId: PEER_DEVICE, userId: PEER, registrationId: 321, protocolDeviceId: 4, publicBundle: { ...PUBLIC_BUNDLE, deviceId: 4, registrationId: 321 } }]) },
      deviceOneTimePreKey: { findFirst: prekeyFindFirst, updateMany: prekeyUpdateMany },
      userBlock: { findFirst: vi.fn().mockResolvedValue(null) },
    } as never);

    const result = await service.getConversationBundles(USER, DEVICE, CHAT, { claimPrekeys: true });

    expect(prekeyFindFirst).toHaveBeenCalledTimes(3);
    expect(result.bundles[0]?.ecOneTimePreKey?.keyId).toBe(45);
    expect(result.bundles[0]?.kemOneTimePreKey).toBeNull();
  });

  it("does not return bundles for a conversation the caller cannot access", async () => {
    const service = new E2EERelayService({
      conversation: { findFirst: vi.fn().mockResolvedValue(null) },
    } as never);
    await expect(service.getConversationBundles(USER, DEVICE, CHAT)).rejects.toMatchObject({ status: 404 });
  });
});

describe("E2EERelayService encrypted envelopes", () => {
  it("stores opaque ciphertext linked to a metadata-only message and every active device", async () => {
    const findMany = vi.fn()
      .mockResolvedValueOnce([{ id: PEER_DEVICE, userId: PEER }])
      .mockResolvedValueOnce([
        { id: DEVICE, userId: USER, e2eeKeyBundle: { id: "sender-key" } },
        { id: PEER_DEVICE, userId: PEER, e2eeKeyBundle: { id: "peer-key" } },
      ]);
    const envelopeCreateMany = vi.fn().mockResolvedValue({ count: 1 });
    const messageCreate = vi.fn().mockResolvedValue({ id: "00000000-0000-4000-8000-0000000000e2" });
    const envelopeFindMany = vi.fn().mockResolvedValue([{
      id: "00000000-0000-4000-8000-0000000000e1",
      messageId: "00000000-0000-4000-8000-0000000000e2",
      conversationId: CHAT, senderUserId: USER, senderDeviceId: DEVICE, senderProtocolDeviceId: 3,
      recipientUserId: PEER, recipientDeviceId: PEER_DEVICE, protocolVersion: 1,
      ciphertext: new Uint8Array(32).fill(4), createdAt: new Date("2026-12-22T08:00:00.000Z"),
    }]);
    const db = {
      conversation: { findFirst: vi.fn().mockResolvedValue({ type: "DIRECT", encryptionMode: "E2EE", disappearAfterSeconds: null, members: [{ userId: USER }, { userId: PEER }] }) },
      device: { findFirst: vi.fn().mockResolvedValue({ protocolDeviceId: 3 }), findMany },
      userBlock: { findFirst: vi.fn().mockResolvedValue(null) },
      $transaction: vi.fn(async (callback: (tx: unknown) => Promise<unknown>) => callback({
        message: { findUnique: vi.fn().mockResolvedValue(null), create: messageCreate },
        e2EEEnvelope: { createMany: envelopeCreateMany },
      })),
      e2EEEnvelope: { findMany: envelopeFindMany },
    };
    const service = new E2EERelayService(db as never);

    const result = await service.sendEnvelopes(USER, DEVICE, {
      conversationId: CHAT,
      clientEnvelopeId: "message-client-123",
      protocolVersion: 1,
      envelopes: [{ recipientDeviceId: PEER_DEVICE, ciphertext: KEY }],
    });

    expect(result).toMatchObject({ messageId: "00000000-0000-4000-8000-0000000000e2", accepted: 1, inserted: 1 });
    expect(messageCreate).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ senderId: USER, conversationId: CHAT, text: null, encryptionVersion: 1 }),
    }));
    expect(envelopeCreateMany).toHaveBeenCalledWith(expect.objectContaining({
      skipDuplicates: true,
      data: [expect.objectContaining({
        messageId: "00000000-0000-4000-8000-0000000000e2",
        senderUserId: USER, senderDeviceId: DEVICE, senderProtocolDeviceId: 3, recipientUserId: PEER,
        recipientDeviceId: PEER_DEVICE, ciphertext: expect.any(Uint8Array),
      })],
    }));
    expect(result.envelopes[0]?.ciphertext).toBe(btoa(String.fromCharCode(...new Uint8Array(32).fill(4))));
  });

  it("rejects plaintext fields instead of silently storing them beside ciphertext", async () => {
    const service = new E2EERelayService({} as never);
    await expect(service.sendEnvelopes(USER, DEVICE, {
      conversationId: CHAT,
      clientEnvelopeId: "message-client-123",
      protocolVersion: 1,
      text: "this must never reach the relay",
      envelopes: [{ recipientDeviceId: PEER_DEVICE, ciphertext: KEY }],
    })).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
  });

  it("rejects a recipient device that is not an active conversation member", async () => {
    const service = new E2EERelayService({
      conversation: { findFirst: vi.fn().mockResolvedValue({ type: "DIRECT", encryptionMode: "E2EE", members: [{ userId: USER }, { userId: PEER }] }) },
      device: {
        findFirst: vi.fn().mockResolvedValue({ protocolDeviceId: 3 }),
        findMany: vi.fn().mockResolvedValue([]),
      },
    } as never);
    await expect(service.sendEnvelopes(USER, DEVICE, {
      conversationId: CHAT,
      clientEnvelopeId: "message-client-123",
      protocolVersion: 1,
      envelopes: [{ recipientDeviceId: PEER_DEVICE, ciphertext: KEY }],
    })).rejects.toMatchObject({ status: 403 });
  });

  it("scopes pending delivery and acknowledgements to the authenticated device", async () => {
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const findMany = vi.fn().mockResolvedValue([{
      id: "00000000-0000-4000-8000-0000000000e1",
      messageId: "00000000-0000-4000-8000-0000000000e2",
      conversationId: CHAT, senderUserId: USER, senderDeviceId: DEVICE,
      protocolVersion: 1, senderProtocolDeviceId: 3, ciphertext: new Uint8Array(32).fill(4), createdAt: new Date(),
    }]);
    const db = { e2EEEnvelope: { findMany, updateMany } };
    const service = new E2EERelayService(db as never);

    const pending = await service.listPendingEnvelopes(PEER_DEVICE);
    const ack = await service.acknowledgeEnvelopes(PEER_DEVICE, { envelopeIds: ["00000000-0000-4000-8000-0000000000e1"] });

    expect(pending).toHaveLength(1);
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { recipientDeviceId: PEER_DEVICE, acknowledgedAt: null, expiresAt: { gt: expect.any(Date) }, messageId: { not: null } },
      take: 100,
    }));
    expect(updateMany).toHaveBeenLastCalledWith(expect.objectContaining({
      where: { id: { in: ["00000000-0000-4000-8000-0000000000e1"] }, recipientDeviceId: PEER_DEVICE, acknowledgedAt: null },
    }));
    expect(ack).toEqual({ acknowledged: 1 });
  });
});
describe("E2EERelayService conversation encryption consent", () => {
  it("waits for the other direct-chat member to accept", async () => {
    const deviceFindMany = vi.fn();
    const service = new E2EERelayService({
      $transaction: vi.fn(async (callback: (tx: unknown) => Promise<unknown>) => callback({
        $queryRawUnsafe: vi.fn().mockResolvedValue([]),
        conversation: { findFirst: vi.fn().mockResolvedValue({
          type: "DIRECT", encryptionMode: "PLAINTEXT",
          members: [{ userId: USER, e2eeAcceptedAt: null }, { userId: PEER, e2eeAcceptedAt: null }],
        }) },
        conversationMember: {
          updateMany: vi.fn().mockResolvedValue({ count: 1 }),
          findMany: vi.fn().mockResolvedValue([
            { userId: USER, e2eeAcceptedAt: new Date() },
            { userId: PEER, e2eeAcceptedAt: null },
          ]),
        },
        device: { findMany: deviceFindMany },
      })),
    } as never);

    await expect(service.acceptConversationE2EE(USER, DEVICE, CHAT)).resolves.toMatchObject({
      enabled: false, acceptedByAll: false, acceptedCount: 1,
    });
    expect(deviceFindMany).not.toHaveBeenCalled();
  });

  it("enables E2EE only after both members accept and every active device has keys", async () => {
    const conversationUpdate = vi.fn().mockResolvedValue({ count: 1 });
    const service = new E2EERelayService({
      $transaction: vi.fn(async (callback: (tx: unknown) => Promise<unknown>) => callback({
        $queryRawUnsafe: vi.fn().mockResolvedValue([]),
        conversation: {
          findFirst: vi.fn().mockResolvedValue({
            type: "DIRECT", encryptionMode: "PLAINTEXT",
            members: [{ userId: USER, e2eeAcceptedAt: null }, { userId: PEER, e2eeAcceptedAt: new Date() }],
          }),
          updateMany: conversationUpdate,
        },
        conversationMember: {
          updateMany: vi.fn().mockResolvedValue({ count: 1 }),
          findMany: vi.fn().mockResolvedValue([
            { userId: USER, e2eeAcceptedAt: new Date() },
            { userId: PEER, e2eeAcceptedAt: new Date() },
          ]),
        },
        device: {
          findMany: vi.fn().mockResolvedValue([
            { id: DEVICE, e2eeKeyBundle: { id: "sender-key" } },
            { id: PEER_DEVICE, e2eeKeyBundle: { id: "peer-key" } },
          ]),
        },
      })),
    } as never);

    await expect(service.acceptConversationE2EE(USER, DEVICE, CHAT)).resolves.toMatchObject({
      enabled: true, acceptedByAll: true, acceptedCount: 2, missingDeviceCount: 0,
    });
    expect(conversationUpdate).toHaveBeenCalledWith({
      where: { id: CHAT, encryptionMode: "PLAINTEXT" },
      data: { encryptionMode: "E2EE" },
    });
  });
});
