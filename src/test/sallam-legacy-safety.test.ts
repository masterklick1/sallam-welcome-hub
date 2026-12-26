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

  it("rejects bot requests before reaching fetch", () => {
    const source = readFileSync("sallam/src/lib/bot-api.ts", "utf8");
    const transformed = protectLegacySource(source, "/sallam/src/lib/bot-api.ts");
    const body = transformed.split("function buildHeaders(ownerUserId: string): HeadersInit {")[1]?.split("async function unwrap")[0];
    const fetch = vi.fn();
    const headers = new Function(`return function(ownerUserId) {${body}`)();
    expect(() => fetch("unused", { headers: headers("test") })).toThrow("ещё не подключён");
    expect(fetch).not.toHaveBeenCalled();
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