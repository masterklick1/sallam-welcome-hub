import { describe, expect, it, vi } from "vitest";
import { createDatabaseCache, type DatabaseEnv } from "./database";

describe("createDatabaseCache", () => {
  it("reuses one client for repeated requests with the same database URL", () => {
    const factory = vi.fn((env: DatabaseEnv) => ({ url: env.DATABASE_URL }));
    const getClient = createDatabaseCache(factory);

    const first = getClient({ DATABASE_URL: "postgres://sallam" });
    const second = getClient({ DATABASE_URL: "postgres://sallam" });

    expect(second).toBe(first);
    expect(factory).toHaveBeenCalledTimes(1);
  });

  it("creates a separate client when the database URL changes", () => {
    const factory = vi.fn((env: DatabaseEnv) => ({ url: env.DATABASE_URL }));
    const getClient = createDatabaseCache(factory);

    const first = getClient({ DATABASE_URL: "postgres://sallam-a" });
    const second = getClient({ DATABASE_URL: "postgres://sallam-b" });

    expect(second).not.toBe(first);
    expect(factory).toHaveBeenCalledTimes(2);
  });

  it("does not cache a failed client construction", () => {
    const factory = vi.fn()
      .mockImplementationOnce(() => { throw new Error("construction failed"); })
      .mockImplementationOnce((env: DatabaseEnv) => ({ url: env.DATABASE_URL }));
    const getClient = createDatabaseCache(factory);

    expect(() => getClient({ DATABASE_URL: "postgres://sallam" })).toThrow("construction failed");
    expect(getClient({ DATABASE_URL: "postgres://sallam" })).toEqual({ url: "postgres://sallam" });
    expect(factory).toHaveBeenCalledTimes(2);
  });

  it("rejects a missing database URL", () => {
    const factory = vi.fn();
    const getClient = createDatabaseCache(factory);
    expect(() => getClient({})).toThrow("DATABASE_URL is not configured.");
    expect(factory).not.toHaveBeenCalled();
  });
});
