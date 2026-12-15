import { describe, expect, it } from "vitest";
import {
  createVerificationCodeMac,
  generateOpaqueToken,
  generateVerificationCode,
  hashOpaqueToken,
  hashPassword,
  verifyPassword,
  verifyVerificationCodeMac,
  signAccessToken,
  verifyAccessToken,
} from "./auth-crypto";

describe("SALLAM authentication cryptography", () => {
  it("generates six-digit verification codes including leading zeroes", () => {
    for (let index = 0; index < 100; index += 1) {
      expect(generateVerificationCode()).toMatch(/^[0-9]{6}$/);
    }
  });

  it("binds verification MACs to the challenge and code", async () => {
    const secret = "test-secret-that-is-long-enough-for-hmac";
    const mac = await createVerificationCodeMac(secret, "challenge-a", "012345");
    await expect(verifyVerificationCodeMac(secret, "challenge-a", "012345", mac)).resolves.toBe(true);
    await expect(verifyVerificationCodeMac(secret, "challenge-b", "012345", mac)).resolves.toBe(false);
    await expect(verifyVerificationCodeMac(secret, "challenge-a", "012346", mac)).resolves.toBe(false);
  });

  it("creates opaque tokens and stores only a digest", async () => {
    const token = generateOpaqueToken();
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const digest = await hashOpaqueToken(token);
    expect(digest).not.toBe(token);
    expect(await hashOpaqueToken(token)).toBe(digest);
  });

  it("hashes passwords with unique salts and verifies them", async () => {
    const first = await hashPassword("correct horse battery staple");
    const second = await hashPassword("correct horse battery staple");
    expect(first).not.toBe(second);
    expect(first.split("$")[1]).toBe("100000");
    await expect(verifyPassword("correct horse battery staple", first)).resolves.toBe(true);
    await expect(verifyPassword("wrong password", first)).resolves.toBe(false);
    await expect(verifyPassword("correct horse battery staple", "invalid")).resolves.toBe(false);
  });
  it("signs and validates short-lived access tokens", async () => {
    const secret = "test-access-secret-with-at-least-32-characters";
    const now = 1_800_000_000;
    const token = await signAccessToken(secret, {
      sub: "00000000-0000-4000-8000-000000000001",
      sid: "00000000-0000-4000-8000-000000000002",
      iat: now,
      exp: now + 900,
      iss: "sallam-api",
      aud: "sallam-clients",
    });
    await expect(verifyAccessToken(secret, token, now + 1)).resolves.toMatchObject({
      sub: "00000000-0000-4000-8000-000000000001",
      sid: "00000000-0000-4000-8000-000000000002",
    });
    await expect(verifyAccessToken(secret, token, now + 901)).resolves.toBeNull();
    await expect(verifyAccessToken("different-access-secret-with-at-least-32", token, now + 1)).resolves.toBeNull();
  });

});
