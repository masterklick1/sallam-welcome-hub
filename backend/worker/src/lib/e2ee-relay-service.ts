import type { PrismaClient } from "../generated/prisma/client";
import { ApiError } from "./api-error";
import type { MediaService } from "./media-service";

const PROTOCOL_VERSION = 1;
const ENVELOPE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_ONE_TIME_PREKEYS_PER_TYPE = 100;
const MAX_PROTOCOL_DEVICES = 5;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ID_PATTERN = /^[a-zA-Z0-9._:-]{8,128}$/;

type JsonRecord = Record<string, unknown>;
type OneTimePreKeyInput = { type: "EC" | "KEM"; keyId: number; publicKey: Uint8Array<ArrayBuffer>; signature?: Uint8Array<ArrayBuffer> };
type EnvelopeInput = { recipientDeviceId: string; ciphertext: Uint8Array<ArrayBuffer> };

export type E2EEPreparedEnvelope = {
  id: string; messageId: string; conversationId: string; senderUserId: string; senderDeviceId: string;
  senderProtocolDeviceId: number; recipientUserId: string; recipientDeviceId: string; protocolVersion: number;
  ciphertext: string; createdAt: Date;
};
export type E2EECachedAccessSnapshot = {
  conversationId: string;
  senderUserId: string;
  senderDeviceId: string;
  senderProtocolDeviceId: number;
  disappearAfterSeconds: number | null;
  activeDevices: Array<{ id: string; userId: string; protocolDeviceId: number; hasBundle: true }>;
};

export type E2EEEarlyDeliveryHooks = {
  deliver: (envelopes: E2EEPreparedEnvelope[]) => Promise<void>;
  retract: (messageId: string, userIds: string[]) => Promise<void>;
  schedulePersistence?: (task: Promise<{ inserted: number }>, messageId: string) => void;
};

type E2EEMediaService = Pick<MediaService, "prepareMessageAttachment" | "finalizeMessageAttachment" | "rollbackMessageAttachment">;

const isRecord = (value: unknown): value is JsonRecord =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function decodeBase64(value: unknown, minBytes: number, maxBytes: number, label: string): Uint8Array<ArrayBuffer> {
  if (typeof value !== "string" || value.length > Math.ceil(maxBytes * 4 / 3) + 8 ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    throw new ApiError(422, "VALIDATION_FAILED", `${label} is invalid.`);
  }
  let binary: string;
  try { binary = atob(value); }
  catch { throw new ApiError(422, "VALIDATION_FAILED", `${label} is invalid.`); }
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  if (bytes.length < minBytes || bytes.length > maxBytes) {
    throw new ApiError(422, "VALIDATION_FAILED", `${label} has an invalid size.`);
  }
  return bytes;
}

function encodeBase64(value: Uint8Array): string {
  let binary = "";
  for (const byte of value) binary += String.fromCharCode(byte);
  return btoa(binary);
}

// UUIDv8 identifiers derived from the stable client message ID make a retry
// after an early-but-rolled-back delivery reuse the same message/envelope IDs.
// The receiver can therefore reuse its already-decrypted in-memory message.
async function stableUuid(seed: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(seed)));
  const bytes = digest.slice(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x80;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function containsPrivateMaterial(value: unknown, depth = 0): boolean {
  if (depth > 6) return true;
  if (Array.isArray(value)) return value.some((item) => containsPrivateMaterial(item, depth + 1));
  if (!isRecord(value)) return false;
  for (const [key, item] of Object.entries(value)) {
    if (/(?:private|secret|seed|password|refresh.?token)/i.test(key)) return true;
    if (containsPrivateMaterial(item, depth + 1)) return true;
  }
  return false;
}

function parsePublicBundle(value: unknown, protocolDeviceId: number, registrationId: number): JsonRecord {
  if (!isRecord(value)) throw new ApiError(422, "VALIDATION_FAILED", "Public key bundle is invalid.");
  const serialized = JSON.stringify(value);
  if (serialized.length > 32_768 || containsPrivateMaterial(value) ||
      value.deviceId !== protocolDeviceId || protocolDeviceId < 1 || protocolDeviceId > MAX_PROTOCOL_DEVICES || value.registrationId !== registrationId ||
      !isRecord(value.identity) || !isRecord(value.ecSignedPreKey) || !isRecord(value.kemLastResortPreKey) ||
      !Number.isSafeInteger(value.ecSignedPreKey.keyId) || value.ecSignedPreKey.publicKey == null || value.ecSignedPreKey.signature == null ||
      !Number.isSafeInteger(value.kemLastResortPreKey.keyId) || value.kemLastResortPreKey.publicKey == null || value.kemLastResortPreKey.signature == null) {
    throw new ApiError(422, "VALIDATION_FAILED", "Public key bundle is invalid or contains private material.");
  }
  return value;
}

function parseOneTimePreKeys(value: unknown): OneTimePreKeyInput[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 200) {
    throw new ApiError(422, "VALIDATION_FAILED", "At most 100 EC and 100 KEM one-time prekeys can be uploaded at once.");
  }
  const ids = new Set<string>();
  const counts = { EC: 0, KEM: 0 };
  return value.map((item) => {
    if (!isRecord(item) || Object.keys(item).some((key) => !["type", "keyId", "publicKey", "signature"].includes(key)) ||
        (item.type !== "EC" && item.type !== "KEM") ||
        !Number.isSafeInteger(item.keyId) || (item.keyId as number) < 0 || (item.keyId as number) > 2_147_483_647) {
      throw new ApiError(422, "VALIDATION_FAILED", "One-time prekey metadata is invalid.");
    }
    const type = item.type;
    const keyId = item.keyId as number;
    const uniqueId = type + ":" + keyId;
    if (ids.has(uniqueId)) throw new ApiError(422, "VALIDATION_FAILED", "One-time prekey identifiers must be unique per type.");
    ids.add(uniqueId);
    counts[type] += 1;
    if (counts[type] > MAX_ONE_TIME_PREKEYS_PER_TYPE) {
      throw new ApiError(422, "VALIDATION_FAILED", "At most 100 one-time prekeys of each type can be uploaded.");
    }
    const publicKey = decodeBase64(item.publicKey, type === "EC" ? 32 : 1569, type === "EC" ? 32 : 1569, "One-time prekey");
    const signature = type === "KEM" ? decodeBase64(item.signature, 64, 64, "KEM one-time prekey signature") : undefined;
    if (type === "EC" && item.signature !== undefined) {
      throw new ApiError(422, "VALIDATION_FAILED", "EC one-time prekeys must not include a signature.");
    }
    return { type, keyId, publicKey, ...(signature ? { signature } : {}) };
  });
}

export class E2EERelayService {
  constructor(private readonly db: PrismaClient, private readonly now: () => Date = () => new Date()) {}

  async getOrAssignProtocolDeviceId(userId: string, deviceId: string) {
    return this.db.$transaction(async (tx) => {
      // Serialize slot allocation for this account so concurrent first-time
      // device registrations cannot receive the same numeric protocol ID.
      await tx.$queryRawUnsafe('SELECT "id" FROM "User" WHERE "id" = $1::uuid FOR UPDATE', userId);
      const now = this.now();

      // Expired/revoked devices must not reserve scarce Signal protocol slots.
      // Invalidate their server-side bundles before those slots can be reused.
      const inactiveDevices = await tx.device.findMany({
        where: {
          userId,
          protocolDeviceId: { not: null },
          sessions: { none: { revokedAt: null, expiresAt: { gt: now } } },
        },
        select: { id: true },
      });
      const inactiveDeviceIds = inactiveDevices.map((item) => item.id);
      if (inactiveDeviceIds.length) {
        await tx.device.updateMany({
          where: { userId, id: { in: inactiveDeviceIds } },
          data: { protocolDeviceId: null },
        });
        await tx.deviceKeyBundle.deleteMany({ where: { deviceId: { in: inactiveDeviceIds } } });
        await tx.deviceOneTimePreKey.deleteMany({ where: { deviceId: { in: inactiveDeviceIds } } });
      }

      const device = await tx.device.findFirst({
        where: { id: deviceId, userId },
        select: { protocolDeviceId: true },
      });
      if (!device) throw new ApiError(404, "NOT_FOUND", "Device was not found.");

      const otherActiveDevices = await tx.device.findMany({
        where: {
          userId,
          id: { not: deviceId },
          sessions: { some: { revokedAt: null, expiresAt: { gt: now } } },
        },
        select: { protocolDeviceId: true },
      });
      const occupiedSlots = new Set(
        otherActiveDevices
          .map((item) => item.protocolDeviceId)
          .filter((slot): slot is number => slot !== null),
      );

      if (device.protocolDeviceId !== null) {
        if (device.protocolDeviceId !== 1 && !occupiedSlots.has(1)) {
          const promoted = await tx.device.updateMany({
            where: { id: deviceId, userId, protocolDeviceId: device.protocolDeviceId },
            data: { protocolDeviceId: 1 },
          });
          if (promoted.count !== 1) {
            throw new ApiError(409, "CONFLICT", "Could not promote this device to the primary E2EE slot.");
          }
          // The old bundle advertises the previous protocol device ID. Force
          // this active device to publish a fresh bundle for slot 1.
          await tx.deviceKeyBundle.deleteMany({ where: { deviceId } });
          await tx.deviceOneTimePreKey.deleteMany({ where: { deviceId } });
          return { protocolDeviceId: 1 };
        }
        return { protocolDeviceId: device.protocolDeviceId };
      }

      let protocolDeviceId = 1;
      while (occupiedSlots.has(protocolDeviceId)) protocolDeviceId += 1;
      if (protocolDeviceId > MAX_PROTOCOL_DEVICES) {
        throw new ApiError(409, "CONFLICT", "This account already has the maximum of five E2EE devices.");
      }
      const updated = await tx.device.updateMany({
        where: { id: deviceId, userId, protocolDeviceId: null },
        data: { protocolDeviceId },
      });
      if (updated.count !== 1) throw new ApiError(409, "CONFLICT", "Could not assign a protocol device slot.");
      return { protocolDeviceId };
    });
  }

  async registerDeviceKeys(userId: string, deviceId: string, value: unknown) {
    if (!isRecord(value) || Object.keys(value).some((key) => !["protocolVersion", "registrationId", "publicBundle", "oneTimePreKeys"].includes(key)) ||
        value.protocolVersion !== PROTOCOL_VERSION ||
        !Number.isSafeInteger(value.registrationId) || (value.registrationId as number) < 1 || (value.registrationId as number) > 16_383) {
      throw new ApiError(422, "VALIDATION_FAILED", "E2EE device registration is invalid.");
    }
    if (!isRecord(value.publicBundle) || !Number.isSafeInteger(value.publicBundle.deviceId)) {
      throw new ApiError(422, "VALIDATION_FAILED", "Public key bundle device identifier is invalid.");
    }
    const publicBundle = parsePublicBundle(value.publicBundle, value.publicBundle.deviceId as number, value.registrationId as number);
    const device = await this.db.device.findFirst({
      where: { id: deviceId, userId },
      select: { protocolDeviceId: true },
    });
    if (!device || device.protocolDeviceId === null) {
      throw new ApiError(409, "CONFLICT", "Request a server-assigned protocol device slot before registering keys.");
    }
    const protocolDeviceId = device.protocolDeviceId;
    if (publicBundle.deviceId !== protocolDeviceId) {
      throw new ApiError(409, "CONFLICT", "The public bundle does not match this device's server-assigned protocol slot.");
    }
    const oneTimePreKeys = parseOneTimePreKeys(value.oneTimePreKeys);
    const now = this.now();

    let insertedPrekeys = 0;
    try {
      await this.db.$transaction(async (tx) => {
        await tx.deviceKeyBundle.upsert({
        where: { deviceId },
        create: {
          userId,
          deviceId,
          protocolVersion: PROTOCOL_VERSION,
          registrationId: value.registrationId as number,
          publicBundle: publicBundle as never,
        },
        update: {
          userId,
          protocolVersion: PROTOCOL_VERSION,
          registrationId: value.registrationId as number,
          publicBundle: publicBundle as never,
        },
      });
      if (oneTimePreKeys.length) {
        const inserted = await tx.deviceOneTimePreKey.createMany({
          data: oneTimePreKeys.map((key) => ({
            deviceId, type: key.type, keyId: key.keyId, publicKey: key.publicKey,
            signature: key.signature ?? null, createdAt: now,
          })),
          skipDuplicates: true,
        });
        insertedPrekeys = inserted.count;
        const [ecAvailable, kemAvailable] = await Promise.all([
          tx.deviceOneTimePreKey.count({ where: { deviceId, type: "EC", consumedAt: null } }),
          tx.deviceOneTimePreKey.count({ where: { deviceId, type: "KEM", consumedAt: null } }),
        ]);
        if (ecAvailable > MAX_ONE_TIME_PREKEYS_PER_TYPE || kemAvailable > MAX_ONE_TIME_PREKEYS_PER_TYPE) {
          throw new ApiError(422, "VALIDATION_FAILED", "This device has too many unused one-time prekeys of one type.");
        }
      }
      });
    } catch (error) {
      if (isRecord(error) && error.code === "P2002") {
        throw new ApiError(409, "CONFLICT", "This device already has a conflicting public key bundle.");
      }
      throw error;
    }

    const [ecAvailable, kemAvailable] = await Promise.all([
      this.db.deviceOneTimePreKey.count({ where: { deviceId, type: "EC", consumedAt: null } }),
      this.db.deviceOneTimePreKey.count({ where: { deviceId, type: "KEM", consumedAt: null } }),
    ]);
    return {
      registered: true, protocolVersion: PROTOCOL_VERSION, protocolDeviceId,
      uploadedPrekeys: insertedPrekeys, availablePrekeys: { ec: ecAvailable, kem: kemAvailable },
    };
  }

  private async consumeOneTimePreKey(deviceId: string, type: "EC" | "KEM"): Promise<{ keyId: number; publicKey: string; signature?: string } | null> {
    // The conditional update is the atomic claim. If another request won the
    // race for the first row, try the next available key instead of reusing it.
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const candidate = await this.db.deviceOneTimePreKey.findFirst({
        where: { deviceId, type, consumedAt: null },
        orderBy: { keyId: "asc" },
        select: { id: true, keyId: true, publicKey: true, signature: true },
      });
      if (!candidate) return null;
      const claimed = await this.db.deviceOneTimePreKey.updateMany({
        where: { id: candidate.id, deviceId, type, consumedAt: null },
        data: { consumedAt: this.now() },
      });
      if (claimed.count === 1) return {
        keyId: candidate.keyId,
        publicKey: encodeBase64(candidate.publicKey),
        ...(candidate.signature ? { signature: encodeBase64(candidate.signature) } : {}),
      };
    }
    return null;
  }

  async getConversationBundles(userId: string, deviceId: string, conversationId: string, options: unknown = {}) {
    if (!isRecord(options) || Object.keys(options).some((key) => !["claimPrekeys", "deviceIds"].includes(key)) ||
        (options.claimPrekeys !== undefined && typeof options.claimPrekeys !== "boolean")) {
      throw new ApiError(422, "VALIDATION_FAILED", "Conversation bundle request is invalid.");
    }
    const claimPrekeys = options.claimPrekeys === true;
    let requestedDeviceIds: string[] | undefined;
    if (options.deviceIds !== undefined) {
      if (!Array.isArray(options.deviceIds) || options.deviceIds.length > 64 ||
          options.deviceIds.some((id) => typeof id !== "string" || !UUID.test(id)) ||
          new Set(options.deviceIds).size !== options.deviceIds.length) {
        throw new ApiError(422, "VALIDATION_FAILED", "Requested device identifiers are invalid.");
      }
      requestedDeviceIds = options.deviceIds as string[];
    }
    if (!UUID.test(conversationId)) throw new ApiError(422, "VALIDATION_FAILED", "Conversation identifier is invalid.");
    const conversation = await this.db.conversation.findFirst({
      where: { id: conversationId, members: { some: { userId, leftAt: null } } },
      select: { type: true, encryptionMode: true, disappearAfterSeconds: true, members: { where: { leftAt: null }, select: { userId: true } } },
    });
    if (!conversation) throw new ApiError(404, "NOT_FOUND", "Conversation not found.");

    const memberIds = conversation.members.map((member) => member.userId);
    const peerIds = memberIds.filter((memberId) => memberId !== userId);
    if (conversation.type === "DIRECT" && peerIds.length) {
      const blocked = await this.db.userBlock.findFirst({
        where: {
          OR: [
            { actorId: userId, targetUserId: { in: peerIds } },
            { actorId: { in: peerIds }, targetUserId: userId },
          ],
        },
        select: { id: true },
      });
      if (blocked) throw new ApiError(403, "FORBIDDEN", "Encrypted key bundles are unavailable for this conversation.");
    }

    const devices = await this.db.device.findMany({
      where: {
        userId: { in: memberIds },
        id: requestedDeviceIds ? { in: requestedDeviceIds.filter((id) => id !== deviceId), not: deviceId } : { not: deviceId },
        protocolDeviceId: { not: null },
        sessions: { some: { revokedAt: null, expiresAt: { gt: this.now() } } },
        e2eeKeyBundle: { isNot: null },
      },
      select: { id: true, userId: true, protocolDeviceId: true },
    });
    if (!devices.length) return { protocolVersion: PROTOCOL_VERSION, bundles: [] };

    const deviceIds = devices.map((device) => device.id);
    const bundles = await this.db.deviceKeyBundle.findMany({
      where: { deviceId: { in: deviceIds }, protocolVersion: PROTOCOL_VERSION },
      select: { deviceId: true, userId: true, registrationId: true, publicBundle: true },
    });
    const byDevice = new Map(devices.map((device) => [device.id, device]));
    const result = [];
    for (const bundle of bundles) {
      const device = byDevice.get(bundle.deviceId);
      if (!device || device.protocolDeviceId === null) continue;
      const ecOneTimePreKey = claimPrekeys ? await this.consumeOneTimePreKey(bundle.deviceId, "EC") : null;
      const kemOneTimePreKey = claimPrekeys ? await this.consumeOneTimePreKey(bundle.deviceId, "KEM") : null;
      result.push({
        userId: device.userId,
        deviceId: bundle.deviceId,
        protocolVersion: PROTOCOL_VERSION,
        registrationId: bundle.registrationId,
        protocolDeviceId: device.protocolDeviceId,
        publicBundle: bundle.publicBundle,
        ecOneTimePreKey,
        kemOneTimePreKey,
      });
    }
    return { protocolVersion: PROTOCOL_VERSION, bundles: result };
  }

  async acceptConversationE2EE(userId: string, deviceId: string, conversationId: string) {
    const now = this.now();
    return this.db.$transaction(async (tx) => {
      await tx.$queryRawUnsafe('SELECT "id" FROM "Conversation" WHERE "id" = $1::uuid FOR UPDATE', conversationId);
      const conversation = await tx.conversation.findFirst({
        where: { id: conversationId, members: { some: { userId, leftAt: null } } },
        select: {
          type: true,
          encryptionMode: true,
          members: { where: { leftAt: null }, select: { userId: true, e2eeAcceptedAt: true } },
        },
      });
      if (!conversation) throw new ApiError(404, "NOT_FOUND", "Conversation not found.");
      if (conversation.type !== "DIRECT" || conversation.members.length !== 2) {
        throw new ApiError(409, "CONFLICT", "E2EE is currently available for one-to-one conversations only.");
      }
      if (conversation.encryptionMode === "E2EE") return { enabled: true, acceptedByAll: true, missingDeviceCount: 0 };

      // Repeated accepts are intentional: they refresh the request and let the
      // API re-notify the peer if the first realtime event was missed.
      const acceptance = await tx.conversationMember.updateMany({
        where: { conversationId, userId, leftAt: null },
        data: { e2eeAcceptedAt: now },
      });
      const members = await tx.conversationMember.findMany({
        where: { conversationId, leftAt: null },
        select: { userId: true, e2eeAcceptedAt: true },
      });
      const acceptedByAll = members.length === 2 && members.every((member) => member.e2eeAcceptedAt !== null);
      if (!acceptedByAll) {
        return { enabled: false, acceptedByAll: false, acceptedCount: members.filter((member) => member.e2eeAcceptedAt !== null).length, missingDeviceCount: 0, consentRequested: true };
      }

      const memberIds = members.map((member) => member.userId);
      const activeDevices = await tx.device.findMany({
        where: {
          userId: { in: memberIds },
          sessions: { some: { revokedAt: null, expiresAt: { gt: now } } },
        },
        select: { id: true, userId: true, e2eeKeyBundle: { select: { id: true } } },
      });
      // Old active sessions without a bundle must not block the whole chat.
      // Each member needs at least one active keyed device, and the device
      // performing this acceptance must itself have a registered bundle.
      const membersMissingKeyedDevice = memberIds.filter((memberId) =>
        !activeDevices.some((device) => device.userId === memberId && !!device.e2eeKeyBundle));
      const currentDeviceReady = activeDevices.some((device) =>
        device.id === deviceId && !!device.e2eeKeyBundle);
      const missingDeviceCount = membersMissingKeyedDevice.length + (currentDeviceReady ? 0 : 1);
      if (missingDeviceCount > 0) {
        return { enabled: false, acceptedByAll: true, acceptedCount: 2, missingDeviceCount };
      }

      await tx.conversation.updateMany({
        where: { id: conversationId, encryptionMode: "PLAINTEXT" },
        data: { encryptionMode: "E2EE" },
      });
      return { enabled: true, acceptedByAll: true, acceptedCount: 2, missingDeviceCount: 0 };
    });
  }

  async declineConversationE2EE(userId: string, conversationId: string) {
    if (!UUID.test(conversationId)) throw new ApiError(422, "VALIDATION_FAILED", "Conversation identifier is invalid.");
    return this.db.$transaction(async (tx) => {
      await tx.$queryRawUnsafe('SELECT "id" FROM "Conversation" WHERE "id" = $1::uuid FOR UPDATE', conversationId);
      const conversation = await tx.conversation.findFirst({
        where: { id: conversationId, members: { some: { userId, leftAt: null } } },
        select: { encryptionMode: true },
      });
      if (!conversation) throw new ApiError(404, "NOT_FOUND", "Conversation not found.");
      if (conversation.encryptionMode === "E2EE") {
        throw new ApiError(409, "CONFLICT", "This conversation already has end-to-end encryption enabled.");
      }
      await tx.conversationMember.updateMany({
        where: { conversationId, userId, leftAt: null },
        data: { e2eeAcceptedAt: null },
      });
      return { success: true, conversationId };
    });
  }

  async disableConversationE2EE(userId: string, conversationId: string) {
    if (!UUID.test(conversationId)) throw new ApiError(422, "VALIDATION_FAILED", "Conversation identifier is invalid.");
    return this.db.$transaction(async (tx) => {
      await tx.$queryRawUnsafe('SELECT "id" FROM "Conversation" WHERE "id" = $1::uuid FOR UPDATE', conversationId);
      const conversation = await tx.conversation.findFirst({
        where: { id: conversationId, members: { some: { userId, leftAt: null } } },
        select: { type: true, members: { where: { leftAt: null }, select: { userId: true } } },
      });
      if (!conversation) throw new ApiError(404, "NOT_FOUND", "Conversation not found.");
      if (conversation.type !== "DIRECT" || conversation.members.length !== 2) {
        throw new ApiError(409, "CONFLICT", "E2EE is currently available for one-to-one conversations only.");
      }
      await tx.conversation.updateMany({
        where: { id: conversationId },
        data: { encryptionMode: "PLAINTEXT" },
      });
      await tx.conversationMember.updateMany({
        where: { conversationId, leftAt: null },
        data: { e2eeAcceptedAt: null },
      });
      return { success: true, conversationId, memberIds: conversation.members.map((member) => member.userId) };
    });
  }

  /**
   * Low-latency path: one SQL round-trip validates the sender, conversation,
   * block state and complete active device set. Realtime relay is awaited
   * before persistence is scheduled in the Worker background context.
   */
  async sendEnvelopesRelayFirst(userId: string, sessionId: string, value: unknown, hooks: E2EEEarlyDeliveryHooks, cachedAccess?: E2EECachedAccessSnapshot | null, mediaService?: E2EEMediaService) {
    if (!isRecord(value) || Object.keys(value).some((key) => !["conversationId", "clientEnvelopeId", "protocolVersion", "envelopes", "isForwarded", "kind", "uploadId", "type", "requestId"].includes(key)) ||
        !UUID.test(String(value.conversationId ?? "")) ||
        !ID_PATTERN.test(String(value.clientEnvelopeId ?? "")) || value.protocolVersion !== PROTOCOL_VERSION ||
        !Array.isArray(value.envelopes) || value.envelopes.length < 1 || value.envelopes.length > 64) {
      throw new ApiError(422, "VALIDATION_FAILED", "Encrypted envelope request is invalid.");
    }
    const kind = value.kind ?? (value.uploadId !== undefined ? "FILE" : "TEXT");
    if (!["TEXT", "IMAGE", "VIDEO", "AUDIO", "VOICE", "FILE"].includes(String(kind))) {
      throw new ApiError(422, "VALIDATION_FAILED", "Encrypted message kind is invalid.");
    }
    if (value.uploadId !== undefined && (typeof value.uploadId !== "string" || !UUID.test(value.uploadId))) {
      throw new ApiError(422, "VALIDATION_FAILED", "Encrypted media upload reference is invalid.");
    }
    if ((kind === "TEXT") !== (value.uploadId === undefined)) {
      throw new ApiError(422, "VALIDATION_FAILED", "Encrypted media messages require exactly one staged upload.");
    }
    if (value.uploadId !== undefined && !mediaService) {
      throw new ApiError(503, "SERVICE_NOT_CONFIGURED", "Encrypted media storage is not configured.");
    }
    const conversationId = value.conversationId as string;
    const clientEnvelopeId = value.clientEnvelopeId as string;
    const parsed: EnvelopeInput[] = [];
    const seen = new Set<string>();
    for (const item of value.envelopes) {
      if (!isRecord(item) || Object.keys(item).some((key) => !["recipientDeviceId", "ciphertext"].includes(key)) ||
          typeof item.recipientDeviceId !== "string" || !UUID.test(item.recipientDeviceId) || seen.has(item.recipientDeviceId)) {
        throw new ApiError(422, "VALIDATION_FAILED", "Recipient device list is invalid.");
      }
      seen.add(item.recipientDeviceId);
      parsed.push({
        recipientDeviceId: item.recipientDeviceId,
        ciphertext: decodeBase64(item.ciphertext, 16, 16_384, "Encrypted envelope"),
      });
    }

    type PreflightRow = {
      conversation_id: string | null;
      conversation_type: string | null;
      sender_device_id: string | null;
      sender_is_member: boolean;
      encryption_mode: string;
      disappear_after_seconds: number | null;
      sender_protocol_device_id: number | null;
      blocked: boolean;
      active_device_id: string | null;
      active_user_id: string | null;
      active_protocol_device_id: number | null;
      has_bundle: boolean | null;
      existing_message_id: string | null;
      existing_conversation_id: string | null;
      existing_encryption_version: number | null;
      existing_kind: string | null;
      existing_text: string | null;
      existing_envelopes: Array<{ id: string; recipient_user_id: string; recipient_device_id: string; ciphertext: string; created_at: string }>;
    };
    const startedAt = performance.now();
    const preflightStartedAt = startedAt;
    const now = this.now();
    const cacheHit = !!cachedAccess && cachedAccess.conversationId === conversationId &&
      cachedAccess.senderUserId === userId && cachedAccess.activeDevices.some((device) => device.id === cachedAccess.senderDeviceId);
    const rows: PreflightRow[] = cacheHit
      ? [{
          conversation_id: conversationId, conversation_type: "DIRECT", sender_device_id: cachedAccess!.senderDeviceId,
          sender_is_member: true, encryption_mode: "E2EE", disappear_after_seconds: cachedAccess!.disappearAfterSeconds,
          sender_protocol_device_id: cachedAccess!.senderProtocolDeviceId, blocked: false,
          active_device_id: null, active_user_id: null, active_protocol_device_id: null, has_bundle: null,
          existing_message_id: null, existing_conversation_id: null, existing_encryption_version: null, existing_kind: null, existing_text: null,
          existing_envelopes: [],
        }, ...cachedAccess!.activeDevices.map((device) => ({
          conversation_id: conversationId, conversation_type: "DIRECT", sender_device_id: cachedAccess!.senderDeviceId,
          sender_is_member: true, encryption_mode: "E2EE", disappear_after_seconds: cachedAccess!.disappearAfterSeconds,
          sender_protocol_device_id: cachedAccess!.senderProtocolDeviceId, blocked: false,
          active_device_id: device.id, active_user_id: device.userId, active_protocol_device_id: device.protocolDeviceId, has_bundle: true,
          existing_message_id: null, existing_conversation_id: null, existing_encryption_version: null, existing_kind: null, existing_text: null,
          existing_envelopes: [],
        }))]
      : await this.db.$queryRawUnsafe<PreflightRow[]>(`
      WITH access AS (
        SELECT c."id"::text AS conversation_id, c."type"::text AS conversation_type,
          c."encryptionMode"::text AS encryption_mode, c."disappearAfterSeconds" AS disappear_after_seconds,
          sender."id"::text AS sender_device_id, sender_member."id" IS NOT NULL AS sender_is_member,
          sender."protocolDeviceId" AS sender_protocol_device_id,
          EXISTS (
            SELECT 1 FROM "ConversationMember" peer
            JOIN "UserBlock" block ON
              (block."actorId" = $1::uuid AND block."targetUserId" = peer."userId") OR
              (block."actorId" = peer."userId" AND block."targetUserId" = $1::uuid)
            WHERE peer."conversationId" = c."id" AND peer."leftAt" IS NULL AND peer."userId" <> $1::uuid
          ) AS blocked,
          existing."id"::text AS existing_message_id,
          existing."conversationId"::text AS existing_conversation_id,
          existing."encryptionVersion" AS existing_encryption_version,
          existing."kind"::text AS existing_kind,
          existing."text" AS existing_text,
          COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
              'id', e."id"::text, 'recipient_user_id', e."recipientUserId"::text,
              'recipient_device_id', e."recipientDeviceId"::text,
              'ciphertext', replace(encode(e."ciphertext", 'base64'), E'\\n', ''),
              'created_at', e."createdAt"::text
            ))
            FROM "E2EEEnvelope" e
            WHERE e."messageId" = existing."id" AND e."senderDeviceId" = sender."id"
              AND e."conversationId" = c."id" AND e."clientEnvelopeId" = $4
              AND e."expiresAt" > $5
          ), '[]'::jsonb) AS existing_envelopes
        FROM "Session" auth_session
        JOIN "User" account ON account."id" = auth_session."userId" AND account."isActive" = TRUE
        LEFT JOIN "Conversation" c ON c."id" = $3::uuid
        LEFT JOIN "ConversationMember" sender_member ON sender_member."conversationId" = c."id"
          AND sender_member."userId" = $1::uuid AND sender_member."leftAt" IS NULL
        LEFT JOIN "Device" sender ON sender."id" = auth_session."deviceId" AND sender."userId" = $1::uuid
          AND sender."protocolDeviceId" IS NOT NULL
        LEFT JOIN "Message" existing ON existing."senderId" = $1::uuid AND existing."clientMessageId" = $4
        WHERE auth_session."id" = $2::uuid AND auth_session."userId" = $1::uuid
          AND auth_session."revokedAt" IS NULL AND auth_session."expiresAt" > $5
      ),
      active_devices AS (
        SELECT d."id"::text AS active_device_id, d."userId"::text AS active_user_id,
          d."protocolDeviceId" AS active_protocol_device_id,
          EXISTS (SELECT 1 FROM "DeviceKeyBundle" bundle WHERE bundle."deviceId" = d."id") AS has_bundle
        FROM "ConversationMember" member
        JOIN "Device" d ON d."userId" = member."userId"
        WHERE member."conversationId" = $3::uuid AND member."leftAt" IS NULL
          AND d."protocolDeviceId" IS NOT NULL
          AND EXISTS (SELECT 1 FROM "DeviceKeyBundle" bundle WHERE bundle."deviceId" = d."id")
          AND EXISTS (
            SELECT 1 FROM "Session" session
            WHERE session."userId" = d."userId" AND session."deviceId" = d."id"
              AND session."revokedAt" IS NULL AND session."expiresAt" > $5
          )
      )
      SELECT access.*, active_devices.active_device_id, active_devices.active_user_id,
        active_devices.active_protocol_device_id, active_devices.has_bundle
      FROM access LEFT JOIN active_devices ON TRUE
    `, userId, sessionId, conversationId, clientEnvelopeId, now);

    const preflightMs = performance.now() - preflightStartedAt;
    if (!rows.length) throw new ApiError(401, "UNAUTHORIZED", "Session is no longer active.");
    const first = rows[0]!;
    if (!first.conversation_id || !first.sender_is_member) throw new ApiError(404, "NOT_FOUND", "Conversation not found.");
    if (!first.sender_device_id || first.sender_protocol_device_id === null) {
      throw new ApiError(409, "CONFLICT", "The sender device has no server-assigned protocol slot.");
    }
    if (first.encryption_mode !== "E2EE") throw new ApiError(409, "CONFLICT", "This conversation has not enabled end-to-end encryption.");
    if (first.conversation_type !== "DIRECT") throw new ApiError(409, "CONFLICT", "Encrypted group conversations are not enabled yet.");
    if (first.blocked) throw new ApiError(403, "FORBIDDEN", "Encrypted delivery is unavailable for this conversation.");

    const senderDeviceId = first.sender_device_id!;
    if (seen.has(senderDeviceId)) throw new ApiError(422, "VALIDATION_FAILED", "A device cannot send an envelope to itself.");
    const activeDevices = rows
      .filter((row) => row.active_device_id !== null)
      .map((row) => ({
        id: row.active_device_id!,
        userId: row.active_user_id!,
        protocolDeviceId: row.active_protocol_device_id,
        hasBundle: row.has_bundle === true,
      }));
    if (!activeDevices.some((device) => device.id === senderDeviceId)) {
      throw new ApiError(409, "CONFLICT", "The sender device is not active.");
    }
    if (activeDevices.some((device) => !device.hasBundle || device.protocolDeviceId === null)) {
      throw new ApiError(409, "E2EE_DEVICE_NOT_READY", "Every active device in this conversation must register its encryption keys first.");
    }
    const expected = activeDevices.filter((device) => device.id !== senderDeviceId);
    const suppliedIds = parsed.map((item) => item.recipientDeviceId).sort();
    const expectedIds = expected.map((device) => device.id).sort();
    if (expectedIds.length !== suppliedIds.length || expectedIds.some((id, index) => id !== suppliedIds[index])) {
      throw new ApiError(409, "E2EE_DEVICE_SET_CHANGED", "The active device list changed. Refresh device keys and retry.");
    }

    const messageId = await stableUuid("sallam:e2ee:message:" + userId + ":" + clientEnvelopeId);
    if (first.existing_message_id && value.uploadId === undefined) {
      if (first.existing_conversation_id !== conversationId || first.existing_encryption_version !== PROTOCOL_VERSION || first.existing_kind !== kind || first.existing_text !== null) {
        throw new ApiError(409, "CONFLICT", "This message identifier is already used by another message.");
      }
      const stored = first.existing_envelopes ?? [];
      const byDevice = new Map(stored.map((item) => [item.recipient_device_id, item]));
      if (stored.length !== parsed.length || parsed.some((item) => {
        const prior = byDevice.get(item.recipientDeviceId);
        return !prior || prior.ciphertext !== encodeBase64(item.ciphertext);
      })) {
        throw new ApiError(409, "CONFLICT", "This message identifier was already used with a different encrypted payload.");
      }
      return {
        messageId: first.existing_message_id, accepted: stored.length, inserted: 0,
        envelopes: stored.map((item) => ({
          id: item.id, messageId: first.existing_message_id!, conversationId,
          senderUserId: userId, senderDeviceId, senderProtocolDeviceId: first.sender_protocol_device_id!,
          recipientUserId: item.recipient_user_id, recipientDeviceId: item.recipient_device_id,
          protocolVersion: PROTOCOL_VERSION, ciphertext: item.ciphertext, createdAt: new Date(item.created_at),
        })),
        accessSnapshot: {
          conversationId, senderUserId: userId, senderDeviceId,
          senderProtocolDeviceId: first.sender_protocol_device_id!,
          disappearAfterSeconds: first.disappear_after_seconds,
          activeDevices: activeDevices.map((device) => ({
            id: device.id, userId: device.userId, protocolDeviceId: device.protocolDeviceId!, hasBundle: true as const,
          })),
        } satisfies E2EECachedAccessSnapshot,
      };
    }

    const expiresAt = new Date(now.getTime() + ENVELOPE_TTL_MS);
    const recipients = new Map(expected.map((device) => [device.id, device]));
    const prepared: E2EEPreparedEnvelope[] = await Promise.all(parsed.map(async (item) => {
      const recipient = recipients.get(item.recipientDeviceId)!;
      return {
        id: await stableUuid("sallam:e2ee:envelope:" + messageId + ":" + recipient.id),
        messageId, conversationId, senderUserId: userId, senderDeviceId,
        senderProtocolDeviceId: first.sender_protocol_device_id!, recipientUserId: recipient.userId,
        recipientDeviceId: recipient.id, protocolVersion: PROTOCOL_VERSION,
        ciphertext: encodeBase64(item.ciphertext), createdAt: now,
      };
    }));

    const preparedMedia = value.uploadId !== undefined
      ? await mediaService!.prepareMessageAttachment(value.uploadId)
      : undefined;

    // Deliver before touching the message/envelope tables. If one account's
    // gateway fails, wait for every fan-out attempt, then retract all partial
    // deliveries before reporting failure to the sender.
    const relayStartedAt = performance.now();
    try {
      await hooks.deliver(prepared);
      console.info("[SALLAM_E2EE_LATENCY]", JSON.stringify({ preflightMs: Math.round(preflightMs), relayMs: Math.round(performance.now() - relayStartedAt), totalMs: Math.round(performance.now() - startedAt), recipientDevices: prepared.length }));
    } catch (error) {
      if (preparedMedia) await mediaService!.rollbackMessageAttachment(preparedMedia).catch((cleanupError) => {
        console.error("[SALLAM_E2EE] encrypted media rollback failed after relay error", String(cleanupError));
      });
      await hooks.retract(messageId, [...new Set([userId, ...prepared.map((item) => item.recipientUserId)])]).catch((retractError) => {
        console.error("[SALLAM_E2EE] failed to retract partial realtime delivery", String(retractError));
      });
      throw new ApiError(502, "REALTIME_DELIVERY_FAILED", "Encrypted message delivery could not be confirmed by the realtime gateway. Retry with the same client message identifier.");
    }

    const persist = async (): Promise<{ inserted: number }> => {
      try {
        const persisted = await this.db.$transaction(async (tx) => {
          // Prisma cannot deserialize PostgreSQL's void return type. Cast the
          // advisory-lock result to text so the transaction can continue.
          await tx.$queryRawUnsafe(
            "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))::text AS locked",
            userId + ":" + clientEnvelopeId,
          );
          // Cached access is only a relay hint. Revalidate session, membership and block
          // state inside the persistence transaction; failed validation retracts early delivery.
          const [activeSession, activeMembership, activeBlock] = await Promise.all([
            tx.session.findFirst({ where: { id: sessionId, userId, revokedAt: null, expiresAt: { gt: now }, deviceId: senderDeviceId }, select: { id: true } }),
            tx.conversationMember.findFirst({ where: { conversationId, userId, leftAt: null }, select: { id: true } }),
            tx.userBlock.findFirst({ where: { OR: [
              { actorId: userId, targetUserId: { in: [...new Set(prepared.map((item) => item.recipientUserId))] } },
              { targetUserId: userId, actorId: { in: [...new Set(prepared.map((item) => item.recipientUserId))] } },
            ] }, select: { id: true } }),
          ]);
          if (!activeSession) throw new ApiError(401, "UNAUTHORIZED", "Session is no longer active.");
          if (!activeMembership) throw new ApiError(404, "NOT_FOUND", "Conversation not found.");
          if (activeBlock) throw new ApiError(403, "FORBIDDEN", "Encrypted delivery is unavailable for this conversation.");

          const existing = await tx.message.findUnique({
            where: { senderId_clientMessageId: { senderId: userId, clientMessageId: clientEnvelopeId } },
            select: { id: true, conversationId: true, encryptionVersion: true, text: true, kind: true, attachments: { select: { storageKey: true } } },
          });
          if (existing) {
            if (existing.id !== messageId || existing.conversationId !== conversationId ||
                existing.encryptionVersion !== PROTOCOL_VERSION || existing.text !== null || existing.kind !== kind ||
                (preparedMedia ? !existing.attachments.some((attachment) => attachment.storageKey === preparedMedia.storageKey) : existing.attachments.length > 0)) {
              throw new ApiError(409, "CONFLICT", "This message identifier is already used by another message.");
            }
            const stored = await tx.e2EEEnvelope.findMany({
              where: { messageId, senderDeviceId, conversationId, clientEnvelopeId,
                recipientDeviceId: { in: parsed.map((item) => item.recipientDeviceId) }, expiresAt: { gt: now } },
              select: { recipientDeviceId: true, ciphertext: true },
            });
            if (stored.length !== parsed.length || parsed.some((item) => {
              const prior = stored.find((candidate) => candidate.recipientDeviceId === item.recipientDeviceId);
              return !prior || encodeBase64(prior.ciphertext) !== encodeBase64(item.ciphertext);
            })) throw new ApiError(409, "CONFLICT", "This message identifier was already used with a different encrypted payload.");
            return { inserted: 0 };
          }

          await tx.message.create({
            data: {
              id: messageId, conversationId, senderId: userId, clientMessageId: clientEnvelopeId,
              kind: kind as "TEXT" | "IMAGE" | "VIDEO" | "AUDIO" | "VOICE" | "FILE", text: null, encryptionVersion: PROTOCOL_VERSION, isForwarded: value.isForwarded === true, createdAt: now,
              ...(first.disappear_after_seconds ? { expiresAt: new Date(now.getTime() + first.disappear_after_seconds * 1000) } : {}),
              receipts: {
                create: [...new Set(prepared.map((item) => item.recipientUserId).filter((id) => id !== userId))]
                  .map((recipientId) => ({ userId: recipientId, status: "SENT" as const })),
              },
            },
            select: { id: true },
          });
          if (preparedMedia) {
            await tx.attachment.create({
              data: {
                id: preparedMedia.uploadId,
                messageId,
                storageKey: preparedMedia.storageKey,
                fileName: preparedMedia.fileName,
                mimeType: preparedMedia.mimeType,
                sizeBytes: BigInt(preparedMedia.sizeBytes),
              },
            });
          }
          const inserted = await tx.e2EEEnvelope.createMany({
            data: prepared.map((item, index) => ({
              id: item.id, messageId, clientEnvelopeId, conversationId, senderUserId: userId, senderDeviceId,
              senderProtocolDeviceId: first.sender_protocol_device_id!, recipientUserId: item.recipientUserId,
              recipientDeviceId: item.recipientDeviceId, protocolVersion: PROTOCOL_VERSION,
              ciphertext: parsed[index]!.ciphertext, createdAt: now, expiresAt,
            })),
            skipDuplicates: true,
          });
          if (inserted.count !== prepared.length) throw new Error("Not every encrypted envelope was persisted.");
          return { inserted: inserted.count };
        });
        if (preparedMedia) await mediaService!.finalizeMessageAttachment(preparedMedia).catch((cleanupError) => {
          console.warn("[SALLAM_E2EE] encrypted media staging cleanup deferred", String(cleanupError));
        });
        return persisted;
      } catch (error) {
        if (preparedMedia) await mediaService!.rollbackMessageAttachment(preparedMedia).catch((cleanupError) => {
          console.error("[SALLAM_E2EE] encrypted media rollback failed after persistence error", String(cleanupError));
        });
        await hooks.retract(messageId, [...new Set([userId, ...prepared.map((item) => item.recipientUserId)])]).catch((retractError) => {
          console.error("[SALLAM_E2EE] failed to retract an envelope after persistence failure", String(retractError));
        });
        console.error("[SALLAM_E2EE] asynchronous envelope persistence failed", String(error));
        throw error;
      }
    };

    const task = persist();
    if (hooks.schedulePersistence) hooks.schedulePersistence(task, messageId);
    else await task;
    return {
      messageId, accepted: prepared.length, inserted: prepared.length, envelopes: prepared,
      accessSnapshot: {
        conversationId, senderUserId: userId, senderDeviceId,
        senderProtocolDeviceId: first.sender_protocol_device_id!,
        disappearAfterSeconds: first.disappear_after_seconds,
        activeDevices: activeDevices.map((device) => ({
          id: device.id, userId: device.userId, protocolDeviceId: device.protocolDeviceId!, hasBundle: true as const,
        })),
      } satisfies E2EECachedAccessSnapshot,
    };
  }

  async sendEnvelopes(userId: string, senderDeviceId: string, value: unknown, hooks?: E2EEEarlyDeliveryHooks, mediaService?: E2EEMediaService) {
    if (!isRecord(value) || Object.keys(value).some((key) => !["conversationId", "clientEnvelopeId", "protocolVersion", "envelopes", "isForwarded", "kind", "uploadId", "type", "requestId"].includes(key)) ||
        !UUID.test(String(value.conversationId ?? "")) ||
        !ID_PATTERN.test(String(value.clientEnvelopeId ?? "")) || value.protocolVersion !== PROTOCOL_VERSION ||
        !Array.isArray(value.envelopes) || value.envelopes.length < 1 || value.envelopes.length > 64) {
      throw new ApiError(422, "VALIDATION_FAILED", "Encrypted envelope request is invalid.");
    }
    const kind = value.kind ?? (value.uploadId !== undefined ? "FILE" : "TEXT");
    if (!["TEXT", "IMAGE", "VIDEO", "AUDIO", "VOICE", "FILE"].includes(String(kind))) {
      throw new ApiError(422, "VALIDATION_FAILED", "Encrypted message kind is invalid.");
    }
    if (value.uploadId !== undefined && (typeof value.uploadId !== "string" || !UUID.test(value.uploadId))) {
      throw new ApiError(422, "VALIDATION_FAILED", "Encrypted media upload reference is invalid.");
    }
    if ((kind === "TEXT") !== (value.uploadId === undefined)) {
      throw new ApiError(422, "VALIDATION_FAILED", "Encrypted media messages require exactly one staged upload.");
    }
    if (value.uploadId !== undefined && !mediaService) {
      throw new ApiError(503, "SERVICE_NOT_CONFIGURED", "Encrypted media storage is not configured.");
    }
    const conversationId = value.conversationId as string;
    const clientEnvelopeId = value.clientEnvelopeId as string;
    const clientMessageId = clientEnvelopeId;
    const parsed: EnvelopeInput[] = [];
    const seen = new Set<string>();
    for (const item of value.envelopes) {
      if (!isRecord(item) || Object.keys(item).some((key) => !["recipientDeviceId", "ciphertext"].includes(key)) ||
          typeof item.recipientDeviceId !== "string" || !UUID.test(item.recipientDeviceId) ||
          seen.has(item.recipientDeviceId)) {
        throw new ApiError(422, "VALIDATION_FAILED", "Recipient device list is invalid.");
      }
      seen.add(item.recipientDeviceId);
      parsed.push({
        recipientDeviceId: item.recipientDeviceId,
        ciphertext: decodeBase64(item.ciphertext, 16, 16_384, "Encrypted envelope"),
      });
    }

    const [senderDevice, conversation] = await Promise.all([
      this.db.device.findFirst({
        where: { id: senderDeviceId, userId, protocolDeviceId: { not: null } },
        select: { protocolDeviceId: true },
      }),
      this.db.conversation.findFirst({
        where: { id: conversationId, members: { some: { userId, leftAt: null } } },
        select: { type: true, encryptionMode: true, disappearAfterSeconds: true, members: { where: { leftAt: null }, select: { userId: true } } },
      }),
    ]);
    if (!senderDevice || senderDevice.protocolDeviceId === null) {
      throw new ApiError(409, "CONFLICT", "The sender device has no server-assigned protocol slot.");
    }
    const senderProtocolDeviceId = senderDevice.protocolDeviceId;
    if (!conversation) throw new ApiError(404, "NOT_FOUND", "Conversation not found.");
    if (conversation.encryptionMode !== "E2EE") throw new ApiError(409, "CONFLICT", "This conversation has not enabled end-to-end encryption.");
    if (conversation.type !== "DIRECT") throw new ApiError(409, "CONFLICT", "Encrypted group conversations are not enabled yet.");
    const memberIds = conversation.members.map((member) => member.userId);
    const peerIds = memberIds.filter((id) => id !== userId);
    const [recipients, activeDevices, blocked] = await Promise.all([
      this.db.device.findMany({
        where: {
          id: { in: parsed.map((item) => item.recipientDeviceId) },
          userId: { in: memberIds },
          sessions: { some: { revokedAt: null, expiresAt: { gt: this.now() } } },
        },
        select: { id: true, userId: true },
      }),
      this.db.device.findMany({
        where: {
          userId: { in: memberIds },
          sessions: { some: { revokedAt: null, expiresAt: { gt: this.now() } } },
        },
        select: { id: true, userId: true, e2eeKeyBundle: { select: { id: true } } },
      }),
      conversation.type === "DIRECT" && peerIds.length
        ? this.db.userBlock.findFirst({
            where: {
              OR: [
                { actorId: userId, targetUserId: { in: peerIds } },
                { actorId: { in: peerIds }, targetUserId: userId },
              ],
            },
            select: { id: true },
          })
        : Promise.resolve(null),
    ]);
    if (recipients.length !== parsed.length) {
      throw new ApiError(403, "FORBIDDEN", "One or more recipient devices are not active members of this conversation.");
    }
    if (blocked) throw new ApiError(403, "FORBIDDEN", "Encrypted delivery is unavailable for this conversation.");
    if (activeDevices.some((device) => !device.e2eeKeyBundle)) {
      throw new ApiError(409, "E2EE_DEVICE_NOT_READY", "Every active device in this conversation must register its encryption keys first.");
    }
    const expectedRecipientIds = activeDevices.filter((device) => device.id !== senderDeviceId).map((device) => device.id).sort();
    const suppliedRecipientIds = parsed.map((item) => item.recipientDeviceId).sort();
    if (expectedRecipientIds.length !== suppliedRecipientIds.length ||
        expectedRecipientIds.some((id, index) => id !== suppliedRecipientIds[index])) {
      throw new ApiError(409, "E2EE_DEVICE_SET_CHANGED", "The active device list changed. Refresh device keys and retry.");
    }

    const now = this.now();
    const expiresAt = new Date(now.getTime() + ENVELOPE_TTL_MS);
    const messageId = await stableUuid("sallam:e2ee:message:" + userId + ":" + clientMessageId);
    const prepared: E2EEPreparedEnvelope[] = await Promise.all(parsed.map(async (item) => {
      const recipient = recipients.find((device) => device.id === item.recipientDeviceId)!;
      return {
        id: await stableUuid("sallam:e2ee:envelope:" + messageId + ":" + recipient.id),
        messageId, conversationId, senderUserId: userId, senderDeviceId,
        senderProtocolDeviceId, recipientUserId: recipient.userId, recipientDeviceId: recipient.id,
        protocolVersion: PROTOCOL_VERSION, ciphertext: encodeBase64(item.ciphertext), createdAt: now,
      };
    }));
    let earlyDeliveryStarted = false;
    const earlyDeliveryFailure: { kind: "gateway" | "persistence" } = { kind: "persistence" };
    const preparedMedia = value.uploadId !== undefined
      ? await mediaService!.prepareMessageAttachment(value.uploadId)
      : undefined;

    try {
      const result = await this.db.$transaction(async (tx) => {
        await tx.$queryRawUnsafe(
          "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
          userId + ":" + clientMessageId,
        );
        const existing = await tx.message.findUnique({
          where: { senderId_clientMessageId: { senderId: userId, clientMessageId } },
          select: { id: true, conversationId: true, encryptionVersion: true, text: true, kind: true, attachments: { select: { storageKey: true } } },
        });
        if (existing) {
          if (existing.conversationId !== conversationId || existing.encryptionVersion !== PROTOCOL_VERSION || existing.text !== null || existing.kind !== kind || (preparedMedia ? !existing.attachments.some((attachment) => attachment.storageKey === preparedMedia.storageKey) : existing.attachments.length > 0)) {
            throw new ApiError(409, "CONFLICT", "This message identifier is already used by another message.");
          }
          const stored = await tx.e2EEEnvelope.findMany({
            where: {
              messageId: existing.id, senderDeviceId, conversationId, clientEnvelopeId,
              recipientDeviceId: { in: parsed.map((item) => item.recipientDeviceId) },
              expiresAt: { gt: now },
            },
            orderBy: { createdAt: "asc" },
            select: {
              id: true, messageId: true, conversationId: true, senderUserId: true, senderDeviceId: true,
              senderProtocolDeviceId: true, recipientUserId: true, recipientDeviceId: true, protocolVersion: true,
              ciphertext: true, createdAt: true,
            },
          });
          const byDevice = new Map(stored.map((item) => [item.recipientDeviceId, item]));
          if (stored.length !== parsed.length || parsed.some((item) => {
            const prior = byDevice.get(item.recipientDeviceId);
            return !prior || encodeBase64(prior.ciphertext) !== encodeBase64(item.ciphertext);
          })) {
            throw new ApiError(409, "CONFLICT", "This message identifier was already used with a different encrypted payload.");
          }
          return { id: existing.id, inserted: 0, envelopes: stored.map((item) => ({ ...item, messageId: existing.id, ciphertext: encodeBase64(item.ciphertext) })) };
        }

        await tx.message.create({
          data: {
            id: messageId, conversationId, senderId: userId, clientMessageId, kind: kind as "TEXT" | "IMAGE" | "VIDEO" | "AUDIO" | "VOICE" | "FILE", text: null,
            encryptionVersion: PROTOCOL_VERSION, isForwarded: value.isForwarded === true, createdAt: now,
            ...(conversation.disappearAfterSeconds ? { expiresAt: new Date(now.getTime() + conversation.disappearAfterSeconds * 1000) } : {}),
            receipts: {
              create: [...new Set(recipients.map((device) => device.userId).filter((recipientId) => recipientId !== userId))]
                .map((recipientId) => ({ userId: recipientId, status: "SENT" as const })),
            },
          },
          select: { id: true },
        });

        if (preparedMedia) {
          await tx.attachment.create({
            data: {
              id: preparedMedia.uploadId,
              messageId,
              storageKey: preparedMedia.storageKey,
              fileName: preparedMedia.fileName,
              mimeType: preparedMedia.mimeType,
              sizeBytes: BigInt(preparedMedia.sizeBytes),
            },
          });
        }

        let inserted: { count: number };
        if (hooks) {
          earlyDeliveryStarted = true;
          // Start the network fan-out and Postgres insert together. The transaction
          // commits only after both complete, so a failed write can still retract
          // the already-started realtime delivery before the HTTP request returns.
          const [deliveryResult, insertResult] = await Promise.allSettled([
            hooks.deliver(prepared),
            tx.e2EEEnvelope.createMany({
              data: prepared.map((item, index) => ({
                id: item.id, messageId, clientEnvelopeId, conversationId, senderUserId: userId, senderDeviceId,
                senderProtocolDeviceId, recipientUserId: item.recipientUserId, recipientDeviceId: item.recipientDeviceId,
                protocolVersion: PROTOCOL_VERSION, ciphertext: parsed[index]!.ciphertext, createdAt: now, expiresAt,
              })),
            }),
          ]);
          // Wait for both sides to settle before retracting; otherwise a late
          // gateway completion could arrive after the compensating failure event.
          if (deliveryResult.status === "rejected") {
            earlyDeliveryFailure.kind = "gateway";
            throw deliveryResult.reason;
          }
          if (insertResult.status === "rejected") throw insertResult.reason;
          inserted = insertResult.value;
        } else {
          inserted = await tx.e2EEEnvelope.createMany({
            data: prepared.map((item, index) => ({
              id: item.id, messageId, clientEnvelopeId, conversationId, senderUserId: userId, senderDeviceId,
              senderProtocolDeviceId, recipientUserId: item.recipientUserId, recipientDeviceId: item.recipientDeviceId,
              protocolVersion: PROTOCOL_VERSION, ciphertext: parsed[index]!.ciphertext, createdAt: now, expiresAt,
            })),
          });
        }
        if (inserted.count !== prepared.length) throw new Error("Not every encrypted envelope was persisted.");
        return { id: messageId, inserted: inserted.count, envelopes: prepared };
      });
      if (preparedMedia) await mediaService!.finalizeMessageAttachment(preparedMedia).catch((cleanupError) => {
        console.warn("[SALLAM_E2EE] encrypted media staging cleanup deferred", String(cleanupError));
      });
      return { messageId: result.id, accepted: result.envelopes.length, inserted: result.inserted, envelopes: result.envelopes };
    } catch (error) {
      if (preparedMedia) await mediaService!.rollbackMessageAttachment(preparedMedia).catch((cleanupError) => {
        console.error("[SALLAM_E2EE] encrypted media rollback failed", String(cleanupError));
      });
      if (earlyDeliveryStarted) {
        try {
          await hooks?.retract(messageId, [...new Set([userId, ...prepared.map((item) => item.recipientUserId)])]);
        } catch (retractError) {
          console.error("[SALLAM_E2EE] failed to retract an envelope after persistence failure", String(retractError));
        }
        if (earlyDeliveryFailure.kind === "gateway") {
          throw new ApiError(502, "REALTIME_DELIVERY_FAILED", "Encrypted message delivery could not be confirmed by the realtime gateway. Retry with the same client message identifier.");
        }
        throw new ApiError(504, "PERSISTENCE_FAILED", "Encrypted message delivery was rolled back because persistence failed. Retry with the same client message identifier.");
      }
      throw error;
    }
  }

  async listConversationEnvelopes(userId: string, deviceId: string, conversationId: string) {
    if (!UUID.test(conversationId)) throw new ApiError(422, "VALIDATION_FAILED", "Conversation identifier is invalid.");
    const conversation = await this.db.conversation.findFirst({
      where: { id: conversationId, encryptionMode: "E2EE", members: { some: { userId, leftAt: null } } },
      select: { id: true },
    });
    if (!conversation) throw new ApiError(404, "NOT_FOUND", "Encrypted conversation not found.");
    const now = this.now();
    const envelopes = await this.db.e2EEEnvelope.findMany({
      where: { conversationId, recipientDeviceId: deviceId, expiresAt: { gt: now }, messageId: { not: null } },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: 500,
      select: {
        id: true, messageId: true, conversationId: true, senderUserId: true, senderDeviceId: true,
        senderProtocolDeviceId: true, protocolVersion: true, ciphertext: true, createdAt: true,
      },
    });
    return envelopes
      .filter((envelope): envelope is typeof envelope & { messageId: string } => envelope.messageId !== null)
      .map((envelope) => ({ ...envelope, ciphertext: encodeBase64(envelope.ciphertext) }));
  }

  async listPendingEnvelopes(deviceId: string) {
    const now = this.now();
    const pending = await this.db.e2EEEnvelope.findMany({
      where: { recipientDeviceId: deviceId, acknowledgedAt: null, expiresAt: { gt: now }, messageId: { not: null } },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: 100,
      select: {
        id: true, messageId: true, conversationId: true, senderUserId: true, senderDeviceId: true, senderProtocolDeviceId: true,
        protocolVersion: true, ciphertext: true, createdAt: true,
      },
    });
    if (pending.length) {
      await this.db.e2EEEnvelope.updateMany({
        where: { id: { in: pending.map((item) => item.id) }, recipientDeviceId: deviceId, acknowledgedAt: null },
        data: { deliveredAt: now },
      });
    }
    return pending
      .filter((envelope): envelope is typeof envelope & { messageId: string } => envelope.messageId !== null)
      .map((envelope) => ({ ...envelope, ciphertext: encodeBase64(envelope.ciphertext) }));
  }

  async acknowledgeEnvelopes(deviceId: string, value: unknown) {
    if (!isRecord(value) || Object.keys(value).some((key) => key !== "envelopeIds") || !Array.isArray(value.envelopeIds) || value.envelopeIds.length < 1 || value.envelopeIds.length > 100 ||
        value.envelopeIds.some((id) => typeof id !== "string" || !UUID.test(id))) {
      throw new ApiError(422, "VALIDATION_FAILED", "Envelope acknowledgement is invalid.");
    }
    const envelopeIds = [...new Set(value.envelopeIds as string[])];
    const result = await this.db.e2EEEnvelope.updateMany({
      where: { id: { in: envelopeIds }, recipientDeviceId: deviceId, acknowledgedAt: null },
      data: { acknowledgedAt: this.now() },
    });
    return { acknowledged: result.count };
  }

  async purgeExpiredEnvelopes() {
    const result = await this.db.e2EEEnvelope.deleteMany({ where: { expiresAt: { lte: this.now() } } });
    return { deleted: result.count };
  }
}
