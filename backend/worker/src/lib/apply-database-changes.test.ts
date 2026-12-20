import { describe, expect, it } from "vitest";
// @ts-expect-error plain script without type declarations
import { compareSnapshots, describeUrlProblem, normalizeUrl } from "../../scripts/apply-database-changes.mjs";

describe("apply-database-changes", () => {
  it("cleans a pasted address: name, quotes and spaces are removed", () => {
    expect(normalizeUrl('  DATABASE_URL="postgres://u:p@db.prisma.io:5432/postgres?sslmode=require"\n'))
      .toBe("postgres://u:p@db.prisma.io:5432/postgres?sslmode=require");
    expect(normalizeUrl("postgresql://u:p@h/db")).toBe("postgresql://u:p@h/db");
  });

  it("accepts only a direct postgres address and never echoes the value", () => {
    expect(describeUrlProblem("postgres://u:p@h/db")).toBeNull();
    expect(describeUrlProblem("")).toMatch(/empty/);
    expect(describeUrlProblem("prisma+postgres://accelerate.prisma-data.net/?api_key=SECRETKEY")).toMatch(/direct address/);
    const other = describeUrlProblem("SECRETKEY-not-a-url");
    expect(other).toMatch(/19 characters/);
    expect(other).not.toMatch(/SECRETKEY/);
  });

  it("reports vanished tables and tables that lost rows, and ignores new tables and growth", () => {
    expect(compareSnapshots({ User: 2, Message: 10 }, { User: 2, Message: 12, MessageReaction: 0 }))
      .toEqual({ missing: [], smaller: [] });
    expect(compareSnapshots({ User: 2, Message: 10, Session: 3 }, { User: 1, Message: 10 }))
      .toEqual({ missing: ["Session"], smaller: ["User"] });
  });
});
