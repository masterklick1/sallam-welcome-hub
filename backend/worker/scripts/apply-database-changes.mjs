// Applies pending Prisma migrations to the production SALLAM database during deploy.
// It never prints the connection string, records which tables and how many rows exist
// before and after, and stops the deploy if a table disappears or accounts go missing.
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import pg from "pg";

const SCHEMA = "../../prisma/schema.prisma";
const MIGRATIONS_DIR = fileURLToPath(new URL("../../../prisma/migrations", import.meta.url));

// Migrations that were applied by hand before deploys ran them. Each is marked as
// already applied only when the thing it creates is really in the database.
const BASELINE = {
  "20261215000100_sallam_go_number": { column: ["User", "sallamGoNumber"] },
  "20261215000200_registration_verification": { table: "VerificationChallenge" },
  "20261215000300_linked_devices_foundation": { table: "DeviceLinkChallenge" },
  "20261215000400_chat_presence_typing": { table: "TypingState" },
};

export function normalizeUrl(raw) {
  let value = String(raw ?? "").trim();
  value = value.replace(/^(export\s+)?[A-Za-z_][A-Za-z0-9_]*\s*=\s*/, "").trim();
  value = value.replace(/^["'`]+|["'`]+$/g, "").trim();
  return value;
}

export function findRecoverableFailedMigrations(rows, knownNames) {
  const known = new Set(knownNames);
  return rows
    .filter((row) => row.started_at && !row.finished_at && !row.rolled_back_at)
    .map((row) => row.migration_name)
    .filter((name) => known.has(name));
}

export function describeUrlProblem(value) {
  if (!value) return "the secret SALLAM_DATABASE_URL is empty.";
  if (/^postgres(ql)?:\/\//i.test(value)) return null;
  if (/^prisma(\+postgres)?:\/\//i.test(value)) {
    return "the secret holds a Prisma Accelerate address (prisma+postgres://). Database changes need the direct address that starts with postgres:// (Prisma Console → Database → Connect → direct connection).";
  }
  return `the secret is not a database address: it has ${value.length} characters and does not start with postgres:// . Paste only the address itself, without a name, quotes or spaces.`;
}

/** Tables that vanished and tables with fewer rows than before. */
export function compareSnapshots(before, after) {
  const missing = Object.keys(before).filter((table) => !(table in after));
  const smaller = Object.keys(before).filter((table) => table in after && after[table] < before[table]);
  return { missing, smaller };
}

async function withClient(url, work) {
  const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 15_000 });
  await client.connect();
  try { return await work(client); } finally { await client.end(); }
}

async function snapshot(client) {
  const tables = await client.query(
    "SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename",
  );
  const counts = {};
  for (const { tablename } of tables.rows) {
    const result = await client.query(`SELECT count(*)::bigint AS n FROM "${tablename.replace(/"/g, '""')}"`);
    counts[tablename] = Number(result.rows[0].n);
  }
  return counts;
}

async function appliedMigrations(client) {
  const exists = await client.query("SELECT to_regclass('public._prisma_migrations') AS t");
  if (!exists.rows[0].t) return null;
  const rows = await client.query(
    'SELECT migration_name FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL',
  );
  return rows.rows.map((row) => row.migration_name);
}

async function failedMigrations(client) {
  const exists = await client.query("SELECT to_regclass('public._prisma_migrations') AS t");
  if (!exists.rows[0].t) return [];
  const result = await client.query(
    'SELECT migration_name, started_at, finished_at, rolled_back_at FROM "_prisma_migrations" WHERE started_at IS NOT NULL AND finished_at IS NULL AND rolled_back_at IS NULL',
  );
  return result.rows;
}

async function markerExists(client, marker) {
  if (marker.table) {
    const result = await client.query("SELECT to_regclass($1) AS t", [`public."${marker.table}"`]);
    return Boolean(result.rows[0].t);
  }
  const result = await client.query(
    "SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 AND column_name = $2",
    marker.column,
  );
  return result.rowCount > 0;
}

function prisma(args, url) {
  const result = spawnSync("npx", ["prisma", ...args, "--schema", SCHEMA], {
    stdio: "inherit",
    env: { ...process.env, DATABASE_URL: url },
  });
  return result.status ?? 1;
}

function printCounts(title, counts) {
  console.log(`\n${title}`);
  for (const [table, rows] of Object.entries(counts)) console.log(`  ${table.padEnd(28)} ${rows}`);
}

async function main() {
  const url = normalizeUrl(process.env.SALLAM_DATABASE_URL);
  const problem = describeUrlProblem(url);
  if (problem) {
    console.log(`::error::Database changes were not applied: ${problem}`);
    process.exit(1);
  }

  const { before, toBaseline } = await withClient(url, async (client) => {
    const counts = await snapshot(client);
    const applied = await appliedMigrations(client);
    if (!("User" in counts) || !("Message" in counts)) {
      console.log("::error::Database changes were not applied: this database has no SALLAM tables, so the address points at a different database. Nothing was changed.");
      process.exit(1);
    }
    const pendingBaseline = [];
    {
      const folders = readdirSync(MIGRATIONS_DIR, { withFileTypes: true })
        .filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
      for (const name of folders) {
        const marker = BASELINE[name];
        if (!marker || applied?.includes(name)) continue;
        if (await markerExists(client, marker)) pendingBaseline.push(name);
      }
    }
    console.log(`Migration history table: ${applied ? `${applied.length} applied` : "not created yet"}`);
    return { before: counts, toBaseline: pendingBaseline };
  });
  printCounts("Before", before);

  for (const name of toBaseline) {
    console.log(`\nAlready in the database, recording as applied: ${name}`);
    if (prisma(["migrate", "resolve", "--applied", name], url) !== 0) process.exit(1);
  }

  // Prisma blocks all later migrations after a failed attempt. The E2EE migration
  // uses idempotent DDL (IF NOT EXISTS / duplicate_object handling), so mark only
  // known, locally present incomplete attempts as rolled back before retrying.
  const knownMigrationNames = readdirSync(MIGRATIONS_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  const failed = await withClient(url, failedMigrations);
  const recoverable = findRecoverableFailedMigrations(failed, knownMigrationNames);
  if (recoverable.length !== failed.length) {
    console.log("::error::A failed database migration is not present in this checkout. Refusing automatic recovery.");
    process.exit(1);
  }
  for (const name of recoverable) {
    console.log(`Recovering incomplete migration attempt (will retry): ${name}`);
    if (prisma(["migrate", "resolve", "--rolled-back", name], url) !== 0) process.exit(1);
  }

  const status = prisma(["migrate", "deploy"], url);

  const after = await withClient(url, snapshot);
  printCounts("After", after);
  const created = Object.keys(after).filter((table) => !(table in before));
  console.log(`\nNew tables: ${created.length ? created.join(", ") : "none"}`);
  const { missing, smaller } = compareSnapshots(before, after);
  for (const table of smaller) {
    console.log(`::warning::${table} has fewer rows than before (${before[table]} -> ${after[table]}).`);
  }
  if (missing.length || smaller.includes("User")) {
    console.log(`::error::Existing data changed: ${missing.length ? `missing tables ${missing.join(", ")}` : "fewer accounts than before"}. The server was not deployed.`);
    process.exit(1);
  }
  if (status !== 0) {
    console.log("::error::Database changes failed; the server was not deployed and existing data is unchanged.");
    process.exit(status);
  }
  console.log("Database changes applied; existing tables and accounts are intact.");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((error) => {
    // Connection errors can quote the address, so only the error code and class are shown.
    console.log(`::error::Database changes failed: ${error?.code ?? error?.name ?? "unknown error"}`);
    process.exit(1);
  });
}
