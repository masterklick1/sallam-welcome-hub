// Single-statement persistence for the realtime gateway.
//
// Each realtime command costs exactly one database round trip: the statement
// validates the session, membership, block state and idempotency key, and
// writes the message, its receipts and the conversation timestamp atomically.

export type RawQuery = (sql: string, params: unknown[]) => Promise<Array<Record<string, unknown>>>;

export type RealtimeSender = {
  id: string; username: string; displayName: string; sallamGoNumber: string | null; avatarKey: string | null;
};

export type PersistMessageInput = {
  sessionId: string; userId: string; conversationId: string; messageId: string;
  clientMessageId: string; text: string | null; ciphertext: Uint8Array | null; encryptionVersion: number | null; originalText: string | null; translatedFrom: string | null; translatedTo: string | null; replyToId: string | null; createdAt: string;
  deliveredUserIds: string[];
};

export type PersistMessageResult = {
  sender: RealtimeSender | null;
  member: boolean;
  blocked: boolean;
  replyOk: boolean;
  reply: Record<string, unknown> | null;
  existingId: string | null;
  existingConversationId: string | null;
  inserted: boolean;
  recipientIds: string[];
  /** Lifetime of new messages in this chat, in seconds; null keeps them forever. */
  disappearAfterSeconds: number | null;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (value: unknown): value is string => typeof value === "string" && UUID.test(value);

const UTC_NOW = `timezone('UTC', now())`;
const ISO = (column: string) => `to_char(${column}, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

// $1 session, $2 user, $3 conversation — shared by both statements.
const ACCESS_CTES = `
  sess AS (
    SELECT u.id::text AS id, u.username, u."displayName", u."sallamGoNumber", u."avatarKey"
    FROM "Session" s JOIN "User" u ON u.id = s."userId"
    WHERE s.id = $1::uuid AND s."userId" = $2::uuid AND s."revokedAt" IS NULL
      AND s."expiresAt" > ${UTC_NOW} AND u."isActive"
  ),
  conv AS (
    SELECT c.id, c.type, c."disappearAfterSeconds" FROM "Conversation" c
    WHERE c.id = $3::uuid AND EXISTS (SELECT 1 FROM sess)
      AND EXISTS (SELECT 1 FROM "ConversationMember" m
        WHERE m."conversationId" = c.id AND m."userId" = $2::uuid AND m."leftAt" IS NULL)
  ),
  recipients AS (
    SELECT m."userId" FROM "ConversationMember" m JOIN conv ON conv.id = m."conversationId"
    WHERE m."leftAt" IS NULL AND m."userId" <> $2::uuid
  )`;

const PERSIST_MESSAGE_SQL = `
WITH ${ACCESS_CTES},
  blocked AS (
    SELECT 1 FROM conv WHERE conv.type = 'DIRECT' AND EXISTS (
      SELECT 1 FROM "UserBlock" b JOIN recipients r
        ON (b."actorId" = $2::uuid AND b."targetUserId" = r."userId")
        OR (b."actorId" = r."userId" AND b."targetUserId" = $2::uuid))
  ),
  reply AS (
    SELECT m.id::text AS id, m."conversationId"::text AS "conversationId", m."senderId"::text AS "senderId",
      m.kind::text AS kind, m.text, ${ISO('m."deletedAt"')} AS "deletedAt",
      json_build_object('id', u.id::text, 'username', u.username, 'displayName', u."displayName") AS sender
    FROM "Message" m JOIN "User" u ON u.id = m."senderId"
    WHERE $7::text IS NOT NULL AND m.id = $7::uuid AND m."conversationId" = $3::uuid
  ),
  existing AS (
    SELECT id::text AS id, "conversationId"::text AS "conversationId" FROM "Message"
    WHERE "senderId" = $2::uuid AND "clientMessageId" = $5::text
  ),
  ins AS (
    INSERT INTO "Message" (id, "conversationId", "senderId", "clientMessageId", "replyToId", kind, text, ciphertext, "encryptionVersion", "originalText", "translatedFrom", "translatedTo", "createdAt", "updatedAt", "expiresAt")
    SELECT $4::uuid, conv.id, $2::uuid, $5::text, $7::uuid, 'TEXT', $6::text, $13::bytea, $14::integer, $10::text, $11::text, $12::text, $8::timestamp, $8::timestamp,
      $8::timestamp + (conv."disappearAfterSeconds" * interval '1 second')
    FROM conv
    WHERE NOT EXISTS (SELECT 1 FROM blocked) AND NOT EXISTS (SELECT 1 FROM existing)
      AND ($7::text IS NULL OR EXISTS (SELECT 1 FROM reply))
      AND ($14::integer IS NULL OR (conv.type = 'DIRECT' AND (SELECT count(*) FROM recipients) = 1))
      AND ($14::integer IS NULL OR ($6::text IS NULL AND $10::text IS NULL AND $11::text IS NULL AND $12::text IS NULL))
    ON CONFLICT DO NOTHING
    RETURNING id
  ),
  receipts AS (
    INSERT INTO "MessageReceipt" (id, "messageId", "userId", status, "deliveredAt", "updatedAt")
    SELECT gen_random_uuid(), ins.id, r."userId",
      (CASE WHEN d.id IS NULL THEN 'SENT' ELSE 'DELIVERED' END)::"ReceiptStatus",
      CASE WHEN d.id IS NULL THEN NULL ELSE $8::timestamp END, $8::timestamp
    FROM ins CROSS JOIN recipients r
    LEFT JOIN (SELECT jsonb_array_elements_text($9::jsonb) AS id) d ON d.id = r."userId"::text
    RETURNING 1
  ),
  touched AS (
    UPDATE "Conversation" c SET "lastMessageAt" = $8::timestamp, "updatedAt" = $8::timestamp
    FROM ins WHERE c.id = $3::uuid RETURNING 1
  )
SELECT
  (SELECT row_to_json(sess) FROM sess) AS sender,
  EXISTS (SELECT 1 FROM conv) AS member,
  EXISTS (SELECT 1 FROM blocked) AS blocked,
  ($7::text IS NULL OR EXISTS (SELECT 1 FROM reply)) AS "replyOk",
  (SELECT row_to_json(reply) FROM reply) AS reply,
  (SELECT id FROM existing) AS "existingId",
  (SELECT "conversationId" FROM existing) AS "existingConversationId",
  EXISTS (SELECT 1 FROM ins) AS inserted,
  (SELECT "disappearAfterSeconds" FROM conv) AS "disappearAfterSeconds",
  COALESCE((SELECT json_agg("userId"::text) FROM recipients), '[]'::json) AS recipients`;

const parseJson = <T>(value: unknown, fallback: T): T => {
  if (value === null || value === undefined) return fallback;
  if (typeof value === "string") { try { return JSON.parse(value) as T; } catch { return fallback; } }
  return value as T;
};

const lifetimeOf = (value: unknown): number | null => {
  const seconds = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  return Number.isFinite(seconds) && seconds > 0 ? seconds : null;
};

export async function persistRealtimeMessage(query: RawQuery, input: PersistMessageInput): Promise<PersistMessageResult> {
  const rows = await query(PERSIST_MESSAGE_SQL, [
    input.sessionId, input.userId, input.conversationId, input.messageId, input.clientMessageId,
    input.text, input.replyToId, input.createdAt, JSON.stringify(input.deliveredUserIds),
    input.originalText, input.translatedFrom, input.translatedTo, input.ciphertext, input.encryptionVersion,
  ]);
  const row = rows[0] ?? {};
  return {
    sender: parseJson<RealtimeSender | null>(row.sender, null),
    member: row.member === true,
    blocked: row.blocked === true,
    replyOk: row.replyOk === true,
    reply: parseJson<Record<string, unknown> | null>(row.reply, null),
    existingId: typeof row.existingId === "string" ? row.existingId : null,
    existingConversationId: typeof row.existingConversationId === "string" ? row.existingConversationId : null,
    inserted: row.inserted === true,
    recipientIds: parseJson<string[]>(row.recipients, []),
    disappearAfterSeconds: lifetimeOf(row.disappearAfterSeconds),
  };
}

const MARK_DELIVERED_SQL = `
UPDATE "MessageReceipt" SET status = 'DELIVERED', "deliveredAt" = $3::timestamp, "updatedAt" = $3::timestamp
WHERE "messageId" = $1::uuid AND status = 'SENT'
  AND "userId"::text IN (SELECT jsonb_array_elements_text($2::jsonb))
RETURNING 1 AS ok`;

export async function markRealtimeDelivered(query: RawQuery, messageId: string, userIds: string[], at: string): Promise<void> {
  if (!userIds.length) return;
  await query(MARK_DELIVERED_SQL, [messageId, JSON.stringify(userIds), at]);
}

export type ReceiptSnapshot = { userId: string; status: "SENT" | "DELIVERED" | "READ"; deliveredAt: string | null; readAt: string | null };
export type PersistReadResult = {
  sender: RealtimeSender | null;
  member: boolean;
  recipientIds: string[];
  disappearAfterSeconds: number | null;
  receiptUpdates: Array<{ messageId: string; senderId: string; receipts: ReceiptSnapshot[] }>;
};

// $4 is the read timestamp. Only receipts that actually changed are returned.
const PERSIST_READ_SQL = `
WITH ${ACCESS_CTES},
  mem AS (
    UPDATE "ConversationMember" m SET "lastReadAt" = $4::timestamp
    FROM conv WHERE m."conversationId" = conv.id AND m."userId" = $2::uuid AND m."leftAt" IS NULL
    RETURNING 1
  ),
  upd AS (
    UPDATE "MessageReceipt" r
    SET status = 'READ', "readAt" = $4::timestamp,
      "deliveredAt" = COALESCE(r."deliveredAt", $4::timestamp), "updatedAt" = $4::timestamp
    FROM "Message" m JOIN conv ON conv.id = m."conversationId"
    WHERE r."messageId" = m.id AND r."userId" = $2::uuid AND r.status <> 'READ' AND m."senderId" <> $2::uuid
    RETURNING r."messageId", m."senderId", m."createdAt", ${ISO('r."deliveredAt"')} AS "deliveredAt"
  )
SELECT
  (SELECT row_to_json(sess) FROM sess) AS sender,
  EXISTS (SELECT 1 FROM conv) AS member,
  (SELECT "disappearAfterSeconds" FROM conv) AS "disappearAfterSeconds",
  COALESCE((SELECT json_agg("userId"::text) FROM recipients), '[]'::json) AS recipients,
  COALESCE((SELECT json_agg(json_build_object(
    'messageId', u."messageId"::text, 'senderId', u."senderId"::text, 'deliveredAt', u."deliveredAt",
    'others', COALESCE((SELECT json_agg(json_build_object(
        'userId', o."userId"::text, 'status', o.status::text,
        'deliveredAt', ${ISO('o."deliveredAt"')}, 'readAt', ${ISO('o."readAt"')}))
      FROM "MessageReceipt" o WHERE o."messageId" = u."messageId" AND o."userId" <> $2::uuid), '[]'::json)))
    FROM (SELECT * FROM upd ORDER BY "createdAt" DESC LIMIT 500) u), '[]'::json) AS updated`;

export async function persistRealtimeRead(query: RawQuery, input: {
  sessionId: string; userId: string; conversationId: string; readAt: string;
}): Promise<PersistReadResult> {
  const rows = await query(PERSIST_READ_SQL, [input.sessionId, input.userId, input.conversationId, input.readAt]);
  const row = rows[0] ?? {};
  const updated = parseJson<Array<{ messageId: string; senderId: string; deliveredAt: string | null; others: ReceiptSnapshot[] }>>(row.updated, []);
  return {
    sender: parseJson<RealtimeSender | null>(row.sender, null),
    member: row.member === true,
    recipientIds: parseJson<string[]>(row.recipients, []),
    disappearAfterSeconds: lifetimeOf(row.disappearAfterSeconds),
    receiptUpdates: updated.map((item) => ({
      messageId: item.messageId,
      senderId: item.senderId,
      receipts: [
        { userId: input.userId, status: "READ" as const, deliveredAt: item.deliveredAt ?? input.readAt, readAt: input.readAt },
        ...item.others,
      ],
    })),
  };
}

/** Stable message ID for one sender/clientMessageId pair, so socket retries are idempotent. */
export async function deterministicMessageId(userId: string, clientMessageId: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${userId}:${clientMessageId}`)));
  const bytes = digest.slice(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
