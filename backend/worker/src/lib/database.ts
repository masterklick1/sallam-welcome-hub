import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../generated/prisma/client";

export interface DatabaseEnv {
  DATABASE_URL?: string;
}

// A Worker isolate is reused across many HTTP requests and Durable Object
// WebSocket events. Keep one small pool alive for that isolate instead of
// opening and closing a PostgreSQL connection for every operation.
const prismaClients = new Map<string, PrismaClient>();

export function createDatabase(env: DatabaseEnv): PrismaClient {
  const connectionString = env.DATABASE_URL;
  if (!connectionString) {
    throw new Error("DATABASE_URL is not configured.");
  }

  const existing = prismaClients.get(connectionString);
  if (existing) return existing;

  const adapter = new PrismaPg({
    connectionString,
    max: 1,
    connectionTimeoutMillis: 10_000,
    // Keep the connection warm during active chats; Worker isolates are
    // eventually evicted by the platform, so this does not pin them forever.
    idleTimeoutMillis: 60_000,
  });
  const prisma = new PrismaClient({ adapter });
  prismaClients.set(connectionString, prisma);
  return prisma;
}
