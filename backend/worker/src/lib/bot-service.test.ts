import { describe, expect, it, vi } from "vitest";
import { BotService } from "./bot-service";

describe("BotService runtime identity provisioning", () => {
  it("creates a non-login bot principal and Bot record atomically", async () => {
    const runtimeUserId = "7e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f4";
    const now = new Date("2026-12-26T00:00:00.000Z");
    const userCreate = vi.fn().mockResolvedValue({ id: runtimeUserId });
    const botCreate = vi.fn().mockImplementation(async ({ data }) => ({
      id: "9e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f4",
      ...data,
      isActive: true,
      webhookUrl: null,
      webhookLastStatus: null,
      webhookLastError: null,
      webhookLastDeliveryAt: null,
      createdAt: now,
      updatedAt: now,
    }));
    const transaction = vi.fn(async (callback: (tx: unknown) => Promise<unknown>) => callback({
      $queryRaw: vi.fn().mockResolvedValue([{ value: "123456789" }]),
      user: { create: userCreate },
      bot: { create: botCreate },
    }));
    const db = {
      bot: { findUnique: vi.fn().mockResolvedValue(null) },
      $transaction: transaction,
    } as never;
    const service = new BotService(db, "human-owner-id");

    const result = await service.create({
      username: "helper_bot",
      display_name: "Helper",
      about: "SALLAM helper",
    });

    expect(transaction).toHaveBeenCalledOnce();
    expect(userCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        username: expect.stringMatching(/^bot_[a-f0-9]{27}$/),
        displayName: "Helper",
        sallamGoNumber: "+999123456789",
        isBot: true,
        isActive: true,
        passwordHash: expect.stringMatching(/^bot-principal\$/),
      }),
      select: { id: true },
    });
    expect(botCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        ownerUserId: "human-owner-id",
        runtimeUserId,
        username: "helper_bot",
        displayName: "Helper",
      }),
    });
    expect(result.bot.username).toBe("helper_bot");
    expect(result.api_token).toMatch(/^sgo_bot_/);
    expect(JSON.stringify(result.bot)).not.toContain(result.api_token);
  });

  it("aborts without creating either record if the SALLAM-Go sequence is unavailable", async () => {
    const userCreate = vi.fn();
    const botCreate = vi.fn();
    const transaction = vi.fn(async (callback: (tx: unknown) => Promise<unknown>) => callback({
      $queryRaw: vi.fn().mockResolvedValue([]),
      user: { create: userCreate },
      bot: { create: botCreate },
    }));
    const db = {
      bot: { findUnique: vi.fn().mockResolvedValue(null) },
      $transaction: transaction,
    } as never;
    const service = new BotService(db, "human-owner-id");

    await expect(service.create({
      username: "helper_bot",
      display_name: "Helper",
    })).rejects.toThrow("SALLAM-Go number sequence is unavailable.");
    expect(userCreate).not.toHaveBeenCalled();
    expect(botCreate).not.toHaveBeenCalled();
  });
});


describe("BotService.openChat", () => {
  const botId = "7e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f4";
  const ownerId = "human-owner-id";
  const requesterId = "another-human-id";
  const runtimeUserId = "7e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f5";

  function database(existing: { id: string } | null = null, blocked: { id: string } | null = null) {
    const conversationCreate = vi.fn().mockResolvedValue({ id: "new-conversation-id" });
    const transaction = vi.fn(async (callback: (tx: unknown) => Promise<unknown>) => callback({
      $queryRaw: vi.fn().mockResolvedValue([{ locked: "" }]),
      conversation: {
        findFirst: vi.fn().mockResolvedValue(existing),
        create: conversationCreate,
      },
    }));
    const db = {
      bot: { findFirst: vi.fn().mockResolvedValue({
        id: botId, ownerUserId: ownerId, isActive: true, runtimeUserId,
      }) },
      user: { findFirst: vi.fn()
        .mockResolvedValueOnce({ id: requesterId })
        .mockResolvedValueOnce({ id: runtimeUserId }) },
      userBlock: { findFirst: vi.fn().mockResolvedValue(blocked) },
      $transaction: transaction,
    } as never;
    return { db, transaction, conversationCreate };
  }

  it("creates a DIRECT conversation for a non-owner human requester", async () => {
    const { db, transaction, conversationCreate } = database();
    const result = await new BotService(db, ownerId).openChat(botId, requesterId);
    expect(result).toEqual({ conversationId: "new-conversation-id", created: true });
    expect(conversationCreate).toHaveBeenCalledWith({
      data: { type: "DIRECT", members: { create: [
        { userId: requesterId, role: "OWNER" },
        { userId: runtimeUserId, role: "MEMBER" },
      ] } },
      select: { id: true },
    });
    expect(transaction).toHaveBeenCalledOnce();
  });

  it("returns an existing human/bot conversation without creating a duplicate", async () => {
    const { db, conversationCreate } = database({ id: "existing-conversation-id" });
    const result = await new BotService(db, ownerId).openChat(botId, requesterId);
    expect(result).toEqual({ conversationId: "existing-conversation-id", created: false });
    expect(conversationCreate).not.toHaveBeenCalled();
  });

  it("rejects a conversation when either participant has blocked the other", async () => {
    const { db, transaction } = database(null, { id: "block-record" });
    await expect(new BotService(db, ownerId).openChat(botId, requesterId))
      .rejects.toMatchObject({ status: 403 });
    expect(transaction).not.toHaveBeenCalled();
  });

  it("rejects inactive or missing bot identities", async () => {
    const { db, transaction } = database();
    (db as any).bot.findFirst.mockResolvedValue(null);
    await expect(new BotService(db, ownerId).openChat(botId, requesterId))
      .rejects.toMatchObject({ status: 404 });
    expect(transaction).not.toHaveBeenCalled();
  });
});


describe("BotService.createUpdate message context", () => {
  function makeDatabase(nextUpdateId: number) {
    const botUpdateCreate = vi.fn().mockImplementation(async ({ data }) => ({
      id: "update-row-id",
      updateId: data.updateId,
      type: data.type,
      payload: data.payload,
      createdAt: new Date("2026-12-26T08:30:00.000Z"),
    }));
    const botUpdate = { create: botUpdateCreate };
    const botUpdateCounter = vi.fn().mockResolvedValue({ nextUpdateId });
    const transaction = vi.fn(async (callback: (tx: unknown) => Promise<unknown>) => callback({
      bot: { update: botUpdateCounter },
      botUpdate,
    }));
    const db = {
      bot: {
        findFirst: vi.fn().mockResolvedValue({
          id: "bot-id", ownerUserId: "owner-id", webhookUrl: null, webhookSecretHash: null,
        }),
      },
      $transaction: transaction,
    } as never;
    return { db, botUpdateCreate, botUpdateCounter, transaction };
  }

  it("allocates the monotonic ID and persists sender metadata in one transaction", async () => {
    const createdAt = "2026-12-26T08:30:00.000Z";
    const state = makeDatabase(42);
    const result = await new BotService(state.db, "owner-id").createUpdate("bot-id", {
      chat_id: "conversation-id",
      text: "Hello bot",
      message_id: "message-id",
      from_user_id: "sender-id",
      created_at: createdAt,
    }, "message");

    expect(state.transaction).toHaveBeenCalledOnce();
    expect(state.botUpdateCounter).toHaveBeenCalledWith({
      where: { id: "bot-id" },
      data: { nextUpdateId: { increment: 1 } },
      select: { nextUpdateId: true },
    });
    expect(state.botUpdateCreate).toHaveBeenCalledWith({
      data: {
        botId: "bot-id",
        updateId: 41,
        type: "message",
        payload: expect.objectContaining({
          update_id: 41,
          type: "message",
          chat_id: "conversation-id",
          text: "Hello bot",
          message_id: "message-id",
          from_user_id: "sender-id",
          created_at: createdAt,
        }),
      },
    });
    expect(result.payload).toMatchObject({
      message_id: "message-id",
      from_user_id: "sender-id",
      created_at: createdAt,
    });
  });

  it("ignores malformed optional message metadata", async () => {
    const state = makeDatabase(2);
    const result = await new BotService(state.db, "owner-id").createUpdate("bot-id", {
      chat_id: "conversation-id", text: "Hello", message_id: 99, from_user_id: {},
    }, "message");
    expect(result.payload).not.toHaveProperty("message_id");
    expect(result.payload).not.toHaveProperty("from_user_id");
    expect(state.transaction).toHaveBeenCalledOnce();
  });
  it("persists edited_message metadata with the monotonic update ID", async () => {
    const state = makeDatabase(9);
    const editedAt = "2026-12-28T08:45:00.000Z";
    const result = await new BotService(state.db, "owner-id").createUpdate("bot-id", {
      chat_id: "conversation-id",
      text: "Edited text",
      message_id: "message-id",
      from_user_id: "sender-id",
      created_at: "2026-12-28T08:00:00.000Z",
      edited_at: editedAt,
    }, "edited_message");

    expect(result).toMatchObject({ update_id: 8, type: "edited_message" });
    expect(state.botUpdateCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        botId: "bot-id",
        updateId: 8,
        type: "edited_message",
        payload: expect.objectContaining({
          update_id: 8,
          type: "edited_message",
          chat_id: "conversation-id",
          text: "Edited text",
          message_id: "message-id",
          from_user_id: "sender-id",
          edited_at: editedAt,
        }),
      }),
    });
  });

  it("rejects edited_message without valid sender and edit timestamp", async () => {
    const state = makeDatabase(2);
    await expect(new BotService(state.db, "owner-id").createUpdate("bot-id", {
      chat_id: "conversation-id",
      text: "Edited text",
      message_id: "message-id",
      from_user_id: "sender-id",
      edited_at: "not-a-date",
    }, "edited_message")).rejects.toMatchObject({ status: 422 });
    expect(state.transaction).not.toHaveBeenCalled();
  });
});


describe("BotService.update runtime profile synchronization", () => {
  it("updates the bot record and runtime sender display name in one transaction", async () => {
    const now = new Date("2026-12-26T00:00:00.000Z");
    const runtimeUserId = "7e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f5";
    const botUpdate = vi.fn().mockResolvedValue({
      id: "bot-id",
      ownerUserId: "owner-id",
      runtimeUserId,
      username: "helper_bot",
      displayName: "New Helper",
      about: "",
      isActive: true,
      createdAt: now,
      updatedAt: now,
      webhookUrl: null,
      webhookLastStatus: null,
      webhookLastError: null,
      webhookLastDeliveryAt: null,
    });
    const runtimeUpdate = vi.fn().mockResolvedValue({ count: 1 });
    const transaction = vi.fn(async (callback: (tx: unknown) => Promise<unknown>) => callback({
      bot: { update: botUpdate },
      user: { updateMany: runtimeUpdate },
    }));
    const ownedBot = {
      id: "bot-id",
      ownerUserId: "owner-id",
      runtimeUserId,
      username: "helper_bot",
      displayName: "Old Helper",
      about: "",
      isActive: true,
      createdAt: now,
      updatedAt: now,
      webhookUrl: null,
      webhookLastStatus: null,
      webhookLastError: null,
      webhookLastDeliveryAt: null,
    };
    const db = {
      bot: { findFirst: vi.fn().mockResolvedValue(ownedBot) },
      $transaction: transaction,
    } as never;

    const result = await new BotService(db, "owner-id").update("bot-id", {
      display_name: "New Helper",
    });

    expect(result.display_name).toBe("New Helper");
    expect(transaction).toHaveBeenCalledOnce();
    expect(botUpdate).toHaveBeenCalledWith({
      where: { id: "bot-id" },
      data: { displayName: "New Helper" },
    });
    expect(runtimeUpdate).toHaveBeenCalledWith({
      where: { id: runtimeUserId, isBot: true },
      data: { displayName: "New Helper" },
    });
  });
});



describe("BotService.delete runtime identity cleanup", () => {
  it("deactivates and detaches only the bot principal while retaining its messages", async () => {
    const runtimeUserId = "7e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f5";
    const now = new Date("2026-12-26T00:00:00.000Z");
    const memberUpdate = vi.fn().mockResolvedValue({ count: 2 });
    const userUpdate = vi.fn().mockResolvedValue({ count: 1 });
    const botDelete = vi.fn().mockResolvedValue({});
    const transaction = vi.fn(async (callback: (tx: unknown) => Promise<unknown>) => callback({
      conversationMember: { updateMany: memberUpdate },
      user: { updateMany: userUpdate },
      bot: { delete: botDelete },
    }));
    const ownedBot = {
      id: "bot-id",
      ownerUserId: "owner-id",
      runtimeUserId,
      username: "helper_bot",
      displayName: "Helper",
      about: "",
      isActive: true,
      createdAt: now,
      updatedAt: now,
      webhookUrl: null,
      webhookLastStatus: null,
      webhookLastError: null,
      webhookLastDeliveryAt: null,
    };
    const db = {
      bot: { findFirst: vi.fn().mockResolvedValue(ownedBot) },
      $transaction: transaction,
    } as never;

    const result = await new BotService(db, "owner-id").delete("bot-id");

    expect(result.is_active).toBe(false);
    expect(transaction).toHaveBeenCalledOnce();
    expect(memberUpdate).toHaveBeenCalledWith({
      where: { userId: runtimeUserId, leftAt: null },
      data: { leftAt: expect.any(Date) },
    });
    expect(userUpdate).toHaveBeenCalledWith({
      where: { id: runtimeUserId, isBot: true },
      data: { isActive: false },
    });
    expect(botDelete).toHaveBeenCalledWith({ where: { id: "bot-id" } });
  });
});


describe("BotService leased webhook delivery", () => {
  const botId = "9e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f4";
  const ownerId = "human-owner-id";
  const secretHash = "a".repeat(64);

  function database(options: {
    pending?: Record<string, unknown>;
    claimCount?: number;
  } = {}) {
    let inTransaction = false;
    const pending = {
      id: "update-row-id",
      updateId: 7,
      payload: { update_id: 7, type: "message", text: "hello" },
      deliveryAttempts: 0,
      nextAttemptAt: null,
      deliveryLeaseExpiresAt: null,
      ...options.pending,
    };
    const findBot = vi.fn().mockResolvedValue({
      id: botId, webhookUrl: "https://hooks.example.test/sallam", webhookSecretHash: secretHash,
    });
    const findPending = vi.fn().mockResolvedValue(pending);
    const updatePending = vi.fn().mockResolvedValue({ count: options.claimCount ?? 1 });
    const deletePending = vi.fn().mockResolvedValue({ count: 1 });
    const updateBot = vi.fn().mockResolvedValue({ count: 1 });
    const tx = {
      bot: { findFirst: findBot, updateMany: updateBot },
      botUpdate: { findFirst: findPending, updateMany: updatePending, deleteMany: deletePending },
    };
    const transaction = vi.fn(async (callback: (tx: unknown) => Promise<unknown>) => {
      inTransaction = true;
      try { return await callback(tx); }
      finally { inTransaction = false; }
    });
    const db = { $transaction: transaction } as never;
    return {
      db, pending, findBot, findPending, updatePending, deletePending, updateBot, transaction,
      isInTransaction: () => inTransaction,
    };
  }

  it("claims in a short transaction and sends outside it; acknowledges only after 2xx", async () => {
    const state = database();
    const fetchMock = vi.fn().mockImplementation(async (_url, init) => {
      expect(state.isInTransaction()).toBe(false);
      const headers = new Headers(init.headers);
      expect(headers.get("x-sallam-update-id")).toBe("7");
      expect(headers.get("x-sallam-bot-id")).toBe(botId);
      const key = await crypto.subtle.importKey(
        "raw",
        new TextEncoder().encode(secretHash),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign"],
      );
      const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(init.body as string));
      const expectedHex = Array.from(new Uint8Array(signature), (byte) => byte.toString(16).padStart(2, "0")).join("");
      expect(headers.get("x-sallam-signature")).toBe("sha256=" + expectedHex);
      return new Response(null, { status: 204 });
    });
    const originalFetch = globalThis.fetch;
    vi.stubGlobal("fetch", fetchMock);
    try {
      const delivered = await new BotService(state.db, ownerId).deliverPendingWebhook(botId);
      expect(delivered).toBe(true);
      expect(state.transaction).toHaveBeenCalledTimes(2);
      expect(state.findPending).toHaveBeenCalledWith(expect.objectContaining({
        where: {
          botId,
          AND: [
            { OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: expect.any(Date) } }] },
            { OR: [{ deliveryLeaseExpiresAt: null }, { deliveryLeaseExpiresAt: { lte: expect.any(Date) } }] },
          ],
        },
        orderBy: { updateId: "asc" },
      }));
      expect(state.updatePending).toHaveBeenCalledWith(expect.objectContaining({
        where: expect.objectContaining({ id: "update-row-id" }),
        data: expect.objectContaining({
          deliveryLeaseToken: expect.any(String),
          deliveryLeaseExpiresAt: expect.any(Date),
          deliveryAttempts: { increment: 1 },
        }),
      }));
      expect(fetchMock).toHaveBeenCalledWith(
        "https://hooks.example.test/sallam",
        expect.objectContaining({ method: "POST", redirect: "error" }),
      );
      const leaseToken = state.updatePending.mock.calls[0]![0].data.deliveryLeaseToken;
      expect(state.deletePending).toHaveBeenCalledWith({
        where: { botId, updateId: 7, deliveryLeaseToken: leaseToken },
      });
      expect(state.updateBot).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({ webhookLastStatus: 204, webhookLastError: null }),
      }));
    } finally {
      vi.stubGlobal("fetch", originalFetch);
    }
  });

  it("keeps failed updates and schedules exponential retry without holding a DB transaction", async () => {
    const state = database();
    const fetchMock = vi.fn().mockImplementation(async () => {
      expect(state.isInTransaction()).toBe(false);
      return new Response("temporarily unavailable", { status: 503 });
    });
    const originalFetch = globalThis.fetch;
    vi.stubGlobal("fetch", fetchMock);
    try {
      const before = Date.now();
      const delivered = await new BotService(state.db, ownerId).deliverPendingWebhook(botId);
      expect(delivered).toBe(false);
      expect(state.deletePending).not.toHaveBeenCalled();
      const release = state.updatePending.mock.calls[1]![0];
      expect(release.where).toEqual({ botId, updateId: 7, deliveryLeaseToken: expect.any(String) });
      expect(release.data.deliveryLeaseToken).toBeNull();
      expect(release.data.deliveryLeaseExpiresAt).toBeNull();
      expect(release.data.lastDeliveryError).toBe("Webhook returned HTTP 503");
      expect(release.data.nextAttemptAt.getTime()).toBeGreaterThanOrEqual(before + 59_000);
      expect(release.data.nextAttemptAt.getTime()).toBeLessThanOrEqual(before + 62_000);
      expect(state.updateBot).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({
          webhookLastStatus: 503,
          webhookLastError: "Webhook returned HTTP 503",
        }),
      }));
    } finally {
      vi.stubGlobal("fetch", originalFetch);
    }
  });

  it("skips an older update in retry backoff and delivers the next eligible update", async () => {
    const state = database({ pending: { updateId: 7, nextAttemptAt: null } });
    state.findPending.mockResolvedValue({
      ...state.pending,
      id: "newer-eligible-update",
      updateId: 8,
      nextAttemptAt: null,
    });
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    const originalFetch = globalThis.fetch;
    vi.stubGlobal("fetch", fetchMock);
    try {
      const delivered = await new BotService(state.db, ownerId).deliverPendingWebhook(botId);
      expect(delivered).toBe(true);
      expect(fetchMock).toHaveBeenCalledOnce();
      expect(fetchMock.mock.calls[0]![1].headers["x-sallam-update-id"]).toBe("8");
      expect(state.findPending).toHaveBeenCalledWith(expect.objectContaining({
        where: expect.objectContaining({
          AND: [
            { OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: expect.any(Date) } }] },
            { OR: [{ deliveryLeaseExpiresAt: null }, { deliveryLeaseExpiresAt: { lte: expect.any(Date) } }] },
          ],
        }),
      }));
    } finally {
      vi.stubGlobal("fetch", originalFetch);
    }
  });

  it("does not send when every pending update is delayed or leased", async () => {
    const state = database();
    state.findPending.mockResolvedValue(null);
    const fetchMock = vi.fn();
    const originalFetch = globalThis.fetch;
    vi.stubGlobal("fetch", fetchMock);
    try {
      const delivered = await new BotService(state.db, ownerId).deliverPendingWebhook(botId);
      expect(delivered).toBe(false);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(state.updatePending).not.toHaveBeenCalled();
    } finally {
      vi.stubGlobal("fetch", originalFetch);
    }
  });

  it("does not send while another dispatcher owns the oldest update lease", async () => {
    const state = database({ pending: { deliveryLeaseExpiresAt: new Date(Date.now() + 30_000) } });
    const fetchMock = vi.fn();
    const originalFetch = globalThis.fetch;
    vi.stubGlobal("fetch", fetchMock);
    try {
      const delivered = await new BotService(state.db, ownerId).deliverPendingWebhook(botId);
      expect(delivered).toBe(false);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(state.updatePending).not.toHaveBeenCalled();
    } finally {
      vi.stubGlobal("fetch", originalFetch);
    }
  });

  it("does not send if a concurrent dispatcher wins the atomic lease claim", async () => {
    const state = database({ claimCount: 0 });
    const fetchMock = vi.fn();
    const originalFetch = globalThis.fetch;
    vi.stubGlobal("fetch", fetchMock);
    try {
      const delivered = await new BotService(state.db, ownerId).deliverPendingWebhook(botId);
      expect(delivered).toBe(false);
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      vi.stubGlobal("fetch", originalFetch);
    }
  });
  it("stores a sanitized error when webhook fetch throws", async () => {
    const state = database();
    const fetchMock = vi.fn().mockRejectedValue(
      new Error("Fetch failed for https://hooks.example.test/sallam?token=private-value"),
    );
    const originalFetch = globalThis.fetch;
    vi.stubGlobal("fetch", fetchMock);
    try {
      const delivered = await new BotService(state.db, ownerId).deliverPendingWebhook(botId);
      expect(delivered).toBe(false);
      expect(state.updatePending.mock.calls[1]![0].data.lastDeliveryError).toBe("Webhook network request failed.");
      expect(state.updateBot).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({ webhookLastError: "Webhook network request failed." }),
      }));
      expect(JSON.stringify(state.updateBot.mock.calls)).not.toContain("private-value");
    } finally {
      vi.stubGlobal("fetch", originalFetch);
    }
  });

  it("does not acknowledge an update if the webhook endpoint changed during delivery", async () => {
    const state = database();
    state.findBot.mockReset()
      .mockResolvedValueOnce({
        id: botId, webhookUrl: "https://hooks.example.test/sallam", webhookSecretHash: secretHash,
      })
      .mockResolvedValueOnce({
        id: botId, webhookUrl: "https://new.example.test/sallam", webhookSecretHash: "b".repeat(64),
      });
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    const originalFetch = globalThis.fetch;
    vi.stubGlobal("fetch", fetchMock);
    try {
      const delivered = await new BotService(state.db, ownerId).deliverPendingWebhook(botId);
      expect(delivered).toBe(false);
      expect(state.deletePending).not.toHaveBeenCalled();
      expect(state.updatePending).toHaveBeenCalledTimes(2);
      expect(state.updatePending.mock.calls[1]![0].data).toMatchObject({
        deliveryLeaseToken: null,
        deliveryLeaseExpiresAt: null,
        lastDeliveryError: "Webhook configuration changed during delivery.",
      });
    } finally {
      vi.stubGlobal("fetch", originalFetch);
    }
  });

  it("increases retry delay exponentially after repeated failures", async () => {
    const state = database({ pending: { deliveryAttempts: 1 } });
    const fetchMock = vi.fn().mockResolvedValue(new Response("still unavailable", { status: 503 }));
    const originalFetch = globalThis.fetch;
    vi.stubGlobal("fetch", fetchMock);
    try {
      const before = Date.now();
      await new BotService(state.db, ownerId).deliverPendingWebhook(botId);
      const retryAt = state.updatePending.mock.calls[1]![0].data.nextAttemptAt.getTime();
      expect(retryAt).toBeGreaterThanOrEqual(before + 119_000);
      expect(retryAt).toBeLessThanOrEqual(before + 122_000);
    } finally {
      vi.stubGlobal("fetch", originalFetch);
    }
  });

});


describe("BotService webhook batch draining", () => {
  const botId = "9e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f4";

  it("delivers queued updates sequentially until the oldest cannot be delivered", async () => {
    const service = new BotService({} as never, "owner-id");
    const deliver = vi.spyOn(service, "deliverPendingWebhook")
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false);
    await service.deliverWebhook(botId);
    expect(deliver).toHaveBeenCalledTimes(3);
    expect(deliver).toHaveBeenNthCalledWith(1, botId);
    expect(deliver).toHaveBeenNthCalledWith(2, botId);
    expect(deliver).toHaveBeenNthCalledWith(3, botId);
  });

  it("caps a single immediate drain at ten updates", async () => {
    const service = new BotService({} as never, "owner-id");
    const deliver = vi.spyOn(service, "deliverPendingWebhook").mockResolvedValue(true);
    await service.deliverWebhook(botId);
    expect(deliver).toHaveBeenCalledTimes(10);
  });
});


describe("BotService behavior settings", () => {
  const botId = "9e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f4";
  const current = {
    id: botId, ownerUserId: "owner-id", username: "helper_bot", displayName: "Helper",
    about: "", welcomeMessage: "", instructions: "", autoReplyEnabled: false,
    isActive: true, runtimeUserId: null, webhookUrl: null, webhookLastStatus: null,
    webhookLastError: null, webhookLastDeliveryAt: null,
    createdAt: new Date("2026-12-26T00:00:00.000Z"), updatedAt: new Date("2026-12-26T00:00:00.000Z"),
  };

  function makeDb(updated: Record<string, unknown> = {}) {
    const botUpdate = vi.fn().mockImplementation(async ({ data }) => ({ ...current, ...data, ...updated }));
    const db = {
      bot: { findFirst: vi.fn().mockResolvedValue(current), update: botUpdate },
      user: { updateMany: vi.fn() },
      $transaction: vi.fn(async (callback: (tx: unknown) => Promise<unknown>) => callback({
        bot: { update: botUpdate }, user: { updateMany: vi.fn() },
      })),
    } as never;
    return { db, botUpdate };
  }

  it("saves welcome message, instructions and explicit auto-reply toggle", async () => {
    const { db } = makeDb();
    const result = await new BotService(db, "owner-id").update(botId, {
      welcome_message: "  Hello!  ", instructions: "  Be concise.  ", auto_reply_enabled: true,
    });
    expect(result).toMatchObject({
      welcome_message: "Hello!", instructions: "Be concise.", auto_reply_enabled: true,
    });
  });

  it("rejects oversized instructions and non-boolean auto-reply settings", async () => {
    const { db } = makeDb();
    await expect(new BotService(db, "owner-id").update(botId, { instructions: "x".repeat(4001) }))
      .rejects.toMatchObject({ status: 422 });
    await expect(new BotService(db, "owner-id").update(botId, { auto_reply_enabled: "yes" }))
      .rejects.toMatchObject({ status: 422 });
  });
});


describe("BotService callback query updates", () => {
  it("allocates a monotonic update ID and queues a callback query for the owning bot", async () => {
    const botUpdateCreate = vi.fn().mockImplementation(async ({ data }) => ({
      ...data,
      createdAt: new Date("2026-12-27T12:00:00.000Z"),
    }));
    const botUpdateCounter = vi.fn().mockResolvedValue({ nextUpdateId: 18 });
    const botCallbackQueryCreate = vi.fn().mockResolvedValue({ id: "receipt-id" });
    const botCallbackQueryDeleteMany = vi.fn().mockResolvedValue({ count: 0 });
    const transaction = vi.fn(async (callback: (tx: unknown) => Promise<unknown>) => callback({
      bot: { update: botUpdateCounter },
      botUpdate: { create: botUpdateCreate },
      botCallbackQuery: { create: botCallbackQueryCreate, deleteMany: botCallbackQueryDeleteMany },
    }));
    const db = {
      bot: { findFirst: vi.fn().mockResolvedValue({
        id: "bot-id", ownerUserId: "owner-id", webhookUrl: "https://hooks.example.test/bot", webhookSecretHash: "a".repeat(64),
      }) },
      $transaction: transaction,
    } as never;

    const result = await new BotService(db, "owner-id").createCallbackQuery("bot-id", {
      chatId: "conversation-id", messageId: "message-id", fromUserId: "human-id", data: "confirm:yes",
    });

    expect(transaction).toHaveBeenCalledOnce();
    expect(botUpdateCounter).toHaveBeenCalledWith({
      where: { id: "bot-id" }, data: { nextUpdateId: { increment: 1 } }, select: { nextUpdateId: true },
    });
    expect(botCallbackQueryDeleteMany).toHaveBeenCalledWith({
      where: { expiresAt: { lt: expect.any(Date) } },
    });
    expect(botCallbackQueryCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        botId: "bot-id",
        callbackQueryId: expect.any(String),
        messageId: "message-id",
        conversationId: "conversation-id",
        requesterUserId: "human-id",
        expiresAt: expect.any(Date),
      }),
    });
    expect(botUpdateCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        botId: "bot-id", updateId: 17, type: "callback_query",
        payload: expect.objectContaining({
          update_id: 17, type: "callback_query",
          callback_query: expect.objectContaining({
            id: expect.any(String), from_user_id: "human-id", chat_id: "conversation-id",
            message_id: "message-id", data: "confirm:yes",
          }),
        }),
      }),
    });
    expect(result).toMatchObject({ update_id: 17, webhook: true });
  });
});


describe("BotService owner-managed commands", () => {
  const botId = "7e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f4";
  const ownerId = "human-owner-id";

  function commandDatabase(commands: unknown[] = []) {
    const bot = { id: botId, ownerUserId: ownerId, commands };
    const findFirst = vi.fn().mockResolvedValue(bot);
    const update = vi.fn().mockImplementation(async ({ data }) => ({ ...bot, ...data }));
    const db = { bot: { findFirst, update } } as never;
    return { db, findFirst, update };
  }

  it("returns the owner's saved commands", async () => {
    const commands = [{ command: "start", description: "Start the bot" }];
    const state = commandDatabase(commands);
    await expect(new BotService(state.db, ownerId).listCommands(botId)).resolves.toEqual(commands);
    expect(state.findFirst).toHaveBeenCalledWith({ where: { id: botId, ownerUserId: ownerId } });
  });

  it("validates and persists a complete command list for its owner", async () => {
    const state = commandDatabase();
    const commands = [
      { command: "start", description: "Start the bot" },
      { command: "help", description: "Show help" },
    ];
    await expect(new BotService(state.db, ownerId).updateCommands(botId, { commands })).resolves.toEqual(commands);
    expect(state.update).toHaveBeenCalledWith({ where: { id: botId }, data: { commands } });
  });

  it("rejects duplicates, invalid names, empty descriptions and more than 100 commands", async () => {
    const state = commandDatabase();
    const service = new BotService(state.db, ownerId);
    await expect(service.updateCommands(botId, { commands: [
      { command: "help", description: "Help" },
      { command: "help", description: "Duplicate" },
    ] })).rejects.toMatchObject({ status: 422 });
    await expect(service.updateCommands(botId, { commands: [{ command: "Bad Name", description: "Invalid" }] }))
      .rejects.toMatchObject({ status: 422 });
    await expect(service.updateCommands(botId, { commands: [{ command: "help", description: "  " }] }))
      .rejects.toMatchObject({ status: 422 });
    await expect(service.updateCommands(botId, { commands: Array.from({ length: 101 }, (_, index) => ({
      command: "cmd" + index, description: "Command",
    })) })).rejects.toMatchObject({ status: 422 });
    expect(state.update).not.toHaveBeenCalled();
  });

  it("does not expose or update commands for another owner's bot", async () => {
    const state = commandDatabase();
    state.findFirst.mockResolvedValue(null);
    const service = new BotService(state.db, "different-owner");
    await expect(service.listCommands(botId)).rejects.toMatchObject({ status: 404 });
    await expect(service.updateCommands(botId, { commands: [{ command: "help", description: "Help" }] }))
      .rejects.toMatchObject({ status: 404 });
    expect(state.update).not.toHaveBeenCalled();
  });
});


describe("BotService owner update queue status", () => {
  it("returns delivery mode, pending count and oldest retry details for the owner", async () => {
    const deliveredAt = new Date("2026-12-27T12:30:00.000Z");
    const nextAttemptAt = new Date("2026-12-27T12:31:00.000Z");
    const botFindFirst = vi.fn().mockResolvedValue({
      id: "bot-id",
      ownerUserId: "owner-id",
      webhookUrl: "https://hooks.example.test/sallam",
      webhookLastStatus: 503,
      webhookLastError: "Webhook returned HTTP 503",
      webhookLastDeliveryAt: deliveredAt,
    });
    const count = vi.fn().mockResolvedValue(3);
    const findOldest = vi.fn().mockResolvedValue({
      updateId: 41,
      createdAt: new Date("2026-12-27T12:00:00.000Z"),
      deliveryAttempts: 2,
      nextAttemptAt,
      lastDeliveryError: "Webhook returned HTTP 503",
    });
    const db = {
      bot: { findFirst: botFindFirst },
      botUpdate: { count, findFirst: findOldest },
    } as never;

    const result = await new BotService(db, "owner-id").getUpdateQueueStatus("bot-id");
    expect(botFindFirst).toHaveBeenCalledWith({ where: { id: "bot-id", ownerUserId: "owner-id" } });
    expect(count).toHaveBeenCalledWith({ where: { botId: "bot-id" } });
    expect(findOldest).toHaveBeenCalledWith({
      where: { botId: "bot-id" },
      orderBy: { updateId: "asc" },
      select: { updateId: true, createdAt: true, deliveryAttempts: true, nextAttemptAt: true, lastDeliveryError: true },
    });
    expect(result).toMatchObject({
      mode: "webhook",
      webhook_url: "https://hooks.example.test/sallam",
      pending_update_count: 3,
      oldest_pending: {
        update_id: 41,
        delivery_attempts: 2,
        next_attempt_at: nextAttemptAt.toISOString(),
        last_error: "Webhook returned HTTP 503",
      },
      last_webhook_http_status: 503,
      last_webhook_error: "Webhook returned HTTP 503",
      last_webhook_delivery_at: deliveredAt.toISOString(),
    });
  });

  it("does not disclose queue information for another owner's bot", async () => {
    const botFindFirst = vi.fn().mockResolvedValue(null);
    const count = vi.fn();
    const db = { bot: { findFirst: botFindFirst }, botUpdate: { count } } as never;
    await expect(new BotService(db, "other-owner").getUpdateQueueStatus("bot-id"))
      .rejects.toMatchObject({ status: 404 });
    expect(count).not.toHaveBeenCalled();
  });
});

describe("BotService public commands", () => {
  it("returns commands for another user's active bot without weakening owner-only commands", async () => {
    const commands = [{ command: "start", description: "Start the bot" }];
    const findFirst = vi.fn().mockResolvedValue({ commands });
    const db = { bot: { findFirst } } as never;
    await expect(new BotService(db, "requester-id").listPublicCommands("bot-id")).resolves.toEqual(commands);
    expect(findFirst).toHaveBeenCalledWith({
      where: { id: "bot-id", isActive: true, runtimeUser: { is: { isBot: true, isActive: true } } },
      select: { commands: true },
    });
  });

  it("returns 404 for inactive or missing bots", async () => {
    const findFirst = vi.fn().mockResolvedValue(null);
    const db = { bot: { findFirst } } as never;
    await expect(new BotService(db, "requester-id").listPublicCommands("bot-id"))
      .rejects.toMatchObject({ status: 404 });
  });
});


describe("BotService.getAnalytics", () => {
  const botId = "8e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f4";
  const ownerId = "human-owner-id";
  const runtimeUserId = "7e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f5";

  it("returns 404 for a bot not owned by the caller", async () => {
    const db = {
      bot: { findFirst: vi.fn().mockResolvedValue(null) },
    } as never;
    await expect(new BotService(db, ownerId).getAnalytics(botId, 7))
      .rejects.toMatchObject({ status: 404 });
  });

  it("aggregates message and webhook counters without exposing message or user data", async () => {
    const botDailyStat = {
      findMany: vi.fn().mockResolvedValue([{
        day: new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate())),
        webhookDelivered: 3,
        webhookFailed: 1,
        webhookLatencyMsSum: 600n,
        webhookLatencyCount: 3,
      }]),
    };
    const messages = [
      { conversationId: "chat-a", senderId: runtimeUserId, clientMessageId: "bot-reply:one" },
      { conversationId: "chat-a", senderId: runtimeUserId, clientMessageId: "outgoing-two" },
      { conversationId: "chat-b", senderId: runtimeUserId, clientMessageId: "bot-reply:three" },
    ];
    const db = {
      bot: { findFirst: vi.fn().mockResolvedValue({
        id: botId, ownerUserId: ownerId, runtimeUserId,
        webhookLastStatus: 204, webhookLastError: null,
        webhookLastDeliveryAt: new Date("2027-01-01T07:50:00.000Z"),
      }) },
      botDailyStat,
      botUpdate: { count: vi.fn().mockResolvedValue(2) },
      message: {
        count: vi.fn().mockResolvedValueOnce(3).mockResolvedValueOnce(2),
        findMany: vi.fn().mockResolvedValue([{ conversationId: "chat-a" }, { conversationId: "chat-b" }]),
      },
      conversationMember: { findMany: vi.fn().mockResolvedValue([{ userId: "human-a" }, { userId: "human-b" }]) },
    } as never;

    const result = await new BotService(db, ownerId).getAnalytics(botId, 7);
    expect(result.days).toBe(7);
    expect(result.messages).toEqual({ outgoing: 3, ai_replies: 2, active_chats: 2, active_users: 2 });
    expect(result.webhook).toMatchObject({
      delivered: 3, failed: 1, avg_latency_ms: 200, pending_updates: 2, last_status: 204,
    });
    expect(result.series).toHaveLength(7);
    expect(JSON.stringify(result)).not.toContain("human-a");
    expect(JSON.stringify(result)).not.toContain("bot-reply:one");
  });

  it("returns zero message metrics when the bot has no runtime identity", async () => {
    const db = {
      bot: { findFirst: vi.fn().mockResolvedValue({
        id: botId, ownerUserId: ownerId, runtimeUserId: null,
        webhookLastStatus: null, webhookLastError: null, webhookLastDeliveryAt: null,
      }) },
      botDailyStat: { findMany: vi.fn().mockResolvedValue([]) },
      botUpdate: { count: vi.fn().mockResolvedValue(0) },
    } as never;
    const result = await new BotService(db, ownerId).getAnalytics(botId, 30);
    expect(result.days).toBe(30);
    expect(result.messages).toEqual({ outgoing: 0, ai_replies: 0, active_chats: 0, active_users: 0 });
    expect(result.series).toHaveLength(30);
  });
});
