import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

// Execute the actual store action with isolated state, without importing browser SDKs.
const source = readFileSync("sallam/src/store/chatStore.ts", "utf8");
const action = source.split("  setActiveChat: (id) => {")[1]!.split("\n  deleteChat:")[0]!.replace(/\n  },\s*$/, "");
function harness(ids: string[] = []) {
  const state = {
    sallamConversationIds: ids, activeChatId: null as string | null, view: "list",
    initFromSallam: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
    loadSallamMessages: vi.fn().mockResolvedValue(undefined),
  };
  const alert = vi.fn();
  const legacy = vi.fn(() => { throw new Error("Старый сервер отключён"); });
  const open = new Function("get", "set", "window", "t", "getTinode", `
    let chatOpenRequestSequence = 0;
    return function(id) {${action}};
  `)(() => state, (patch: object) => Object.assign(state, patch), { alert }, (key: string) => key, legacy) as (id: string) => void;
  return { state, open, alert, legacy };
}

describe("opening SALLAM conversations", () => {
  it("loads known chats immediately without refreshing the inbox", async () => {
    const h = harness(["chat"]);
    h.open("chat");
    expect(h.state.activeChatId).toBe("chat");
    expect(h.state.loadSallamMessages).toHaveBeenCalledWith("chat");
    expect(h.state.initFromSallam).not.toHaveBeenCalled();
    expect(h.legacy).not.toHaveBeenCalled();
  });

  it("waits for a cached chat to be recognized before opening and loading messages", async () => {
    const h = harness();
    let finish!: () => void;
    h.state.initFromSallam.mockImplementation(() => new Promise<void>((resolve) => { finish = resolve; }));
    h.open("cached");
    expect(h.state.view).toBe("list");
    expect(h.state.loadSallamMessages).not.toHaveBeenCalled();
    h.state.sallamConversationIds = ["cached"];
    finish();
    await vi.waitFor(() => expect(h.state.loadSallamMessages).toHaveBeenCalledWith("cached"));
    expect(h.state.activeChatId).toBe("cached");
    expect(h.legacy).not.toHaveBeenCalled();
  });

  it.each(["legacy-topic", "bot-topic"])("does not open unsupported %s or call the old server", async (id) => {
    const h = harness();
    h.open(id);
    await vi.waitFor(() => expect(h.alert).toHaveBeenCalledOnce());
    expect(h.state.view).toBe("list");
    expect(h.state.loadSallamMessages).not.toHaveBeenCalled();
    expect(h.legacy).not.toHaveBeenCalled();
  });

  it("handles inbox failure without switching to an empty chat", async () => {
    const h = harness();
    h.state.initFromSallam.mockRejectedValue(new Error("offline"));
    h.open("cached");
    await vi.waitFor(() => expect(h.alert).toHaveBeenCalledOnce());
    expect(h.state.view).toBe("list");
  });

  it("does not let a delayed cached-chat click replace a newer selection", async () => {
    const h = harness(["new"]);
    let finish!: () => void;
    h.state.initFromSallam.mockImplementation(() => new Promise<void>((resolve) => { finish = resolve; }));
    h.open("cached");
    h.open("new");
    h.state.sallamConversationIds.push("cached");
    finish();
    await Promise.resolve();
    expect(h.state.activeChatId).toBe("new");
    expect(h.state.loadSallamMessages).toHaveBeenCalledExactlyOnceWith("new");
  });
});
