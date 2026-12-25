import { describe, expect, it, vi } from "vitest";
import { ChatService } from "./chat-service";
import { AccountSecurityService } from "./account-security-service";
import { AuthService } from "./auth-service";
import { hashPassword, verifyPassword } from "./auth-crypto";
import { PrivacyService, canSeeOnline, purgeExpiredMessages } from "./privacy-service";

const ME = "00000000-0000-4000-8000-0000000000a1";
const PEER = "00000000-0000-4000-8000-0000000000b1";
const CHAT = "00000000-0000-4000-8000-0000000000d1";

describe("who sees online", () => {
  const base = { viewerShowOnlineTo: "EVERYONE", ownerShowOnlineTo: "EVERYONE", ownerHasViewerInContacts: false, blockedEitherWay: false } as const;
  it("everyone: visible", () => expect(canSeeOnline(base)).toBe(true));
  it("nobody: hidden even from contacts", () =>
    expect(canSeeOnline({ ...base, ownerShowOnlineTo: "NOBODY", ownerHasViewerInContacts: true })).toBe(false));
  it("contacts: visible only to the owner's contacts", () => {
    expect(canSeeOnline({ ...base, ownerShowOnlineTo: "CONTACTS" })).toBe(false);
    expect(canSeeOnline({ ...base, ownerShowOnlineTo: "CONTACTS", ownerHasViewerInContacts: true })).toBe(true);
  });
  it("a block hides it in both directions", () => expect(canSeeOnline({ ...base, blockedEitherWay: true })).toBe(false));
  it("someone who hides their own state does not see others", () =>
    expect(canSeeOnline({ ...base, viewerShowOnlineTo: "NOBODY" })).toBe(false));

  it("the chat list hides online and last seen of a person who chose nobody", async () => {
    const lastActiveAt = new Date();
    const member = (id: string, showOnlineTo: string) => ({ user: {
      id, username: id, displayName: id, sallamGoNumber: "+999", avatarKey: null, showOnlineTo,
      devices: [{ lastActiveAt }], contacts: [], blocksMade: [], blocksReceived: [],
    } });
    const db = { conversationMember: { findMany: vi.fn().mockResolvedValue([{ conversation: {
      id: CHAT, type: "DIRECT", title: null, avatarKey: null, createdAt: new Date(), lastMessageAt: null, disappearAfterSeconds: null,
      members: [member(ME, "EVERYONE"), member(PEER, "NOBODY")], typingStates: [], messages: [],
    } }]) } };
    const [chat] = await new ChatService(db as never, ME).listConversations();
    const peer = chat!.members.find((item) => item.id === PEER)!;
    expect(peer).toMatchObject({ online: false, lastSeenAt: null, presenceHidden: true });
    expect(chat!.members.find((item) => item.id === ME)).toMatchObject({ online: true, presenceHidden: false });
  });
  it("does not allow a human to block a system bot as a person", async () => {
    const findFirst = vi.fn().mockResolvedValue(null);
    const service = new PrivacyService({ user: { findFirst } } as never, ME);
    await expect(service.block({ userId: PEER })).rejects.toMatchObject({ status: 404 });
    expect(findFirst).toHaveBeenCalledWith({
      where: { id: PEER, isBot: false }, select: { id: true },
    });
  });
});

describe("who can write first", () => {
  const dbFor = (target: Record<string, unknown>, existing: unknown = null) => {
    const tx = {
      $queryRaw: vi.fn().mockResolvedValue([]),
      conversation: { findFirst: vi.fn().mockResolvedValue(existing), create: vi.fn().mockResolvedValue({ id: CHAT }) },
    };
    return {
      user: { findFirst: vi.fn().mockResolvedValue({ id: PEER, ...target }) },
      userBlock: { findFirst: vi.fn().mockResolvedValue(null) },
      $transaction: vi.fn(async (run: (client: typeof tx) => unknown) => run(tx)),
    };
  };
  it("nobody: a new chat is refused", async () => {
    await expect(new ChatService(dbFor({ messagesFrom: "NOBODY", contacts: [] }) as never, ME).createDirectConversation({ userId: PEER }))
      .rejects.toMatchObject({ status: 403, code: "PRIVACY_RESTRICTED" });
  });
  it("contacts: refused for a stranger, allowed for a contact", async () => {
    await expect(new ChatService(dbFor({ messagesFrom: "CONTACTS", contacts: [] }) as never, ME).createDirectConversation({ userId: PEER }))
      .rejects.toMatchObject({ code: "PRIVACY_RESTRICTED" });
    await expect(new ChatService(dbFor({ messagesFrom: "CONTACTS", contacts: [{ id: "c" }] }) as never, ME).createDirectConversation({ userId: PEER }))
      .resolves.toEqual({ id: CHAT, created: true });
  });
  it("an existing chat stays open whatever the setting", async () => {
    await expect(new ChatService(dbFor({ messagesFrom: "NOBODY", contacts: [] }, { id: CHAT }) as never, ME).createDirectConversation({ userId: PEER }))
      .resolves.toEqual({ id: CHAT, created: false });
  });
});

describe("privacy settings and disappearing messages", () => {
  it("accepts only everyone, contacts or nobody", async () => {
    const update = vi.fn().mockResolvedValue({ showOnlineTo: "CONTACTS", messagesFrom: "EVERYONE" });
    const service = new PrivacyService({ user: { update } } as never, ME);
    await expect(service.updateSettings({ showOnlineTo: "FRIENDS" })).rejects.toMatchObject({ status: 422 });
    await expect(service.updateSettings({ isActive: false })).rejects.toMatchObject({ status: 422 });
    await expect(service.updateSettings({ showOnlineTo: "CONTACTS" })).resolves.toEqual({ showOnlineTo: "CONTACTS", messagesFrom: "EVERYONE" });
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ where: { id: ME }, data: { showOnlineTo: "CONTACTS" } }));
  });

  it("allows a timer of off, 24 hours or 7 days only, and only for a member", async () => {
    const update = vi.fn().mockResolvedValue({});
    const findFirst = vi.fn().mockResolvedValue({ type: "DIRECT", members: [{ userId: ME, role: "OWNER" }, { userId: PEER, role: "MEMBER" }] });
    const service = new PrivacyService({ conversation: { findFirst, update } } as never, ME);
    await expect(service.setDisappearing(CHAT, { disappearAfterSeconds: 60 })).rejects.toMatchObject({ status: 422 });
    for (const seconds of [86_400, 604_800, null]) {
      await expect(service.setDisappearing(CHAT, { disappearAfterSeconds: seconds }))
        .resolves.toEqual({ conversationId: CHAT, disappearAfterSeconds: seconds, memberIds: [ME, PEER] });
    }
    findFirst.mockResolvedValue(null);
    await expect(service.setDisappearing(CHAT, { disappearAfterSeconds: null })).rejects.toMatchObject({ status: 404 });
  });

  it("erases expired messages together with their files", async () => {
    const now = new Date("2026-12-21T00:00:00Z");
    const deleteMany = vi.fn().mockResolvedValue({ count: 2 });
    const db = { attachment: { findMany: vi.fn().mockResolvedValue([]) }, message: {
      findMany: vi.fn().mockResolvedValue([{ id: "m1", attachments: [{ storageKey: "k1" }] }, { id: "m2", attachments: [] }]),
      deleteMany,
    } };
    const bucket = { delete: vi.fn().mockResolvedValue(undefined) };
    await expect(purgeExpiredMessages(db as never, bucket, now)).resolves.toEqual({ deleted: 2 });
    expect(db.message.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { expiresAt: { lte: now } } }));
    expect(bucket.delete).toHaveBeenCalledWith(["k1"]);
    expect(deleteMany).toHaveBeenCalledWith({ where: { id: { in: ["m1", "m2"] }, expiresAt: { lte: now } } });
  });

  it.each(["original", "forward"])("keeps shared files when the %s expires", async (expiredId) => {
    const db = {
      message: {
        findMany: vi.fn().mockResolvedValue([{ id: expiredId, attachments: [{ storageKey: "shared" }, { storageKey: "private" }] }]),
        deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      attachment: { findMany: vi.fn().mockResolvedValue([{ storageKey: "shared" }]) },
    };
    const bucket = { delete: vi.fn().mockResolvedValue(undefined) };
    await expect(purgeExpiredMessages(db as never, bucket)).resolves.toEqual({ deleted: 1 });
    expect(db.attachment.findMany).toHaveBeenCalledWith({
      where: { storageKey: { in: ["shared", "private"] }, messageId: { notIn: [expiredId] } },
      select: { storageKey: true }, distinct: ["storageKey"],
    });
    expect(bucket.delete).toHaveBeenCalledWith(["private"]);
  });

  it("deletes a shared object once when its last references expire in the same batch", async () => {
    const db = {
      message: {
        findMany: vi.fn().mockResolvedValue([
          { id: "original", attachments: [{ storageKey: "shared" }] },
          { id: "forward", attachments: [{ storageKey: "shared" }] },
        ]),
        deleteMany: vi.fn().mockResolvedValue({ count: 2 }),
      },
      attachment: { findMany: vi.fn().mockResolvedValue([]) },
    };
    const bucket = { delete: vi.fn().mockResolvedValue(undefined) };
    await expect(purgeExpiredMessages(db as never, bucket)).resolves.toEqual({ deleted: 2 });
    expect(bucket.delete).toHaveBeenCalledExactlyOnceWith(["shared"]);
  });

  it("does not erase a shared object still referenced outside the purge batch", async () => {
    const db = {
      message: {
        findMany: vi.fn().mockResolvedValue([{ id: "expired", attachments: [{ storageKey: "shared" }] }]),
        deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      attachment: { findMany: vi.fn().mockResolvedValue([{ storageKey: "shared" }]) },
    };
    const bucket = { delete: vi.fn() };
    await purgeExpiredMessages(db as never, bucket);
    expect(bucket.delete).not.toHaveBeenCalled();
    expect(db.message.deleteMany).toHaveBeenCalledOnce();
  });

  it("never returns an expired message in the chat history", async () => {
    const findMany = vi.fn().mockResolvedValue([]);
    const db = {
      conversationMember: { findFirst: vi.fn().mockResolvedValue({ id: "m", role: "MEMBER" }) },
      messageReceipt: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
      message: { findMany },
    };
    await new ChatService(db as never, ME).listMessages(CHAT);
    expect(findMany.mock.calls[0]![0].where).toMatchObject({ OR: [{ expiresAt: null }, { expiresAt: { gt: expect.any(Date) } }] });
  });
});

describe("account protection", () => {
  const SESSION = "00000000-0000-4000-8000-0000000000a2";
  it("ends every session except the current one and releases other device slots", async () => {
    const currentDeviceId = "00000000-0000-4000-8000-0000000000a3";
    const updateMany = vi.fn().mockResolvedValue({ count: 3 });
    const service = new AccountSecurityService({
      $transaction: vi.fn(async (callback: (tx: unknown) => Promise<unknown>) => callback({
        $queryRawUnsafe: vi.fn().mockResolvedValue([]),
        session: {
          findFirst: vi.fn().mockResolvedValue({ deviceId: currentDeviceId }),
          updateMany,
        },
        device: {
          findMany: vi.fn().mockResolvedValue([]),
          findFirst: vi.fn().mockResolvedValue({ protocolDeviceId: 1 }),
          updateMany: vi.fn(),
        },
        deviceKeyBundle: { deleteMany: vi.fn() },
        deviceOneTimePreKey: { deleteMany: vi.fn() },
      })),
    } as never, ME, SESSION);
    await expect(service.revokeOtherSessions()).resolves.toEqual({ revokedSessions: 3 });
    expect(updateMany).toHaveBeenCalledWith({
      where: { userId: ME, revokedAt: null, id: { not: SESSION } }, data: { revokedAt: expect.any(Date) },
    });
  });

  it("changes the password only with the correct current one and signs out other devices", async () => {
    const passwordHash = await hashPassword("OldPassword1");
    const userUpdate = vi.fn((args: unknown) => args);
    const sessionUpdate = vi.fn((args: unknown) => args);
    const db = {
      user: { findFirst: vi.fn().mockResolvedValue({ passwordHash }), update: userUpdate },
      session: { updateMany: sessionUpdate },
      $transaction: vi.fn().mockResolvedValue([{}, { count: 2 }]),
    };
    const service = new AccountSecurityService(db as never, ME, SESSION);
    await expect(service.changePassword({ currentPassword: "wrong-one", newPassword: "NewPassword1" }))
      .rejects.toMatchObject({ status: 403, code: "WRONG_PASSWORD" });
    await expect(service.changePassword({ currentPassword: "OldPassword1", newPassword: "short" }))
      .rejects.toMatchObject({ status: 422 });
    expect(userUpdate).not.toHaveBeenCalled();

    await expect(service.changePassword({ currentPassword: "OldPassword1", newPassword: "NewPassword1" }))
      .resolves.toEqual({ passwordUpdated: true, revokedSessions: 2 });
    const stored = (userUpdate.mock.calls[0]![0] as { data: { passwordHash: string } }).data.passwordHash;
    await expect(verifyPassword("NewPassword1", stored)).resolves.toBe(true);
    expect(sessionUpdate).toHaveBeenCalledWith({
      where: { userId: ME, revokedAt: null, id: { not: SESSION } }, data: { revokedAt: expect.any(Date) },
    });
  }, 30_000);

  it("reports a sign-in from a new device only when the account already has devices", async () => {
    const passwordHash = await hashPassword("Password123");
    const login = async (known: boolean, deviceCount: number) => {
      const db = {
        user: { findFirst: vi.fn().mockResolvedValue({ id: ME, email: "a@example.com", passwordHash, isActive: true, emailVerifiedAt: new Date(), phoneVerifiedAt: null }) },
        device: {
          findUnique: vi.fn().mockResolvedValue(known ? { id: "d" } : null),
          count: vi.fn().mockResolvedValue(deviceCount),
          upsert: vi.fn().mockResolvedValue({ id: "d" }),
        },
        session: { create: vi.fn().mockResolvedValue({ id: SESSION }) },
      };
      const result = await new AuthService(db as never, "s".repeat(40)).login({
        identifier: "a@example.com", password: "Password123",
        device: { platform: "WEB", installationId: "installation-1", name: "Chrome" },
      });
      return result.newDevice;
    };
    await expect(login(false, 1)).resolves.toEqual({ email: "a@example.com", deviceName: "Chrome" });
    await expect(login(true, 2)).resolves.toBeNull();
    // The very first device of a new account is not a warning.
    await expect(login(false, 0)).resolves.toBeNull();
  }, 30_000);
});
