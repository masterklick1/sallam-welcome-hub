

describe("ChatService poll history privacy", () => {
  it("returns aggregate counts without exposing individual ballot selections", () => {
    const poll = {
      id: "poll-1",
      question: "Choose?",
      options: [{ text: "A" }, { text: "B" }, { text: "C" }],
      isAnonymous: true,
      votes: [{ optionIds: [0] }, { optionIds: [1] }, { optionIds: [0, 2] }],
    };

    const result = serializePollForMessage(poll);

    expect(result).toMatchObject({
      id: "poll-1",
      total_voter_count: 3,
      options: [
        { text: "A", voter_count: 2 },
        { text: "B", voter_count: 1 },
        { text: "C", voter_count: 1 },
      ],
    });
    expect(result).not.toHaveProperty("votes");
  });

  it("keeps a null poll unchanged", () => {
    expect(serializePollForMessage(null)).toBeNull();
  });
});

describe("ChatService message transaction limits", () => {
  it("allows message writes to wait for DB contention and finish beyond Prisma's 5s default", () => {
    expect(CHAT_MESSAGE_TRANSACTION_OPTIONS).toEqual({
      maxWait: 10_000,
      timeout: 15_000,
    });
  });
});

import { describe, expect, it, vi } from "vitest";
import { CHAT_MESSAGE_TRANSACTION_OPTIONS, ChatService, serializePollForMessage } from "./chat-service";

describe("ChatService receipt synchronization", () => {
  it("marks messages delivered to the current recipient and returns outgoing receipt updates", async () => {
    const updateMany = vi.fn().mockResolvedValue({ count: 2 });
    const outgoing = [{ id: "sent-message", receipts: [{ userId: "peer", status: "READ" }] }];
    const db = {
      conversationMember: { findFirst: vi.fn().mockResolvedValue({ id: "membership", role: "MEMBER" }) },
      messageReceipt: { updateMany },
      message: { findMany: vi.fn().mockResolvedValueOnce([]).mockResolvedValueOnce(outgoing) },
      messageReaction: { findMany: vi.fn().mockResolvedValue([]) },
    };
    const service = new ChatService(db as never, "current-user");
    const result = await service.syncMessages("conversation-id");

    expect(updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ userId: "current-user", status: "SENT" }),
      data: expect.objectContaining({ status: "DELIVERED", deliveredAt: expect.any(Date) }),
    }));
    expect(result.receiptUpdates).toEqual([{ messageId: "sent-message", receipts: outgoing[0]!.receipts }]);
  });
});

describe("ChatService block enforcement", () => {
  it("explicitly excludes bot principals from human search", async () => {
    const findMany = vi.fn().mockResolvedValue([]);
    const service = new ChatService({ user: { findMany } } as never, "human-user");
    await service.searchUsers("helper");
    expect(findMany.mock.calls[0]![0].where).toMatchObject({
      id: { not: "human-user" },
      isActive: true,
      isBot: false,
    });
  });


  it("keeps bot principals out of the human contacts list query", async () => {
    const findMany = vi.fn().mockResolvedValue([]);
    const service = new ChatService({ contact: { findMany } } as never, "human-user");
    await service.listContacts();
    expect(findMany.mock.calls[0]![0].where.target).toMatchObject({
      isActive: true,
      isBot: false,
    });
  });

  it("does not allow a bot principal to be added as a human contact", async () => {
    const findFirst = vi.fn().mockResolvedValue(null);
    const service = new ChatService({
      user: { findFirst },
    } as never, "human-user");
    await expect(service.addContact({ userId: "bot-principal" })).rejects.toThrow();
    expect(findFirst).toHaveBeenCalledWith({
      where: { id: "bot-principal", isActive: true, isBot: false },
      select: { id: true },
    });
  });

  it("does not allow a human direct chat to target a bot principal", async () => {
    const findFirst = vi.fn().mockResolvedValue(null);
    const service = new ChatService({
      user: { findFirst },
    } as never, "human-user");
    await expect(service.createDirectConversation({ userId: "bot-principal" })).rejects.toThrow();
    expect(findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: "bot-principal", isActive: true, isBot: false },
    }));
  });

  it("returns the complete original message for an idempotent retry", async () => {
    const original = {
      id: "message-1",
      conversationId: "conversation-id",
      senderId: "current-user",
      kind: "TEXT",
      text: "Hello",
      createdAt: new Date("2026-12-14T12:00:00.000Z"),
    };
    const fullOriginal = {
      ...original,
      sender: { id: "current-user", username: "alice", displayName: "Alice", sallamGoNumber: "+999123456789", avatarKey: null },
      replyTo: null,
      attachments: [],
      receipts: [],
    };
    const db = {
      conversationMember: { findFirst: vi.fn().mockResolvedValue({ id: "membership", role: "MEMBER" }) },
      conversation: { findFirst: vi.fn().mockResolvedValue({ type: "GROUP", members: [{ userId: "peer-user" }] }) },
      message: {
        findUnique: vi.fn()
          .mockResolvedValueOnce({ id: original.id, conversationId: original.conversationId })
          .mockResolvedValueOnce(fullOriginal),
      },
      userBlock: { findFirst: vi.fn() },
    };
    const service = new ChatService(db as never, "current-user");

    await expect(service.sendMessage({
      conversationId: "conversation-id",
      clientMessageId: "client-message-123",
      text: "Hello",
      kind: "TEXT",
    })).resolves.toEqual({ ...fullOriginal, duplicate: true });
    expect(db.conversation.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        id: "conversation-id",
        members: { some: { userId: "current-user", leftAt: null } },
      },
    }));
    expect(db.conversationMember.findFirst).not.toHaveBeenCalled();
  });

  it("excludes users blocked in either direction from search", async () => {
    const findMany = vi.fn().mockResolvedValue([]);
    const db = { user: { findMany } };
    const service = new ChatService(db as never, "current-user");

    await service.searchUsers("alice");

    const where = findMany.mock.calls[0]![0].where;
    expect(where.NOT.OR).toEqual([
      { blocksReceived: { some: { actorId: "current-user" } } },
      { blocksMade: { some: { targetUserId: "current-user" } } },
    ]);
  });

  it("normalizes @username searches", async () => {
    const findMany = vi.fn().mockResolvedValue([]);
    const service = new ChatService({ user: { findMany } } as never, "current-user");

    await service.searchUsers("@Alice_123");

    const where = findMany.mock.calls[0]![0].where;
    expect(where.OR).toContainEqual({ username: { contains: "alice_123", mode: "insensitive" } });
  });

  it("finds SALLAM-GO accounts by the nine-digit number without +999", async () => {
    const findMany = vi.fn().mockResolvedValue([]);
    const service = new ChatService({ user: { findMany } } as never, "current-user");

    await service.searchUsers("123 456 789");

    const where = findMany.mock.calls[0]![0].where;
    expect(where.OR).toContainEqual({
      sallamGoNumber: { contains: "+999123456789", mode: "insensitive" },
    });
  });

  it("normalizes a full SALLAM-GO number with spaces and without the plus sign", async () => {
    const findMany = vi.fn().mockResolvedValue([]);
    const service = new ChatService({ user: { findMany } } as never, "current-user");

    await service.searchUsers("999 123 456 789");

    const where = findMany.mock.calls[0]![0].where;
    expect(where.OR).toContainEqual({
      sallamGoNumber: { contains: "999123456789", mode: "insensitive" },
    });
  });

  it("hides contacts when either participant has blocked the other", async () => {
    const findMany = vi.fn().mockResolvedValue([]);
    const db = { contact: { findMany } };
    const service = new ChatService(db as never, "current-user");

    await service.listContacts();

    const where = findMany.mock.calls[0]![0].where;
    expect(where.target.NOT.OR).toEqual([
      { blocksReceived: { some: { actorId: "current-user" } } },
      { blocksMade: { some: { targetUserId: "current-user" } } },
    ]);
  });

  it("rejects messages in an existing direct conversation after a block", async () => {
    const memberFindFirst = vi.fn().mockResolvedValue({ id: "membership", role: "MEMBER" });
    const conversationFindFirst = vi.fn().mockResolvedValue({
      type: "DIRECT",
      members: [{ userId: "other-user" }],
    });
    const blockFindFirst = vi.fn().mockResolvedValue({ id: "block" });
    const messageFindUnique = vi.fn();
    const db = {
      conversationMember: { findFirst: memberFindFirst },
      conversation: { findFirst: conversationFindFirst },
      userBlock: { findFirst: blockFindFirst },
      message: { findUnique: messageFindUnique },
    };
    const service = new ChatService(db as never, "current-user");

    await expect(service.sendMessage({
      conversationId: "conversation-id",
      clientMessageId: "client-message-123",
      text: "Hello",
      kind: "TEXT",
    })).rejects.toMatchObject({ status: 403 });

    expect(blockFindFirst).toHaveBeenCalled();
    expect(messageFindUnique).not.toHaveBeenCalled();
  });
});


describe("ChatService direct conversation concurrency", () => {
  it("takes a pair-scoped advisory lock before checking or creating a direct chat", async () => {
    const queryRaw = vi.fn().mockResolvedValue([]);
    const findFirst = vi.fn().mockResolvedValue(null);
    const create = vi.fn().mockResolvedValue({ id: "new-conversation" });
    const tx = { $queryRaw: queryRaw, conversation: { findFirst, create } };
    const transaction = vi.fn(async (callback: (value: typeof tx) => unknown) => callback(tx));
    const db = {
      user: { findFirst: vi.fn().mockResolvedValue({ id: "peer-user" }) },
      userBlock: { findFirst: vi.fn().mockResolvedValue(null) },
      $transaction: transaction,
    };
    const service = new ChatService(db as never, "current-user");

    await expect(service.createDirectConversation({ userId: "peer-user" }))
      .resolves.toEqual({ id: "new-conversation", created: true });

    expect(transaction).toHaveBeenCalledOnce();
    expect(queryRaw).toHaveBeenCalledOnce();
    expect(findFirst).toHaveBeenCalledOnce();
    expect(create).toHaveBeenCalledOnce();
  });

  it("reuses an existing direct chat while holding the pair lock", async () => {
    const queryRaw = vi.fn().mockResolvedValue([]);
    const findFirst = vi.fn().mockResolvedValue({ id: "existing-conversation" });
    const create = vi.fn();
    const tx = { $queryRaw: queryRaw, conversation: { findFirst, create } };
    const db = {
      user: { findFirst: vi.fn().mockResolvedValue({ id: "peer-user" }) },
      userBlock: { findFirst: vi.fn().mockResolvedValue(null) },
      $transaction: vi.fn(async (callback: (value: typeof tx) => unknown) => callback(tx)),
    };
    const service = new ChatService(db as never, "current-user");

    await expect(service.createDirectConversation({ userId: "peer-user" }))
      .resolves.toEqual({ id: "existing-conversation", created: false });

    expect(queryRaw).toHaveBeenCalledOnce();
    expect(create).not.toHaveBeenCalled();
  });
});


describe("ChatService cursor synchronization", () => {
  it("returns messages in stable ascending order and advances a compound cursor", async () => {
    const first = { id: "00000000-0000-4000-8000-000000000001", createdAt: new Date("2026-12-15T10:00:00.000Z") };
    const second = { id: "00000000-0000-4000-8000-000000000002", createdAt: first.createdAt };
    const findMany = vi.fn().mockResolvedValueOnce([first, second]).mockResolvedValueOnce([]);
    const service = new ChatService({
      conversationMember: { findFirst: vi.fn().mockResolvedValue({ id: "membership" }) },
      messageReceipt: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
      message: { findMany },
      messageReaction: { findMany: vi.fn().mockResolvedValue([{ messageId: first.id, userId: "peer", emoji: "🔥" }]) },
    } as never, "current-user");

    const result = await service.syncMessages("conversation-id");

    // Messages this person deleted "for me" never come back.
    expect(findMany.mock.calls[0]![0].where).toMatchObject({ hiddenFor: { none: { userId: "current-user" } } });

    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: 101,
    }));
    expect(result).toEqual({
      messages: [{ ...first, replyTo: null, attachments: [] }, { ...second, replyTo: null, attachments: [] }],
      reactionUpdates: [{ messageId: first.id, userId: "peer", emoji: "🔥" }],
      receiptUpdates: [],
      hasMore: false,
      nextCursor: "2026-12-15T10:00:00.000Z~00000000-0000-4000-8000-000000000002",
    });
  });

  it("rejects malformed cursors before querying messages", async () => {
    const findMany = vi.fn();
    const service = new ChatService({
      conversationMember: { findFirst: vi.fn().mockResolvedValue({ id: "membership" }) },
      messageReceipt: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
      message: { findMany },
    } as never, "current-user");

    await expect(service.syncMessages("conversation-id", "broken-cursor"))
      .rejects.toMatchObject({ status: 422 });
    expect(findMany).not.toHaveBeenCalled();
  });
});


describe("ChatService profile updates", () => {
  it("trims and persists only supported profile fields", async () => {
    const profile = {
      id: "current-user",
      username: "alice",
      displayName: "Alice",
      sallamGoNumber: "+999123456789",
      avatarKey: null,
      bio: "Hello",
    };
    const update = vi.fn().mockResolvedValue(profile);
    const service = new ChatService({ user: { update } } as never, "current-user");

    await expect(service.updateMyProfile({ displayName: "  Alice  ", bio: "  Hello  " }))
      .resolves.toEqual(profile);

    expect(update).toHaveBeenCalledWith({
      where: { id: "current-user" },
      data: { displayName: "Alice", bio: "Hello" },
      select: {
        id: true, username: true, displayName: true, sallamGoNumber: true, avatarKey: true, bio: true,
      },
    });
  });

  it("allows clearing the bio with null or an empty string", async () => {
    const update = vi.fn().mockResolvedValue({ bio: null });
    const service = new ChatService({ user: { update } } as never, "current-user");

    await service.updateMyProfile({ bio: "   " });

    expect(update).toHaveBeenCalledWith(expect.objectContaining({ data: { bio: null } }));
  });

  it("rejects unsupported fields and invalid display names before writing", async () => {
    const update = vi.fn();
    const service = new ChatService({ user: { update } } as never, "current-user");

    await expect(service.updateMyProfile({ username: "takeover" })).rejects.toMatchObject({ status: 422 });
    await expect(service.updateMyProfile({ displayName: "   " })).rejects.toMatchObject({ status: 422 });
    await expect(service.updateMyProfile({ bio: "x".repeat(501) })).rejects.toMatchObject({ status: 422 });
    expect(update).not.toHaveBeenCalled();
  });
});


describe("ChatService realtime message payloads", () => {
  it("returns the complete committed message with sender and receipts", async () => {
    const created = {
      id: "message-1",
      conversationId: "conversation-id",
      senderId: "current-user",
      kind: "TEXT",
      text: "Hello",
      createdAt: new Date("2026-12-16T04:00:00.000Z"),
    };
    const fullMessage = {
      ...created,
      sender: { id: "current-user", username: "alice", displayName: "Alice", sallamGoNumber: "+999123456789", avatarKey: null },
      replyTo: null,
      attachments: [],
      receipts: [{ userId: "peer-user", status: "SENT", deliveredAt: null, readAt: null }],
    };
    const createMessage = vi.fn().mockResolvedValue(fullMessage);
    const tx = {
      message: { create: createMessage },
      conversation: { update: vi.fn().mockResolvedValue({}) },
    };
    const db = {
      conversationMember: { findFirst: vi.fn().mockResolvedValue({ id: "membership", role: "MEMBER" }) },
      conversation: { findFirst: vi.fn().mockResolvedValue({ type: "GROUP", members: [{ userId: "peer-user" }] }) },
      userBlock: { findFirst: vi.fn().mockResolvedValue(null) },
      message: { findUnique: vi.fn().mockResolvedValue(null) },
      $transaction: vi.fn(async (callback: (value: typeof tx) => unknown) => callback(tx)),
    };
    const service = new ChatService(db as never, "current-user");

    await expect(service.sendMessage({
      conversationId: "conversation-id",
      clientMessageId: "client-message-123",
      text: "Hello",
      kind: "TEXT",
    })).resolves.toEqual({ ...fullMessage, duplicate: false });

    expect(createMessage).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        receipts: { create: [{ userId: "peer-user", status: "SENT" }] },
      }),
      include: expect.objectContaining({
        sender: expect.any(Object),
        receipts: expect.any(Object),
        attachments: expect.any(Object),
      }),
    }));
  });

  it("builds realtime message relations from trusted snapshots without relation readback queries", async () => {
    const created = {
      id: "message-fast",
      conversationId: "conversation-id",
      senderId: "current-user",
      clientMessageId: "client-message-fast",
      replyToId: null,
      kind: "TEXT",
      text: "Hello",
      ciphertext: null,
      encryptionVersion: null,
      editedAt: null,
      deletedAt: null,
      createdAt: new Date("2026-12-16T04:00:00.000Z"),
      updatedAt: new Date("2026-12-16T04:00:00.000Z"),
    };
    const sender = {
      id: "current-user",
      username: "alice",
      displayName: "Alice",
      sallamGoNumber: "+999123456789",
      avatarKey: null,
    };
    const createMessage = vi.fn().mockResolvedValue(created);
    const tx = {
      message: { create: createMessage },
      conversation: { update: vi.fn().mockResolvedValue({}) },
    };
    const db = {
      conversation: { findFirst: vi.fn().mockResolvedValue({ type: "GROUP", members: [{ userId: "peer-user" }] }) },
      userBlock: { findFirst: vi.fn().mockResolvedValue(null) },
      message: { findUnique: vi.fn().mockResolvedValue(null) },
      $transaction: vi.fn(async (callback: (value: typeof tx) => unknown) => callback(tx)),
    };
    const service = new ChatService(db as never, "current-user");

    const result = await service.sendMessage({
      conversationId: "conversation-id",
      clientMessageId: "client-message-fast",
      text: "Hello",
      kind: "TEXT",
    }, { sender });

    expect(result).toEqual({
      ...created,
      sender,
      replyTo: null,
      attachments: [],
      receipts: [{ userId: "peer-user", status: "SENT", deliveredAt: null, readAt: null }],
      duplicate: false,
    });
    const createArgs = createMessage.mock.calls[0]![0];
    expect(createArgs).toHaveProperty("select.id", true);
    expect(createArgs).not.toHaveProperty("include");
  });

  it("returns the persisted receipt snapshot when a conversation is marked read", async () => {
    const receiptUpdates = [{
      id: "message-1",
      senderId: "sender-user",
      receipts: [{ userId: "current-user", status: "READ", deliveredAt: new Date("2026-12-16T04:00:00.000Z"), readAt: new Date("2026-12-16T04:00:00.000Z") }],
    }];
    const db = {
      conversationMember: {
        findFirst: vi.fn().mockResolvedValue({ id: "membership", role: "MEMBER" }),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      messageReceipt: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      message: { findMany: vi.fn().mockResolvedValue(receiptUpdates) },
      $transaction: vi.fn().mockResolvedValue([]),
    };
    const service = new ChatService(db as never, "current-user");

    await expect(service.markRead({ conversationId: "conversation-id" })).resolves.toEqual({
      conversationId: "conversation-id",
      readAt: expect.any(String),
      receiptUpdates: [{ messageId: "message-1", senderId: "sender-user", receipts: receiptUpdates[0]!.receipts }],
    });
  });
});


describe("ChatService bot group isolation", () => {
  it("does not allow a bot principal to be invited when creating a human group", async () => {
    const findMany = vi.fn().mockResolvedValue([]);
    const service = new ChatService({ user: { findMany } } as never, "human-user");
    await expect(service.createGroup({
      title: "Team",
      memberIds: ["00000000-0000-4000-8000-000000000001"],
    })).rejects.toMatchObject({ status: 422 });
    expect(findMany).toHaveBeenCalledWith({
      where: {
        id: { in: ["00000000-0000-4000-8000-000000000001"] },
        isActive: true,
        isBot: false,
      },
      select: { id: true },
    });
  });

  it("does not allow adding a bot principal to an existing human group", async () => {
    const memberFindFirst = vi.fn().mockResolvedValue({ role: "OWNER" });
    const userFindFirst = vi.fn().mockResolvedValue(null);
    const service = new ChatService({
      conversationMember: { findFirst: memberFindFirst },
      conversation: { findFirst: vi.fn().mockResolvedValue({ id: "00000000-0000-4000-8000-000000000002" }) },
      user: { findFirst: userFindFirst },
    } as never, "human-user");
    await expect(service.addGroupMember(
      "00000000-0000-4000-8000-000000000002",
      "00000000-0000-4000-8000-000000000001",
    )).rejects.toMatchObject({ status: 404 });
    expect(userFindFirst).toHaveBeenCalledWith({
      where: { id: "00000000-0000-4000-8000-000000000001", isActive: true, isBot: false },
      select: { id: true, displayName: true },
    });
  });
});

describe("ChatService group bot membership", () => {
  const conversationId = "10000000-0000-4000-8000-000000000001";
  const botId = "20000000-0000-4000-8000-000000000002";
  const runtimeUserId = "30000000-0000-4000-8000-000000000003";

  function makeDb(role: "OWNER" | "ADMIN" | "MEMBER" = "ADMIN", existing: { leftAt: Date | null } | null = null) {
    const upsert = vi.fn().mockResolvedValue({});
    const createMessage = vi.fn().mockResolvedValue({
      id: "system-message", conversationId, senderId: "admin-user", kind: "SYSTEM",
      text: "added bot", createdAt: new Date(),
    });
    const db = {
      conversationMember: {
        findFirst: vi.fn().mockResolvedValue({ role }),
        findUnique: vi.fn().mockResolvedValue(existing),
        upsert,
        findMany: vi.fn().mockResolvedValue([{ userId: "admin-user" }, { userId: runtimeUserId }]),
      },
      conversation: {
        findFirst: vi.fn().mockResolvedValue({ id: conversationId }),
        update: vi.fn().mockResolvedValue({}),
      },
      bot: {
        findFirst: vi.fn().mockResolvedValue({
          id: botId, username: "helper_bot", displayName: "Helper", runtimeUserId,
        }),
      },
      user: {
        findFirst: vi.fn().mockResolvedValue({ id: runtimeUserId, displayName: "Helper" }),
        findUnique: vi.fn().mockResolvedValue({ displayName: "Admin" }),
      },
      message: { create: createMessage },
    };
    return { db, upsert, createMessage };
  }

  it("allows a group admin to add an active bot as a member", async () => {
    const { db, upsert } = makeDb();
    const result = await new ChatService(db as never, "admin-user").addGroupBot(conversationId, botId);
    expect(result).toMatchObject({ conversationId, addedBotId: botId, runtimeUserId });
    expect(upsert).toHaveBeenCalledWith({
      where: { conversationId_userId: { conversationId, userId: runtimeUserId } },
      create: { conversationId, userId: runtimeUserId, role: "MEMBER" },
      update: { leftAt: null, joinedAt: expect.any(Date), role: "MEMBER" },
    });
  });

  it("rejects ordinary group members from adding bots", async () => {
    const { db, upsert } = makeDb("MEMBER");
    await expect(new ChatService(db as never, "member-user").addGroupBot(conversationId, botId))
      .rejects.toMatchObject({ status: 403 });
    expect(upsert).not.toHaveBeenCalled();
  });

  it("rejects adding the same active bot twice", async () => {
    const { db, upsert } = makeDb("ADMIN", { leftAt: null });
    await expect(new ChatService(db as never, "admin-user").addGroupBot(conversationId, botId))
      .rejects.toMatchObject({ status: 409 });
    expect(upsert).not.toHaveBeenCalled();
  });

  it("rejects inactive or unknown bots", async () => {
    const { db, upsert } = makeDb();
    db.bot.findFirst.mockResolvedValue(null);
    await expect(new ChatService(db as never, "admin-user").addGroupBot(conversationId, botId))
      .rejects.toMatchObject({ status: 404 });
    expect(upsert).not.toHaveBeenCalled();
  });
});


describe("ChatService bot group isolation", () => {
  it("rejects adding a bot to an E2EE group before creating membership", async () => {
    const botFindFirst = vi.fn();
    const memberUpsert = vi.fn();
    const conversationFindFirst = vi.fn()
      .mockResolvedValueOnce({ id: "e2ee-group" })
      .mockResolvedValueOnce({ encryptionMode: "E2EE" });
    const service = new ChatService({
      conversationMember: {
        findFirst: vi.fn().mockResolvedValue({ id: "admin-membership", role: "ADMIN" }),
        findUnique: vi.fn(),
        upsert: memberUpsert,
      },
      conversation: { findFirst: conversationFindFirst },
      bot: { findFirst: botFindFirst },
    } as never, "group-admin");

    await expect(service.addGroupBot(
      "e2ee-group",
      "7e9b2df7-81d1-4c36-9e8f-a6a1c0d3e2f4",
    )).rejects.toMatchObject({ status: 409 });

    expect(botFindFirst).not.toHaveBeenCalled();
    expect(memberUpsert).not.toHaveBeenCalled();
  });
});


describe("ChatService bot ownership isolation", () => {
  it("does not allow transferring group ownership to a bot principal", async () => {
    const findFirst = vi.fn()
      .mockResolvedValueOnce({ id: "owner-membership", role: "OWNER" })
      .mockResolvedValueOnce({ id: "bot-membership", user: { isBot: true } });
    const transaction = vi.fn();
    const db = {
      conversationMember: { findFirst },
      conversation: { findFirst: vi.fn().mockResolvedValue({ id: "group-id" }) },
      $transaction: transaction,
    };
    await expect(new ChatService(db as never, "human-owner").transferGroupOwnership(
      "group-id",
      "00000000-0000-4000-8000-000000000003",
    )).rejects.toMatchObject({ status: 403 });
    expect(transaction).not.toHaveBeenCalled();
  });
});


describe("ChatService conversation bot identity", () => {
  it("returns public bot usernames and isBot flags without exposing runtimeBot", async () => {
    const now = new Date("2027-01-01T10:00:00.000Z");
    const findMany = vi.fn().mockResolvedValue([{
      e2eeAcceptedAt: null,
      conversation: {
        id: "group-id",
        type: "GROUP",
        title: "Team",
        description: null,
        avatarKey: null,
        createdAt: now,
        lastMessageAt: null,
        disappearAfterSeconds: null,
        encryptionMode: "PLAINTEXT",
        pinnedMessageId: null,
        pinnedMessage: null,
        members: [
          {
            userId: "human-user",
            e2eeAcceptedAt: null,
            user: {
              id: "human-user", username: "alice", displayName: "Alice",
              sallamGoNumber: "+999123456789", avatarKey: null, showOnlineTo: "EVERYONE",
              isBot: false, runtimeBot: null, devices: [], contacts: [], blocksMade: [], blocksReceived: [],
            },
          },
          {
            userId: "bot-runtime-user",
            e2eeAcceptedAt: null,
            user: {
              id: "bot-runtime-user", username: "bot_00000000-0000-4000-8000-000000000001",
              displayName: "Test Bot", sallamGoNumber: "+999000000001", avatarKey: null,
              showOnlineTo: "EVERYONE", isBot: true, runtimeBot: { username: "test_bot" },
              devices: [], contacts: [], blocksMade: [], blocksReceived: [],
            },
          },
        ],
        typingStates: [],
        messages: [],
      },
    }]);
    const service = new ChatService({ conversationMember: { findMany } } as never, "human-user");

    const result = await service.listConversations();
    const members = result[0]!.members as Array<Record<string, unknown>>;
    const human = members.find((member) => member.id === "human-user")!;
    const bot = members.find((member) => member.id === "bot-runtime-user")!;

    expect(human).toMatchObject({ username: "alice", isBot: false });
    expect(bot).toMatchObject({ username: "test_bot", isBot: true });
    expect(bot).not.toHaveProperty("runtimeBot");
    expect(findMany.mock.calls[0]![0].select.conversation.select.members.select.user.select)
      .toMatchObject({ isBot: true, runtimeBot: { select: { username: true } } });
  });
});
