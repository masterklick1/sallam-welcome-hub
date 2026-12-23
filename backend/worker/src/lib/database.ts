import { PrismaPostgresAdapter } from "@prisma/adapter-ppg";
import { PrismaClient } from "../generated/prisma/client";

export interface DatabaseEnv {
  DATABASE_URL?: string;
}

export function createDatabase(env: DatabaseEnv): PrismaClient {
  if (!env.DATABASE_URL) {
    throw new Error("DATABASE_URL is not configured.");
  }

  // Prisma Postgres serverless driver uses HTTP/WebSockets from Workers.
  // This avoids opening a new PostgreSQL TCP/TLS connection for each request.
  const adapter = new PrismaPostgresAdapter({
    connectionString: env.DATABASE_URL,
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
