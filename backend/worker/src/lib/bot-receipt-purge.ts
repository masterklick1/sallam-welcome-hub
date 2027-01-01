type ReceiptDeleteResult = { count: number };
type ReceiptPurgeDb = {
  botUpdate: { deleteMany(args: { where: { createdAt: { lt: Date }; OR: Array<{ deliveryLeaseExpiresAt: null } | { deliveryLeaseExpiresAt: { lte: Date } }> } }): Promise<ReceiptDeleteResult> };
  botCallbackQuery: { deleteMany(args: { where: { expiresAt: { lt: Date } } }): Promise<ReceiptDeleteResult> };
  botInlineQuery: { deleteMany(args: { where: { expiresAt: { lt: Date } } }): Promise<ReceiptDeleteResult> };
};

/** Best-effort retention cleanup: one broken table must not block the other purge jobs. */
export const BOT_UPDATE_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

export async function purgeExpiredBotReceipts(db: ReceiptPurgeDb, now = new Date()) {
  let botUpdates = 0;
  let callbackQueries = 0;
  let inlineQueries = 0;
  try {
    const cutoff = new Date(now.getTime() - BOT_UPDATE_RETENTION_MS);
    botUpdates = (await db.botUpdate.deleteMany({ where: { createdAt: { lt: cutoff }, OR: [{ deliveryLeaseExpiresAt: null }, { deliveryLeaseExpiresAt: { lte: now } }] } })).count;
    if (botUpdates > 0) console.log("[SALLAM_PURGE]", JSON.stringify({ botUpdates }));
  } catch (error) {
    console.error("[SALLAM_PURGE] bot update cleanup failed", error instanceof Error ? error.message : String(error));
  }
  try {
    callbackQueries = (await db.botCallbackQuery.deleteMany({ where: { expiresAt: { lt: now } } })).count;
    if (callbackQueries > 0) console.log("[SALLAM_PURGE]", JSON.stringify({ callbackQueries }));
  } catch (error) {
    console.error("[SALLAM_PURGE] callback query cleanup failed", error instanceof Error ? error.message : String(error));
  }
  try {
    inlineQueries = (await db.botInlineQuery.deleteMany({ where: { expiresAt: { lt: now } } })).count;
    if (inlineQueries > 0) console.log("[SALLAM_PURGE]", JSON.stringify({ inlineQueries }));
  } catch (error) {
    console.error("[SALLAM_PURGE] inline query cleanup failed", error instanceof Error ? error.message : String(error));
  }
  return { botUpdates, callbackQueries, inlineQueries };
}
