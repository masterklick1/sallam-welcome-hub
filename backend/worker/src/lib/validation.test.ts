import { describe, expect, it } from "vitest";
import { normalizeSallamGoLoginNumber, parseJsonBody, validateDeviceInput, validateRegistrationInput } from "./validation";

describe("SALLAM request validation", () => {
  it("normalizes only complete SALLAM-GO numbers for login", () => {
    expect(normalizeSallamGoLoginNumber("+999100000000")).toBe("+999100000000");
    expect(normalizeSallamGoLoginNumber("999 100 000 000")).toBe("+999100000000");
    expect(normalizeSallamGoLoginNumber("10000000")).toBeNull();
    expect(normalizeSallamGoLoginNumber("+992900000000")).toBeNull();
  });

  it("normalizes valid registration identifiers without changing the password", () => {
    const result = validateRegistrationInput({
      username: "  Master_01 ",
      displayName: "  Master Klic ",
      email: " USER@Example.com ",
      phone: "+992900000000",
      password: "  pass word  ",
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.value.username).toBe("master_01");
      expect(result.value.displayName).toBe("Master Klic");
      expect(result.value.email).toBe("user@example.com");
      expect(result.value.password).toBe("  pass word  ");
    }
  });

  it("accepts email and password without asking for profile fields", () => {
    const result = validateRegistrationInput({ email: " PERSON@Example.com ", password: "long-password" });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.value.email).toBe("person@example.com");
      expect(result.value.username).toMatch(/^user_[a-f0-9]{20}$/);
      expect(result.value.displayName).toBe("Новый пользователь");
    }
  });

  it("rejects malformed supplied profile fields and invalid credentials", () => {
    const result = validateRegistrationInput({
      username: "x!",
      displayName: "",
      email: "not-an-email",
      phone: "900000000",
      password: "short",
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.issues.map((entry) => entry.field)).toEqual(
        expect.arrayContaining(["username", "email", "phone", "password"]),
      );
    }
  });

  it("rejects non-object registration payloads", () => {
    expect(validateRegistrationInput(null).success).toBe(false);
    expect(validateRegistrationInput([]).success).toBe(false);
  });

  it("validates cross-platform device descriptors", () => {
    expect(validateDeviceInput({
      platform: "ANDROID",
      installationId: "install-123456",
      name: "Pixel",
      appVersion: "1.2.3",
    })).toEqual({
      success: true,
      value: {
        platform: "ANDROID",
        installationId: "install-123456",
        name: "Pixel",
        appVersion: "1.2.3",
      },
    });
    expect(validateDeviceInput({ platform: "IOS", installationId: "ios-install-1234", name: "iPhone" })).toEqual({
      success: true,
      value: { platform: "IOS", installationId: "ios-install-1234", name: "iPhone" },
    });
    expect(validateDeviceInput({ platform: "UNKNOWN", installationId: "install-123456" }).success).toBe(false);
  });

  it("reports malformed JSON without throwing", () => {
    expect(parseJsonBody("{")).toEqual({ success: false });
    expect(parseJsonBody('{"ok":true}')).toEqual({ success: true, value: { ok: true } });
  });
});
