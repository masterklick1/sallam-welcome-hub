const encoder = new TextEncoder();

function toHex(bytes) {
  return [...new Uint8Array(bytes)].map((value) => value.toString(16).padStart(2, "0")).join("");
}

export async function signMetricsRequest(secret, timestamp) {
  if (typeof secret !== "string" || secret.length < 32) throw new Error("METRICS_SECRET_NOT_CONFIGURED");
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(`${timestamp}\nGET\n/internal/control-center/metrics`));
  return toHex(signature);
}
