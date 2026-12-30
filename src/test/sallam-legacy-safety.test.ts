import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { protectLegacySource } from "../../scripts/sallam-adapter";

describe("SALLAM legacy isolation", () => {
  it("rejects SDK access before constructing or connecting Tinode", () => {
    const source = readFileSync("sallam/src/lib/tinode-client.ts", "utf8");
    const transformed = protectLegacySource(source, "/sallam/src/lib/tinode-client.ts");
    const body = transformed.split("export function getTinode(): Tinode {")[1]?.split("// Build avatar")[0];
    expect(body).toBeDefined();
    const Tinode = vi.fn();
    const get = new Function("Tinode", `let _tinode = null; return function() {${body}`)(Tinode);
    expect(() => get()).toThrow("Старый сервер отключён");
    expect(Tinode).not.toHaveBeenCalled();
    expect(transformed).not.toContain("const HOST = (import.meta.env");
    expect(transformed).toContain("const API_KEY = ''");
  });

  it("uses the SALLAM Bot API session and refresh without legacy access", async () => {
    const source = readFileSync("sallam/src/lib/bot-api.ts", "utf8");
    const fetch = vi.fn();
    const readSallamSession = vi.fn();
    const refreshSallamSession = vi.fn();
    const api = {
      API_BASE: "https://sallam-api.invalid",
      readSallamSession,
      refreshSallamSession,
    };
    vi.stubGlobal("fetch", fetch);
    try {
      // Execute the real client source without importing its browser-only alias tree.
      const { transpileModule, ModuleKind, ScriptTarget } = await import("typescript");
      const compiled = transpileModule(source, {
        compilerOptions: { module: ModuleKind.CommonJS, target: ScriptTarget.ES2020 },
      }).outputText;
      const client = {} as { listBots: () => Promise<unknown> };
      new Function("require", "exports", compiled)((path: string) => {
        expect(path).toBe("@/lib/sallam-api");
        return api;
      }, client);
      const { listBots } = client;
      expect(source).not.toMatch(/getTinode|tinode-client|buildHeaders|ещё не подключён/);

      readSallamSession.mockReturnValue(null);
      await expect(listBots()).rejects.toThrow("Сессия SALLAM недоступна");
      expect(fetch).not.toHaveBeenCalled();

      readSallamSession.mockReturnValue({ accessToken: "test-access", refreshToken: "test-refresh" });
      const success = () => ({ ok: true, status: 200, json: async () => ({ success: true, data: [], error: null }) });
      fetch.mockResolvedValueOnce(success());
      await expect(listBots()).resolves.toEqual([]);
      expect(fetch).toHaveBeenNthCalledWith(1, "https://sallam-api.invalid/api/v1/bots", {
        method: "GET", headers: { authorization: "Bearer test-access" },
      });
      expect(refreshSallamSession).not.toHaveBeenCalled();

      fetch.mockResolvedValueOnce({ ok: false, status: 401 }).mockResolvedValueOnce(success());
      refreshSallamSession.mockResolvedValueOnce({ accessToken: "test-renewed" });
      await expect(listBots()).resolves.toEqual([]);
      expect(refreshSallamSession).toHaveBeenCalledExactlyOnceWith("test-refresh");
      expect(fetch).toHaveBeenCalledTimes(3);
      expect(fetch).toHaveBeenNthCalledWith(3, "https://sallam-api.invalid/api/v1/bots", {
        method: "GET", headers: { authorization: "Bearer test-renewed" },
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("blocks the legacy registration availability request", () => {
    const source = readFileSync("sallam/src/lib/email-auth.ts", "utf8");
    const transformed = protectLegacySource(source, "/sallam/src/lib/email-auth.ts");
    const body = transformed.split("const url = '/v1/check-availability'")[1]?.split("if (!response.ok)")[0];
    const fetch = vi.fn();
    const check = new Function("fetch", `return async function() {${body} } catch (error) { throw error; } }`)(fetch);
    return expect(check()).rejects.toThrow("ещё не подключён").then(() => expect(fetch).not.toHaveBeenCalled());
  });
  it("never deletes a message after the server has acknowledged it", () => {
    const source = readFileSync("sallam/src/store/chatStore.ts", "utf8");
    expect(source).toContain("serverAcceptedMessage = true");
    expect(source).toContain("if (sentMessageId && !serverAcceptedMessage)");
    expect(source).toContain("serverAcceptedMessage && sentMessageId");
  });

});