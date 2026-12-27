import type { PrismaClient } from "../generated/prisma/client";

const encoder = new TextEncoder();
const MAX_CLOCK_SKEW_SECONDS = 60;

function toHex(bytes: ArrayBuffer): string {
  return [...new Uint8Array(bytes)].map((value) => value.toString(16).padStart(2, "0")).join("");
}

export async function signControlCenterMetricsRequest(secret: string, timestamp: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(`${timestamp}\nGET\n/internal/control-center/metrics`));
  return toHex(signature);
}

export async function isAuthorizedControlCenterMetricsRequest(
  request: Request,
  secret: string | undefined,
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<boolean> {
  if (!secret || secret.length < 32 || request.method !== "GET") return false;
  const timestamp = request.headers.get("x-sallam-metrics-timestamp") || "";
  const signature = request.headers.get("x-sallam-metrics-signature") || "";
  if (!/^\d{10}$/.test(timestamp) || !/^[a-f0-9]{64}$/.test(signature)) return false;
  if (Math.abs(nowSeconds - Number(timestamp)) > MAX_CLOCK_SKEW_SECONDS) return false;

  try {
    const expected = await signControlCenterMetricsRequest(secret, timestamp);
    let mismatch = 0;
    for (let index = 0; index < expected.length; index += 1) {
      mismatch |= expected.charCodeAt(index) ^ signature.charCodeAt(index);
    }
    return mismatch === 0;
  } catch {
    return false;
  }
}

export async function readControlCenterMetrics(prisma: PrismaClient, now = new Date()) {
  const activeSince = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const [users, activeUsers, botAccounts, devices, activeDevices, conversations, directConversations, groupConversations, messages, bots, activeBots, calls, completedCalls, failedCalls] = await Promise.all([
    prisma.user.count({ where: { isBot: false } }),
    prisma.user.count({ where: { isBot: false, isActive: true } }),
    prisma.user.count({ where: { isBot: true } }),
    prisma.device.count(),
    prisma.device.count({ where: { lastActiveAt: { gte: activeSince } } }),
    prisma.conversation.count(),
    prisma.conversation.count({ where: { type: "DIRECT" } }),
    prisma.conversation.count({ where: { type: "GROUP" } }),
    prisma.message.count(),
    prisma.bot.count(),
    prisma.bot.count({ where: { isActive: true } }),
    prisma.call.count(),
    prisma.call.count({ where: { status: "COMPLETED" } }),
    prisma.call.count({ where: { status: "FAILED" } }),
  ]);

  return {
    users: { total: users, active: activeUsers, botAccounts },
    devices: { total: devices, activeLast24Hours: activeDevices },
    conversations: { total: conversations, direct: directConversations, groups: groupConversations },
    messages: { total: messages },
    bots: { total: bots, active: activeBots },
    calls: { total: calls, completed: completedCalls, failed: failedCalls },
    checkedAt: now.toISOString(),
  };
}
