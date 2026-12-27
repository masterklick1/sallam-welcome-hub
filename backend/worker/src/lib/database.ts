import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../generated/prisma/client";

export interface DatabaseEnv {
  DATABASE_URL?: string;
}

/**
 * Exposes only the Prisma Postgres endpoint class for safe readiness diagnostics.
 * Never return or log the connection URL, credentials, or query parameters.
 */
export function classifyDatabaseEndpoint(connectionString: string | undefined): "missing" | "invalid" | "prisma-pooled" | "prisma-direct" | "other" {
  if (!connectionString) return "missing";
  try {
    const hostname = new URL(connectionString).hostname.toLowerCase();
    if (hostname === "pooled.db.prisma.io") return "prisma-pooled";
    if (hostname === "db.prisma.io") return "prisma-direct";
    return "other";
  } catch {
    return "invalid";
  }
}

export function createDatabase(env: DatabaseEnv): PrismaClient {
  if (!env.DATABASE_URL) {
    throw new Error("DATABASE_URL is not configured.");
  }

  // Each Durable Object reuses one small pool across WebSocket commands.
  const adapter = new PrismaPg({
    connectionString: env.DATABASE_URL,
    max: 1,
    connectionTimeoutMillis: 10_000,
    idleTimeoutMillis: 60_000,
  });
  return new PrismaClient({ adapter });
}


/**
 * Creates an isolate-local database client cache for request paths that benefit
 * from connection reuse. Ordinary request handlers keep using createDatabase()
 * and retain their existing lifecycle.
 */
export function createDatabaseCache<T>(factory: (env: DatabaseEnv) => T): (env: DatabaseEnv) => T {
  let cachedUrl: string | null = null;
  let cachedClient: T | null = null;
  return (env: DatabaseEnv): T => {
    if (!env.DATABASE_URL) throw new Error("DATABASE_URL is not configured.");
    if (cachedClient !== null && cachedUrl === env.DATABASE_URL) return cachedClient;
    const client = factory(env);
    cachedUrl = env.DATABASE_URL;
    cachedClient = client;
    return client;
  };
}

const reusableDatabase = createDatabaseCache(createDatabase);

/** Reuses one Prisma client per Worker isolate for E2EE HTTP requests. */
export function createReusableDatabase(env: DatabaseEnv): PrismaClient {
  return reusableDatabase(env);
}
