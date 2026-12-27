import test from "node:test";
import assert from "node:assert/strict";
import { signMetricsRequest } from "./metrics-auth.js";

test("signs only the fixed internal metrics request", async () => {
  const signature = await signMetricsRequest("a".repeat(48), "1798392000");
  assert.match(signature, /^[a-f0-9]{64}$/);
});

test("rejects missing or short shared secret", async () => {
  await assert.rejects(() => signMetricsRequest("", "1798392000"), /METRICS_SECRET_NOT_CONFIGURED/);
  await assert.rejects(() => signMetricsRequest("short", "1798392000"), /METRICS_SECRET_NOT_CONFIGURED/);
});
