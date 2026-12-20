import { describe, expect, it, vi } from "vitest";

// The imported client resolves "@/..." inside sallam/; the text helper is not under test here.
vi.mock("../../sallam/src/lib/i18n", () => ({ t: (key: string) => key }));


// The imported client has its own type check (tsconfig.sallam.json), so it is loaded by
// path at run time instead of being pulled into this project's type check.
type Reaction = { userId: string; emoji: string };
type Mapped = { reactions?: Reaction[] };
const adapterPath = "../../sallam/src/lib/sallam-chat-adapter";
const { mapSallamMessageToMessage } = (await import(/* @vite-ignore */ adapterPath)) as {
  mapSallamMessageToMessage: (message: Record<string, unknown>, currentUserId: string) => Mapped;
};

const base = {
  id: "m1", conversationId: "c1", senderId: "peer", kind: "TEXT", text: "hi",
  createdAt: "2026-12-20T10:00:00.000Z",
  sender: { id: "peer", username: "peer", displayName: "Peer" },
};

describe("SALLAM reactions", () => {
  it("shows my reaction as mine and the other person's as theirs", () => {
    const mapped = mapSallamMessageToMessage({ ...base, reactions: [{ userId: "me", emoji: "🔥" }, { userId: "peer", emoji: "👍" }] }, "me");
    expect(mapped.reactions?.map((r) => [r.userId, r.emoji])).toEqual([["usr_me", "🔥"], ["peer", "👍"]]);
  });

  it("leaves reactions untouched when the server event carries none, and clears them on a deleted message", () => {
    expect("reactions" in mapSallamMessageToMessage(base, "me")).toBe(false);
    const deleted = mapSallamMessageToMessage({ ...base, deletedAt: "2026-12-20T10:01:00.000Z", reactions: [{ userId: "peer", emoji: "👍" }] }, "me");
    expect(deleted.reactions).toEqual([]);
  });

  it("drops emoji outside the six the app offers", () => {
    expect(mapSallamMessageToMessage({ ...base, reactions: [{ userId: "peer", emoji: "💩" }] }, "me").reactions).toEqual([]);
  });
});
