import { describe, expect, it } from "vitest";
import { isAuthorizedControlCenterMetricsRequest, readControlCenterMetrics, signControlCenterMetricsRequest } from "./control-center-metrics";

const secret = "test-only-control-center-secret-that-is-long-enough";

describe("Control Center metrics request authentication", () => {
  it("accepts a correctly signed fresh request", async () => {
    const timestamp = "1798392000";
    const signature = await signControlCenterMetricsRequest(secret, timestamp);
    const request = new Request("https://api.example/internal/control-center/metrics", {
      headers: { "x-sallam-metrics-timestamp": timestamp, "x-sallam-metrics-signature": signature },
    });
    expect(await isAuthorizedControlCenterMetricsRequest(request, secret, Number(timestamp))).toBe(true);
  });

  it("rejects missing, stale, malformed and incorrect signatures", async () => {
    const timestamp = "1798392000";
    const stale = new Request("https://api.example/internal/control-center/metrics", { headers: { "x-sallam-metrics-timestamp": timestamp, "x-sallam-metrics-signature": "0".repeat(64) } });
    expect(await isAuthorizedControlCenterMetricsRequest(stale, undefined, Number(timestamp))).toBe(false);
    expect(await isAuthorizedControlCenterMetricsRequest(stale, secret, Number(timestamp) + 61)).toBe(false);
    expect(await isAuthorizedControlCenterMetricsRequest(stale, secret, Number(timestamp))).toBe(false);
  });

  it("rejects a different method", async () => {
    const timestamp = "1798392000";
    const signature = await signControlCenterMetricsRequest(secret, timestamp);
    const request = new Request("https://api.example/internal/control-center/metrics", { method: "POST", headers: { "x-sallam-metrics-timestamp": timestamp, "x-sallam-metrics-signature": signature } });
    expect(await isAuthorizedControlCenterMetricsRequest(request, secret, Number(timestamp))).toBe(false);
  });
});

describe("read-only aggregate metrics", () => {
  it("returns counts only and never queries message content", async () => {
    const count = async () => 7;
    const prisma = {
      user: { count }, device: { count }, conversation: { count }, message: { count }, bot: { count }, call: { count },
    } as never;
    const metrics = await readControlCenterMetrics(prisma, new Date("2026-12-27T12:00:00.000Z"));
    expect(metrics.users).toEqual({ total: 7, active: 7, botAccounts: 7 });
    expect(metrics.conversations).toEqual({ total: 7, direct: 7, groups: 7 });
    expect(metrics.messages).toEqual({ total: 7 });
    expect(metrics.checkedAt).toBe("2026-12-27T12:00:00.000Z");
  });
});
