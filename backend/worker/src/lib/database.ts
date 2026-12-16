import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../generated/prisma/client";

export interface DatabaseEnv {
  DATABASE_URL?: string;
}

export function createDatabase(env: DatabaseEnv): PrismaClient {
  if (!env.DATABASE_URL) {
    throw new Error("DATABASE_URL is not configured.");
  }

  // Keep each request's PostgreSQL pool small and bound connection acquisition time.
  const adapter = new PrismaPg({
    connectionString: env.DATABASE_URL,
    max: 1,
    connectionTimeoutMillis: 10_000,
    idleTimeoutMillis: 5_000,
  });
  return new PrismaClient({ adapter });
}
