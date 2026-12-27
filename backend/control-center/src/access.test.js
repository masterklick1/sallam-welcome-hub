import test from "node:test";
import assert from "node:assert/strict";
import { getVerifiedAccessIdentity, isAllowedOwner, normalizeEmail } from "./access.js";

const env = {
  ACCESS_ISSUER: "https://wispy-hill-a034.cloudflareaccess.com",
  ACCESS_AUD: "76ae2b72d1c0c996b383b926af0c87573ee14484be6672f417a549016eef0aed",
};

function requestWithToken(token = "signed-access-jwt") {
  return new Request("https://sallam-control-center.masterklick1.workers.dev/api/me", {
    headers: token ? { "cf-access-jwt-assertion": token } : {},
  });
}

test("normalizes owner email without accepting partial matches", () => {
  assert.equal(normalizeEmail("  MASTERKLICK1@GMAIL.COM "), "masterklick1@gmail.com");
  assert.equal(isAllowedOwner({ email: "MASTERKLICK1@gmail.com" }, "masterklick1@gmail.com"), true);
  assert.equal(isAllowedOwner({ email: "masterklick1+other@gmail.com" }, "masterklick1@gmail.com"), false);
});

test("rejects missing or malformed owner configuration", () => {
  assert.equal(isAllowedOwner({ email: "masterklick1@gmail.com" }, ""), false);
  assert.equal(isAllowedOwner({ email: "" }, "masterklick1@gmail.com"), false);
  assert.equal(isAllowedOwner(null, "masterklick1@gmail.com"), false);
});

test("rejects requests without a signed Cloudflare Access assertion", async () => {
  assert.equal(await getVerifiedAccessIdentity(requestWithToken(null), env), null);
  assert.equal(await getVerifiedAccessIdentity(requestWithToken(), {}), null);
  assert.equal(await getVerifiedAccessIdentity(requestWithToken(), { ...env, ACCESS_AUD: "" }), null);
});

test("verifies the Access JWT against the configured issuer and audience", async () => {
  let verified;
  const identity = await getVerifiedAccessIdentity(requestWithToken(), env, async (token, issuer, audience) => {
    verified = { token, issuer, audience };
    return { email: "masterklick1@gmail.com", name: "Owner", groups: ["ignored"], sub: "ignored" };
  });

  assert.deepEqual(verified, {
    token: "signed-access-jwt",
    issuer: env.ACCESS_ISSUER,
    audience: env.ACCESS_AUD,
  });
  assert.deepEqual(identity, { email: "masterklick1@gmail.com", name: "Owner" });
});

test("fails closed when JWT signature or claims verification fails", async () => {
  const identity = await getVerifiedAccessIdentity(requestWithToken(), env, async () => {
    throw new Error("invalid signature");
  });
  assert.equal(identity, null);
});

test("rejects an unexpected Access issuer", async () => {
  const identity = await getVerifiedAccessIdentity(
    requestWithToken(),
    { ...env, ACCESS_ISSUER: "https://attacker.example.com" },
    async () => ({ email: "masterklick1@gmail.com" }),
  );
  assert.equal(identity, null);
});
