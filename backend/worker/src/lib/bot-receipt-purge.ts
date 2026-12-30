type ReceiptDeleteResult = { count: number };
type ReceiptPurgeDb = {
  botCallbackQuery: { deleteMany(args: { where: { expiresAt: { lt: Date } } }): Promise<ReceiptDeleteResult> };
  botInlineQuery: { deleteMany(args: { where: { expiresAt: { lt: Date } } }): Promise<ReceiptDeleteResult> };
};

/** Best-effort retention cleanup: one broken table must not block the other purge jobs. */
export async function purgeExpiredBotReceipts(db: ReceiptPurgeDb, now = new Date()) {
  let callbackQueries = 0;
  let inlineQueries = 0;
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
  return { callbackQueries, inlineQueries };
}
