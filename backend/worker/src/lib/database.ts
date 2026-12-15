import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../generated/prisma/client";

export interface DatabaseEnv {
  DATABASE_URL?: string;
}

export function createDatabase(env: DatabaseEnv): PrismaClient {
  if (!env.DATABASE_URL) {
    throw new Error("DATABASE_URL is not configured.");
  }

  // Keep each Worker isolate's PostgreSQL pool small and bound connection
  // acquisition time. The previous pg default (10 connections per isolate)
  // multiplied rapidly under concurrent edge invocations.
  const adapter = new PrismaPg({
    connectionString: env.DATABASE_URL,
    max: 1,
    connectionTimeoutMillis: 10_000,
    idleTimeoutMillis: 5_000,
  });
  return new PrismaClient({ adapter });
}
