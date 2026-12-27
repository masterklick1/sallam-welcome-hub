import test from "node:test";
import assert from "node:assert/strict";
import { getVerifiedAccessIdentity, isAllowedOwner, normalizeEmail } from "./access.js";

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

test("rejects requests when Cloudflare Access identity is unavailable", async () => {
  assert.equal(await getVerifiedAccessIdentity(null), null);
  assert.equal(await getVerifiedAccessIdentity({}), null);
  assert.equal(await getVerifiedAccessIdentity({ access: { getIdentity: async () => { throw new Error("no identity"); } } }), null);
});

test("returns only the verified identity fields needed by the UI", async () => {
  const identity = await getVerifiedAccessIdentity({
    access: { getIdentity: async () => ({ email: "masterklick1@gmail.com", name: "Owner", groups: ["unexpected"], id: "ignored" }) }
  });
  assert.deepEqual(identity, { email: "masterklick1@gmail.com", name: "Owner" });
});
