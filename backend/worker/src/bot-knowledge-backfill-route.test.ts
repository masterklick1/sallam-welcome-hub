import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  createDatabase: vi.fn(),
  authenticate: vi.fn(),
  backfill: vi.fn(),
}));

vi.mock("./lib/database", () => ({
  classifyDatabaseEndpoint: vi.fn(),
  createDatabase: mocks.createDatabase,
  createReusableDatabase: mocks.createDatabase,
}));

vi.mock("./lib/auth-service", () => ({
  AuthService: class {
    authenticate(...args: unknown[]) {
      return mocks.authenticate(...args);
    }
  },
}));

vi.mock("./lib/bot-knowledge-service", () => ({
  BotKnowledgeService: class {
    constructor(
      readonly db: unknown,
      readonly bucket: unknown,
      readonly ownerUserId: string,
      readonly ai?: unknown,
    ) {}
    backfill(...args: unknown[]) {
      return mocks.backfill(this.ownerUserId, ...args);
    }
  },
  searchBotKnowledge: vi.fn(),
}));

import worker, { type Env } from "./index";
import { ApiError } from "./lib/api-error";

const botId = "7e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f4";
const ownerId = "7e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f6";

function makeEnv(): Env {
  const db = { $disconnect: vi.fn().mockResolvedValue(undefined) };
  mocks.createDatabase.mockReturnValue(db);
  mocks.authenticate.mockResolvedValue({ userId: ownerId, sessionId: "session-1" });
  const limiter = { limit: vi.fn().mockResolvedValue({ success: true }) };
  return {
    APP_ENV: "test",
    ALLOWED_ORIGINS: "http://localhost:5173",
    DATABASE_URL: "postgresql://test.invalid/sallam",
    BOT_RUNTIME_ENABLED: "true",
    SALLAM_ACCESS_TOKEN_SECRET: "test-access-token-secret-at-least-32-characters",
    BOT_API_RATE_LIMITER: limiter,
    SALLAM_MEDIA: {} as R2Bucket,
    AI: { run: vi.fn() } as never,
  };
}

function request(limit?: unknown, includeLimit = true) {
  return new Request(`https://api.example.test/api/v1/bots/${botId}/knowledge/backfill`, {
    method: "POST",
    headers: { authorization: "Bearer test-access-token", "content-type": "application/json" },
    body: JSON.stringify(includeLimit ? { limit } : {}),
  });
}

describe("Bot knowledge backfill HTTP route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.backfill.mockResolvedValue({
      bot_id: botId,
      scanned: 3,
      indexed: 3,
      remainingUnknown: false,
    });
  });

  it("returns 503 when the AI binding is missing", async () => {
    const env = makeEnv();
    Reflect.deleteProperty(env, "AI");
    const response = await worker.fetch(request(10), env);
    const body = await response.json() as { success: boolean; error: { code: string } };

    expect(response.status).toBe(503);
    expect(body.success).toBe(false);
    expect(body.error.code).toBe("SERVICE_NOT_CONFIGURED");
    expect(mocks.backfill).not.toHaveBeenCalled();
  });

  it.each([0, 201, 1.5, "10", null])("rejects invalid HTTP limit %s with 422", async (limit) => {
    const response = await worker.fetch(request(limit), makeEnv());
    const body = await response.json() as { success: boolean; error: { code: string } };

    expect(response.status).toBe(422);
    expect(body.success).toBe(false);
    expect(body.error.code).toBe("VALIDATION_FAILED");
    expect(mocks.backfill).not.toHaveBeenCalled();
  });

  it("uses the default limit of 50 and returns the documented result shape", async () => {
    const env = makeEnv();
    const response = await worker.fetch(request(undefined, false), env);
    const body = await response.json() as {
      success: boolean;
      data: { bot_id: string; scanned: number; indexed: number; remainingUnknown: boolean };
      error: unknown;
    };

    expect(response.status).toBe(200);
    expect(body).toEqual({
      success: true,
      data: { bot_id: botId, scanned: 3, indexed: 3, remainingUnknown: false },
      error: null,
    });
    expect(mocks.backfill).toHaveBeenCalledWith(ownerId, botId, 50);
    expect(env.BOT_API_RATE_LIMITER?.limit).toHaveBeenCalledWith({
      key: `bot-knowledge:${ownerId}`,
    });
  });

  it("passes an explicit valid limit and authenticated owner to the service", async () => {
    const response = await worker.fetch(request(17), makeEnv());
    expect(response.status).toBe(200);
    expect(mocks.backfill).toHaveBeenCalledWith(ownerId, botId, 17);
  });

  it("does not leak another owner's bot when the service rejects ownership", async () => {
    mocks.backfill.mockRejectedValueOnce(new ApiError(404, "NOT_FOUND", "Bot not found."));
    const response = await worker.fetch(request(10), makeEnv());
    expect(response.status).toBe(404);
    expect(mocks.backfill).toHaveBeenCalledWith(ownerId, botId, 10);
  });
});
