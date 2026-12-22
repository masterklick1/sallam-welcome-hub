import { describe, expect, it } from "vitest";
// @ts-expect-error plain script without type declarations
import { compareSnapshots, describeUrlProblem, findRecoverableFailedMigrations, normalizeUrl } from "../../scripts/apply-database-changes.mjs";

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

  it("recovers only incomplete failed migrations that exist in the current checkout", () => {
    const rows = [
      { migration_name: "20261222000200_e2ee_device_relay", started_at: new Date(), finished_at: null, rolled_back_at: null },
      { migration_name: "already_applied", started_at: new Date(), finished_at: new Date(), rolled_back_at: null },
      { migration_name: "already_rolled_back", started_at: new Date(), finished_at: null, rolled_back_at: new Date() },
      { migration_name: "unknown_migration", started_at: new Date(), finished_at: null, rolled_back_at: null },
    ];
    expect(findRecoverableFailedMigrations(rows, ["20261222000200_e2ee_device_relay"]))
      .toEqual(["20261222000200_e2ee_device_relay"]);
  });

  it("reports vanished tables and tables that lost rows, and ignores new tables and growth", () => {
    expect(compareSnapshots({ User: 2, Message: 10 }, { User: 2, Message: 12, MessageReaction: 0 }))
      .toEqual({ missing: [], smaller: [] });
    expect(compareSnapshots({ User: 2, Message: 10, Session: 3 }, { User: 1, Message: 10 }))
      .toEqual({ missing: ["Session"], smaller: ["User"] });
  });
});
