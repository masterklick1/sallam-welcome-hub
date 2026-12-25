import type { PrismaClient } from "../generated/prisma/client";
import { ApiError } from "./api-error";
import { hashOpaqueToken } from "./auth-crypto";

type Db = PrismaClient;
type RuntimeBot = {
  id: string;
  username: string;
  displayName: string;
  about: string;
  isActive: boolean;
  apiTokenHash: string | null;
  apiTokenPrefix: string | null;
  apiTokenRevokedAt: Date | null;
  webhookUrl: string | null;
};

function safeEqual(left: string, right: string): boolean {
  let difference = left.length ^ right.length;
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    difference |= (left.charCodeAt(index) || 0) ^ (right.charCodeAt(index) || 0);
  }
  return difference === 0;
}

export class BotRuntimeService {
  constructor(private readonly db: Db, private readonly bot: RuntimeBot) {}

  static async authenticate(db: Db, authorization: string | null): Promise<BotRuntimeService> {
    const match = authorization?.match(/^Bearer (sgo_bot_[A-Za-z0-9_-]{32,80})$/);
    if (!match) throw new ApiError(401, "BOT_UNAUTHORIZED", "A valid bot API token is required.");
    const token = match[1]!;
    const prefix = token.slice(0, 16);
    const bot = await db.bot.findFirst({
      where: { apiTokenPrefix: prefix, isActive: true, apiTokenRevokedAt: null },
      select: {
        id: true, username: true, displayName: true, about: true, isActive: true,
        apiTokenHash: true, apiTokenPrefix: true, apiTokenRevokedAt: true, webhookUrl: true,
      },
    }) as RuntimeBot | null;
    if (!bot?.apiTokenHash || !safeEqual(await hashOpaqueToken(token), bot.apiTokenHash)) {
      throw new ApiError(401, "BOT_UNAUTHORIZED", "Bot API token is invalid or revoked.");
    }
    return new BotRuntimeService(db, bot);
  }

  getMe() {
    return {
      id: this.bot.id,
      is_bot: true,
      username: this.bot.username,
      first_name: this.bot.displayName,
      about: this.bot.about,
      can_join_groups: true,
      can_read_all_group_messages: false,
      supports_inline_queries: false,
    };
  }

  async getUpdates(offsetValue: string | null, limitValue: string | null) {
    if (this.bot.webhookUrl) {
      throw new ApiError(409, "WEBHOOK_ACTIVE", "Disable the webhook before using long polling.");
    }
    const offset = offsetValue === null || offsetValue === "" ? null : Number(offsetValue);
    const limit = limitValue === null || limitValue === "" ? 100 : Number(limitValue);
    if ((offset !== null && (!Number.isSafeInteger(offset) || offset < 0)) ||
        !Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw new ApiError(422, "VALIDATION_FAILED", "Update offset or limit is invalid.");
    }
    if (offset !== null && offset > 0) {
      await this.db.botUpdate.deleteMany({ where: { botId: this.bot.id, updateId: { lt: offset } } });
    }
    const updates = await this.db.botUpdate.findMany({
      where: { botId: this.bot.id, ...(offset === null ? {} : { updateId: { gte: offset } }) },
      orderBy: { updateId: "asc" },
      take: limit,
      select: { updateId: true, type: true, payload: true, createdAt: true },
    });
    return updates.map((update) => ({
      update_id: update.updateId,
      type: update.type,
      ...(typeof update.payload === "object" && update.payload !== null ? update.payload as Record<string, unknown> : {}),
      created_at: update.createdAt.toISOString(),
    }));
  }
}
