import { describe, expect, it } from "vitest";
import { createDatabase } from "./database";

describe("createDatabase", () => {
  it("reuses the Prisma client for repeated requests in the same Worker isolate", () => {
    const env = { DATABASE_URL: "postgresql://sallam:test@localhost:5432/sallam" };

    const first = createDatabase(env);
    const second = createDatabase(env);

    expect(second).toBe(first);
  });

  it("keeps clients isolated when different database URLs are supplied", () => {
    const first = createDatabase({ DATABASE_URL: "postgresql://sallam:test@localhost:5432/sallam-a" });
    const second = createDatabase({ DATABASE_URL: "postgresql://sallam:test@localhost:5432/sallam-b" });

    expect(second).not.toBe(first);
  });
});
