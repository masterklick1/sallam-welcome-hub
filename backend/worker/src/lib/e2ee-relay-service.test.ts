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
  function createSlotService(args: {
    currentSlot: number | null;
    inactiveDevices?: Array<{ id: string }>;
    activeDevices?: Array<{ protocolDeviceId: number | null }>;
    updateCounts?: number[];
  }) {
    const lock = vi.fn().mockResolvedValue([]);
    const findFirst = vi.fn().mockResolvedValue({ protocolDeviceId: args.currentSlot });
    const findMany = vi.fn()
      .mockResolvedValueOnce(args.inactiveDevices ?? [])
      .mockResolvedValueOnce(args.activeDevices ?? []);
    const updateMany = vi.fn()
      .mockResolvedValue({ count: 1 });
    for (const count of args.updateCounts ?? []) updateMany.mockResolvedValueOnce({ count });
    const deleteBundles = vi.fn().mockResolvedValue({ count: 0 });
    const deletePrekeys = vi.fn().mockResolvedValue({ count: 0 });
    const service = new E2EERelayService({
      $transaction: vi.fn(async (callback: (tx: unknown) => Promise<unknown>) => callback({
        $queryRawUnsafe: lock,
        device: { findFirst, findMany, updateMany },
        deviceKeyBundle: { deleteMany: deleteBundles },
        deviceOneTimePreKey: { deleteMany: deletePrekeys },
      })),
    } as never);
    return { service, lock, findFirst, findMany, updateMany, deleteBundles, deletePrekeys };
  }

  it("assigns primary slot 1 when it is free", async () => {
    const mocks = createSlotService({ currentSlot: null });
    await expect(mocks.service.getOrAssignProtocolDeviceId(USER, DEVICE)).resolves.toEqual({ protocolDeviceId: 1 });
    expect(mocks.lock).toHaveBeenCalledOnce();
    expect(mocks.updateMany).toHaveBeenCalledWith({
      where: { id: DEVICE, userId: USER, protocolDeviceId: null },
      data: { protocolDeviceId: 1 },
    });
  });

  it("clears inactive device slots and invalidates their stale key bundles before reusing slot 1", async () => {
    const inactiveId = "00000000-0000-4000-8000-0000000000a3";
    const mocks = createSlotService({ currentSlot: null, inactiveDevices: [{ id: inactiveId }] });
    await expect(mocks.service.getOrAssignProtocolDeviceId(USER, DEVICE)).resolves.toEqual({ protocolDeviceId: 1 });
    expect(mocks.updateMany).toHaveBeenNthCalledWith(1, {
      where: { userId: USER, id: { in: [inactiveId] } },
      data: { protocolDeviceId: null },
    });
    expect(mocks.deleteBundles).toHaveBeenCalledWith({ where: { deviceId: { in: [inactiveId] } } });
    expect(mocks.deletePrekeys).toHaveBeenCalledWith({ where: { deviceId: { in: [inactiveId] } } });
  });

  it("promotes an existing slot 2 device to slot 1 when no active device owns slot 1", async () => {
    const mocks = createSlotService({ currentSlot: 2, activeDevices: [{ protocolDeviceId: 3 }, { protocolDeviceId: null }] });
    await expect(mocks.service.getOrAssignProtocolDeviceId(USER, DEVICE)).resolves.toEqual({ protocolDeviceId: 1 });
    expect(mocks.updateMany).toHaveBeenCalledWith({
      where: { id: DEVICE, userId: USER, protocolDeviceId: 2 },
      data: { protocolDeviceId: 1 },
    });
    expect(mocks.deleteBundles).toHaveBeenCalledWith({ where: { deviceId: DEVICE } });
    expect(mocks.deletePrekeys).toHaveBeenCalledWith({ where: { deviceId: DEVICE } });
  });

  it("keeps the existing slot when another active device owns slot 1", async () => {
    const mocks = createSlotService({ currentSlot: 2, activeDevices: [{ protocolDeviceId: 1 }] });
    await expect(mocks.service.getOrAssignProtocolDeviceId(USER, DEVICE)).resolves.toEqual({ protocolDeviceId: 2 });
    expect(mocks.updateMany).not.toHaveBeenCalled();
  });

  it("assigns the lowest free positive slot rather than max plus one", async () => {
    const mocks = createSlotService({ currentSlot: null, activeDevices: [{ protocolDeviceId: 1 }, { protocolDeviceId: 3 }] });
    await expect(mocks.service.getOrAssignProtocolDeviceId(USER, DEVICE)).resolves.toEqual({ protocolDeviceId: 2 });
    expect(mocks.updateMany).toHaveBeenCalledWith({
      where: { id: DEVICE, userId: USER, protocolDeviceId: null },
      data: { protocolDeviceId: 2 },
    });
  });

  it("refuses to allocate a sixth protocol device when all five slots are occupied", async () => {
    const mocks = createSlotService({
      currentSlot: null,
      activeDevices: [1, 2, 3, 4, 5].map((protocolDeviceId) => ({ protocolDeviceId })),
    });
    await expect(mocks.service.getOrAssignProtocolDeviceId(USER, DEVICE)).rejects.toMatchObject({ status: 409 });
    expect(mocks.updateMany).not.toHaveBeenCalled();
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
  it("relays after one combined SQL preflight and does not wait for background persistence", async () => {
    const events: string[] = [];
    let releaseLock!: () => void;
    const lock = new Promise<void>((resolve) => { releaseLock = resolve; });
    let backgroundTask: Promise<{ inserted: number }> | null = null;
    const query = vi.fn().mockResolvedValue([{
      conversation_id: CHAT,
      conversation_type: "DIRECT",
      encryption_mode: "E2EE",
      disappear_after_seconds: null,
      sender_device_id: DEVICE,
      sender_is_member: true,
      sender_protocol_device_id: 3,
      blocked: false,
      active_device_id: DEVICE,
      active_user_id: USER,
      active_protocol_device_id: 3,
      has_bundle: true,
      existing_message_id: null,
      existing_conversation_id: null,
      existing_encryption_version: null,
      existing_text: null,
      existing_envelopes: [],
    }, {
      conversation_id: CHAT,
      conversation_type: "DIRECT",
      encryption_mode: "E2EE",
      disappear_after_seconds: null,
      sender_protocol_device_id: 3,
      blocked: false,
      active_device_id: PEER_DEVICE,
      active_user_id: PEER,
      active_protocol_device_id: 1,
      has_bundle: true,
      existing_message_id: null,
      existing_conversation_id: null,
      existing_encryption_version: null,
      existing_text: null,
      existing_envelopes: [],
    }]);
    const messageCreate = vi.fn().mockResolvedValue({ id: "00000000-0000-4000-8000-0000000000e2" });
    const envelopeCreateMany = vi.fn().mockResolvedValue({ count: 1 });
    const transactionLockQuery = vi.fn().mockImplementation(() => lock);
    const transaction = vi.fn(async (callback: (tx: unknown) => Promise<unknown>) => {
      events.push("persistence-started");
      return callback({
        $queryRawUnsafe: transactionLockQuery,
        session: { findFirst: vi.fn().mockResolvedValue({ id: "active-session" }) },
        conversationMember: { findFirst: vi.fn().mockResolvedValue({ id: "active-membership" }) },
        userBlock: { findFirst: vi.fn().mockResolvedValue(null) },
        message: { findUnique: vi.fn().mockResolvedValue(null), create: messageCreate },
        e2EEEnvelope: { findMany: vi.fn(), createMany: envelopeCreateMany },
      });
    });
    const service = new E2EERelayService({
      $queryRawUnsafe: query,
      $transaction: transaction,
    } as never);

    const result = await service.sendEnvelopesRelayFirst(USER, DEVICE, {
      conversationId: CHAT,
      clientEnvelopeId: "message-client-fast-123",
      protocolVersion: 1,
      envelopes: [{ recipientDeviceId: PEER_DEVICE, ciphertext: KEY }],
    }, {
      deliver: vi.fn().mockImplementation(async () => { events.push("realtime-relay"); }),
      retract: vi.fn().mockResolvedValue(undefined),
      schedulePersistence: (task) => {
        events.push("persistence-scheduled");
        backgroundTask = task;
      },
    });

    expect(result.accepted).toBe(1);
    expect(query).toHaveBeenCalledOnce();
    expect(transactionLockQuery).toHaveBeenCalledWith(
      "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))::text AS locked",
      USER + ":" + "message-client-fast-123",
    );
    expect(events.indexOf("realtime-relay")).toBeLessThan(events.indexOf("persistence-started"));
    expect(events).toContain("persistence-scheduled");
    expect(messageCreate).not.toHaveBeenCalled();

    releaseLock();
    await expect(backgroundTask).resolves.toEqual({ inserted: 1 });
    expect(messageCreate).toHaveBeenCalledOnce();
    expect(envelopeCreateMany).toHaveBeenCalledOnce();
  });

  it("persists the E2EE attachment row atomically after relay-first delivery", async () => {
    const events: string[] = [];
    const uploadId = "00000000-0000-4000-8000-0000000000d1";
    const preparedMedia = {
      uploadId,
      stagingKey: `staging/${USER}/${uploadId}`,
      storageKey: `attachments/${uploadId}`,
      fileName: "encrypted.bin",
      mimeType: "application/octet-stream",
      sizeBytes: 128,
      alreadyCommitted: false,
    };
    let backgroundTask: Promise<{ inserted: number }> | null = null;
    const query = vi.fn().mockResolvedValue([{
      conversation_id: CHAT, conversation_type: "DIRECT", encryption_mode: "E2EE",
      disappear_after_seconds: null, sender_device_id: DEVICE, sender_is_member: true,
      sender_protocol_device_id: 3, blocked: false, active_device_id: DEVICE,
      active_user_id: USER, active_protocol_device_id: 3, has_bundle: true,
      existing_message_id: null, existing_conversation_id: null, existing_encryption_version: null,
      existing_kind: null, existing_text: null, existing_envelopes: [],
    }, {
      conversation_id: CHAT, conversation_type: "DIRECT", encryption_mode: "E2EE",
      disappear_after_seconds: null, sender_protocol_device_id: 3, blocked: false,
      active_device_id: PEER_DEVICE, active_user_id: PEER, active_protocol_device_id: 1,
      has_bundle: true, existing_message_id: null, existing_conversation_id: null,
      existing_encryption_version: null, existing_kind: null, existing_text: null, existing_envelopes: [],
    }]);
    const messageCreate = vi.fn().mockResolvedValue({ id: "message" });
    const attachmentCreate = vi.fn().mockResolvedValue({ id: uploadId });
    const envelopeCreateMany = vi.fn().mockResolvedValue({ count: 1 });
    const transaction = vi.fn(async (callback: (tx: unknown) => Promise<unknown>) => callback({
      $queryRawUnsafe: vi.fn().mockResolvedValue([]),
      session: { findFirst: vi.fn().mockResolvedValue({ id: "active-session" }) },
      conversationMember: { findFirst: vi.fn().mockResolvedValue({ id: "active-membership" }) },
      userBlock: { findFirst: vi.fn().mockResolvedValue(null) },
      message: { findUnique: vi.fn().mockResolvedValue(null), create: messageCreate },
      attachment: { create: attachmentCreate },
      e2EEEnvelope: { createMany: envelopeCreateMany },
    }));
    const mediaService = {
      prepareMessageAttachment: vi.fn().mockImplementation(async () => {
        events.push("prepared-media");
        return preparedMedia;
      }),
      finalizeMessageAttachment: vi.fn().mockImplementation(async () => { events.push("finalized-media"); }),
      rollbackMessageAttachment: vi.fn(),
    };
    const service = new E2EERelayService({ $queryRawUnsafe: query, $transaction: transaction } as never);
    const result = await service.sendEnvelopesRelayFirst(USER, "00000000-0000-4000-8000-0000000000a4", {
      conversationId: CHAT,
      clientEnvelopeId: "message-media-123",
      protocolVersion: 1,
      kind: "IMAGE",
      uploadId,
      envelopes: [{ recipientDeviceId: PEER_DEVICE, ciphertext: KEY }],
    }, {
      deliver: vi.fn().mockImplementation(async () => { events.push("relayed"); }),
      retract: vi.fn().mockResolvedValue(undefined),
      schedulePersistence: (task) => { backgroundTask = task; },
    }, null, mediaService as never);

    if (!backgroundTask) throw new Error("Relay-first persistence was not scheduled.");
    await expect(backgroundTask).resolves.toEqual({ inserted: 1 });
    expect(events.indexOf("prepared-media")).toBeLessThan(events.indexOf("relayed"));
    expect(messageCreate).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ kind: "IMAGE", text: null, encryptionVersion: 1 }),
    }));
    expect(attachmentCreate).toHaveBeenCalledWith({
      data: {
        id: uploadId,
        messageId: result.messageId,
        storageKey: preparedMedia.storageKey,
        fileName: "encrypted.bin",
        mimeType: "application/octet-stream",
        sizeBytes: 128n,
      },
    });
    expect(mediaService.finalizeMessageAttachment).toHaveBeenCalledWith(preparedMedia);
    expect(mediaService.rollbackMessageAttachment).not.toHaveBeenCalled();
  });

  it("requires a staged upload and configured media storage for encrypted media kinds", async () => {
    const service = new E2EERelayService({} as never);
    const base = {
      conversationId: CHAT,
      clientEnvelopeId: "message-media-123",
      protocolVersion: 1,
      envelopes: [{ recipientDeviceId: PEER_DEVICE, ciphertext: KEY }],
    };
    await expect(service.sendEnvelopes(USER, DEVICE, { ...base, kind: "IMAGE" }))
      .rejects.toMatchObject({ status: 422, code: "VALIDATION_FAILED" });
    await expect(service.sendEnvelopes(USER, DEVICE, {
      ...base,
      kind: "IMAGE",
      uploadId: "00000000-0000-4000-8000-0000000000d1",
    })).rejects.toMatchObject({ status: 503, code: "SERVICE_NOT_CONFIGURED" });
  });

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
      ciphertext: Uint8Array.from({ length: 32 }, (_, index) => index + 1), createdAt: new Date("2026-12-22T08:00:00.000Z"),
    }]);
    const db = {
      conversation: { findFirst: vi.fn().mockResolvedValue({ type: "DIRECT", encryptionMode: "E2EE", disappearAfterSeconds: null, members: [{ userId: USER }, { userId: PEER }] }) },
      device: { findFirst: vi.fn().mockResolvedValue({ protocolDeviceId: 3 }), findMany },
      userBlock: { findFirst: vi.fn().mockResolvedValue(null) },
      $transaction: vi.fn(async (callback: (tx: unknown) => Promise<unknown>) => callback({
        $queryRawUnsafe: vi.fn().mockResolvedValue([]),
        message: { findUnique: vi.fn().mockResolvedValue(null), create: messageCreate },
        e2EEEnvelope: { findMany: vi.fn().mockResolvedValue([]), createMany: envelopeCreateMany },
      })),
    };
    const service = new E2EERelayService(db as never);
    const deliver = vi.fn().mockImplementation(async () => { expect(envelopeCreateMany).not.toHaveBeenCalled(); });
    const retract = vi.fn();
    const result = await service.sendEnvelopes(USER, DEVICE, {
      conversationId: CHAT, clientEnvelopeId: "message-client-123", protocolVersion: 1,
      envelopes: [{ recipientDeviceId: PEER_DEVICE, ciphertext: KEY }],
    }, { deliver, retract });

    expect(result).toMatchObject({ accepted: 1, inserted: 1 });
    expect(result.messageId).toMatch(/^[0-9a-f-]{36}$/i);
    expect(messageCreate).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ id: result.messageId, senderId: USER, conversationId: CHAT, text: null, encryptionVersion: 1 }),
    }));
    expect(deliver).toHaveBeenCalledOnce();
    expect(deliver.mock.calls[0]![0]).toMatchObject([{
      id: expect.any(String), messageId: result.messageId, recipientUserId: PEER,
      recipientDeviceId: PEER_DEVICE, ciphertext: KEY,
    }]);
    expect(envelopeCreateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: [expect.objectContaining({
        id: result.envelopes[0]?.id, messageId: result.messageId,
        senderUserId: USER, senderDeviceId: DEVICE, senderProtocolDeviceId: 3, recipientUserId: PEER,
        recipientDeviceId: PEER_DEVICE, ciphertext: expect.any(Uint8Array),
      })],
    }));
    expect(result.envelopes[0]?.ciphertext).toBe(KEY);
    expect(retract).not.toHaveBeenCalled();
  });

  it("returns stored envelope IDs on a retry without emitting a second delivery", async () => {
    const existingId = "00000000-0000-4000-8000-0000000000e2";
    const storedId = "00000000-0000-4000-8000-0000000000e1";
    const findMany = vi.fn()
      .mockResolvedValueOnce([{ id: PEER_DEVICE, userId: PEER }])
      .mockResolvedValueOnce([
        { id: DEVICE, userId: USER, e2eeKeyBundle: { id: "sender-key" } },
        { id: PEER_DEVICE, userId: PEER, e2eeKeyBundle: { id: "peer-key" } },
      ]);
    const findStored = vi.fn().mockResolvedValue([{
      id: storedId, messageId: existingId, conversationId: CHAT, senderUserId: USER, senderDeviceId: DEVICE,
      senderProtocolDeviceId: 3, recipientUserId: PEER, recipientDeviceId: PEER_DEVICE, protocolVersion: 1,
      ciphertext: Uint8Array.from({ length: 32 }, (_, index) => index + 1), createdAt: new Date("2026-12-22T08:00:00.000Z"),
    }]);
    const deliver = vi.fn();
    const service = new E2EERelayService({
      conversation: { findFirst: vi.fn().mockResolvedValue({ type: "DIRECT", encryptionMode: "E2EE", disappearAfterSeconds: null, members: [{ userId: USER }, { userId: PEER }] }) },
      device: { findFirst: vi.fn().mockResolvedValue({ protocolDeviceId: 3 }), findMany },
      userBlock: { findFirst: vi.fn().mockResolvedValue(null) },
      $transaction: vi.fn(async (callback: (tx: unknown) => Promise<unknown>) => callback({
        $queryRawUnsafe: vi.fn().mockResolvedValue([]),
        message: { findUnique: vi.fn().mockResolvedValue({ id: existingId, conversationId: CHAT, encryptionVersion: 1, kind: "TEXT", text: null, attachments: [] }) },
        e2EEEnvelope: { findMany: findStored },
      })),
    } as never);

    const result = await service.sendEnvelopes(USER, DEVICE, {
      conversationId: CHAT, clientEnvelopeId: "message-client-123", protocolVersion: 1,
      envelopes: [{ recipientDeviceId: PEER_DEVICE, ciphertext: KEY }],
    }, { deliver, retract: vi.fn() });

    expect(result).toMatchObject({ messageId: existingId, accepted: 1, inserted: 0, envelopes: [{ id: storedId }] });
    expect(findStored).toHaveBeenCalledOnce();
    expect(deliver).not.toHaveBeenCalled();
  });

  it("retracts early delivery and returns PERSISTENCE_FAILED when the envelope write fails", async () => {
    const findMany = vi.fn()
      .mockResolvedValueOnce([{ id: PEER_DEVICE, userId: PEER }])
      .mockResolvedValueOnce([
        { id: DEVICE, userId: USER, e2eeKeyBundle: { id: "sender-key" } },
        { id: PEER_DEVICE, userId: PEER, e2eeKeyBundle: { id: "peer-key" } },
      ]);
    const deliver = vi.fn().mockResolvedValue(undefined);
    const retract = vi.fn().mockResolvedValue(undefined);
    const service = new E2EERelayService({
      conversation: { findFirst: vi.fn().mockResolvedValue({ type: "DIRECT", encryptionMode: "E2EE", disappearAfterSeconds: null, members: [{ userId: USER }, { userId: PEER }] }) },
      device: { findFirst: vi.fn().mockResolvedValue({ protocolDeviceId: 3 }), findMany },
      userBlock: { findFirst: vi.fn().mockResolvedValue(null) },
      $transaction: vi.fn(async (callback: (tx: unknown) => Promise<unknown>) => callback({
        $queryRawUnsafe: vi.fn().mockResolvedValue([]),
        message: { findUnique: vi.fn().mockResolvedValue(null), create: vi.fn().mockResolvedValue({ id: "message" }) },
        e2EEEnvelope: { createMany: vi.fn().mockRejectedValue(new Error("database unavailable")) },
      })),
    } as never);

    await expect(service.sendEnvelopes(USER, DEVICE, {
      conversationId: CHAT, clientEnvelopeId: "message-client-123", protocolVersion: 1,
      envelopes: [{ recipientDeviceId: PEER_DEVICE, ciphertext: KEY }],
    }, { deliver, retract })).rejects.toMatchObject({ status: 504, code: "PERSISTENCE_FAILED" });
    expect(deliver).toHaveBeenCalledOnce();
    expect(retract).toHaveBeenCalledOnce();
    expect(retract.mock.calls[0]![1]).toEqual(expect.arrayContaining([USER, PEER]));
  });

  it("retracts an uncommitted envelope and reports a gateway failure separately from persistence failure", async () => {
    const findMany = vi.fn()
      .mockResolvedValueOnce([{ id: PEER_DEVICE, userId: PEER }])
      .mockResolvedValueOnce([
        { id: DEVICE, userId: USER, e2eeKeyBundle: { id: "sender-key" } },
        { id: PEER_DEVICE, userId: PEER, e2eeKeyBundle: { id: "peer-key" } },
      ]);
    const deliver = vi.fn().mockRejectedValue(new Error("gateway unavailable"));
    const retract = vi.fn().mockResolvedValue(undefined);
    const createMany = vi.fn().mockResolvedValue({ count: 1 });
    const service = new E2EERelayService({
      conversation: { findFirst: vi.fn().mockResolvedValue({ type: "DIRECT", encryptionMode: "E2EE", disappearAfterSeconds: null, members: [{ userId: USER }, { userId: PEER }] }) },
      device: { findFirst: vi.fn().mockResolvedValue({ protocolDeviceId: 3 }), findMany },
      userBlock: { findFirst: vi.fn().mockResolvedValue(null) },
      $transaction: vi.fn(async (callback: (tx: unknown) => Promise<unknown>) => callback({
        $queryRawUnsafe: vi.fn().mockResolvedValue([]),
        message: { findUnique: vi.fn().mockResolvedValue(null), create: vi.fn().mockResolvedValue({ id: "message" }) },
        e2EEEnvelope: { createMany },
      })),
    } as never);

    await expect(service.sendEnvelopes(USER, DEVICE, {
      conversationId: CHAT, clientEnvelopeId: "message-client-123", protocolVersion: 1,
      envelopes: [{ recipientDeviceId: PEER_DEVICE, ciphertext: KEY }],
    }, { deliver, retract })).rejects.toMatchObject({ status: 502, code: "REALTIME_DELIVERY_FAILED" });
    expect(deliver).toHaveBeenCalledOnce();
    expect(createMany).toHaveBeenCalledOnce();
    expect(retract).toHaveBeenCalledOnce();
  });

  it("reuses deterministic message and envelope IDs after an early delivery was rolled back", async () => {
    const findMany = vi.fn()
      .mockResolvedValueOnce([{ id: PEER_DEVICE, userId: PEER }])
      .mockResolvedValueOnce([
        { id: DEVICE, userId: USER, e2eeKeyBundle: { id: "sender-key" } },
        { id: PEER_DEVICE, userId: PEER, e2eeKeyBundle: { id: "peer-key" } },
      ])
      .mockResolvedValueOnce([{ id: PEER_DEVICE, userId: PEER }])
      .mockResolvedValueOnce([
        { id: DEVICE, userId: USER, e2eeKeyBundle: { id: "sender-key" } },
        { id: PEER_DEVICE, userId: PEER, e2eeKeyBundle: { id: "peer-key" } },
      ]);
    const createMany = vi.fn()
      .mockRejectedValueOnce(new Error("temporary database failure"))
      .mockResolvedValueOnce({ count: 1 });
    const messageFindUnique = vi.fn().mockResolvedValue(null);
    const deliver = vi.fn().mockResolvedValue(undefined);
    const retract = vi.fn().mockResolvedValue(undefined);
    const service = new E2EERelayService({
      conversation: { findFirst: vi.fn().mockResolvedValue({ type: "DIRECT", encryptionMode: "E2EE", disappearAfterSeconds: null, members: [{ userId: USER }, { userId: PEER }] }) },
      device: { findFirst: vi.fn().mockResolvedValue({ protocolDeviceId: 3 }), findMany },
      userBlock: { findFirst: vi.fn().mockResolvedValue(null) },
      $transaction: vi.fn(async (callback: (tx: unknown) => Promise<unknown>) => callback({
        $queryRawUnsafe: vi.fn().mockResolvedValue([]),
        message: { findUnique: messageFindUnique, create: vi.fn().mockResolvedValue({}) },
        e2EEEnvelope: { findMany: vi.fn().mockResolvedValue([]), createMany },
      })),
    } as never);
    const input = {
      conversationId: CHAT, clientEnvelopeId: "message-client-stable-123", protocolVersion: 1,
      envelopes: [{ recipientDeviceId: PEER_DEVICE, ciphertext: KEY }],
    };

    await expect(service.sendEnvelopes(USER, DEVICE, input, { deliver, retract }))
      .rejects.toMatchObject({ status: 504, code: "PERSISTENCE_FAILED" });
    const recovered = await service.sendEnvelopes(USER, DEVICE, input, { deliver, retract });

    expect(recovered.inserted).toBe(1);
    expect(deliver).toHaveBeenCalledTimes(2);
    expect(deliver.mock.calls[1]![0][0]).toMatchObject({
      id: deliver.mock.calls[0]![0][0].id,
      messageId: deliver.mock.calls[0]![0][0].messageId,
    });
    expect(retract).toHaveBeenCalledOnce();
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
      userBlock: { findFirst: vi.fn().mockResolvedValue(null) },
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
  it("waits for the other direct-chat member and allows the requester to retry", async () => {
    const deviceFindMany = vi.fn();
    const memberAcceptanceUpdate = vi.fn().mockResolvedValue({ count: 1 });
    const service = new E2EERelayService({
      $transaction: vi.fn(async (callback: (tx: unknown) => Promise<unknown>) => callback({
        $queryRawUnsafe: vi.fn().mockResolvedValue([]),
        conversation: { findFirst: vi.fn().mockResolvedValue({
          type: "DIRECT", encryptionMode: "PLAINTEXT",
          members: [{ userId: USER, e2eeAcceptedAt: null }, { userId: PEER, e2eeAcceptedAt: null }],
        }) },
        conversationMember: {
          updateMany: memberAcceptanceUpdate,
          findMany: vi.fn().mockResolvedValue([
            { userId: USER, e2eeAcceptedAt: new Date() },
            { userId: PEER, e2eeAcceptedAt: null },
          ]),
        },
        device: { findMany: deviceFindMany },
      })),
    } as never);

    await expect(service.acceptConversationE2EE(USER, DEVICE, CHAT)).resolves.toMatchObject({
      enabled: false, acceptedByAll: false, acceptedCount: 1, consentRequested: true,
    });
    expect(deviceFindMany).not.toHaveBeenCalled();
    expect(memberAcceptanceUpdate).toHaveBeenCalledWith({
      where: { conversationId: CHAT, userId: USER, leftAt: null },
      data: { e2eeAcceptedAt: expect.any(Date) },
    });
  });

  it("enables E2EE when each member and the accepting device have keys, ignoring stale unkeyed sessions", async () => {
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
            { id: DEVICE, userId: USER, e2eeKeyBundle: { id: "sender-key" } },
            { id: PEER_DEVICE, userId: PEER, e2eeKeyBundle: { id: "peer-key" } },
            { id: "00000000-0000-4000-8000-0000000000f1", userId: PEER, e2eeKeyBundle: null },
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


describe("E2EERelayService encryption controls", () => {
  it("allows a conversation member to disable E2EE and resets consent for both members", async () => {
    const conversationUpdate = vi.fn().mockResolvedValue({ count: 1 });
    const memberUpdate = vi.fn().mockResolvedValue({ count: 2 });
    const service = new E2EERelayService({
      $transaction: vi.fn(async (callback: (tx: unknown) => Promise<unknown>) => callback({
        $queryRawUnsafe: vi.fn().mockResolvedValue([]),
        conversation: {
          findFirst: vi.fn().mockResolvedValue({
            type: "DIRECT",
            members: [{ userId: USER }, { userId: PEER }],
          }),
          updateMany: conversationUpdate,
        },
        conversationMember: { updateMany: memberUpdate },
      })),
    } as never);

    await expect(service.disableConversationE2EE(USER, CHAT)).resolves.toEqual({
      success: true,
      conversationId: CHAT,
      memberIds: [USER, PEER],
    });
    expect(conversationUpdate).toHaveBeenCalledWith({
      where: { id: CHAT },
      data: { encryptionMode: "PLAINTEXT" },
    });
    expect(memberUpdate).toHaveBeenCalledWith({
      where: { conversationId: CHAT, leftAt: null },
      data: { e2eeAcceptedAt: null },
    });
  });

  it("only lets an active conversation member decline an E2EE request", async () => {
    const lock = vi.fn().mockResolvedValue([]);
    const conversationFindFirst = vi.fn().mockResolvedValue({ encryptionMode: "PLAINTEXT" });
    const memberUpdate = vi.fn().mockResolvedValue({ count: 1 });
    const service = new E2EERelayService({
      $transaction: vi.fn(async (callback: (tx: unknown) => Promise<unknown>) => callback({
        $queryRawUnsafe: lock,
        conversation: { findFirst: conversationFindFirst },
        conversationMember: { updateMany: memberUpdate },
      })),
    } as never);

    await expect(service.declineConversationE2EE(PEER, CHAT)).resolves.toEqual({
      success: true,
      conversationId: CHAT,
    });
    expect(lock).toHaveBeenCalledOnce();
    expect(conversationFindFirst).toHaveBeenCalledWith({
      where: { id: CHAT, members: { some: { userId: PEER, leftAt: null } } },
      select: { encryptionMode: true },
    });
    expect(memberUpdate).toHaveBeenCalledWith({
      where: { conversationId: CHAT, userId: PEER, leftAt: null },
      data: { e2eeAcceptedAt: null },
    });
  });
});
