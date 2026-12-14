import { describe, expect, it } from "vitest";
import { parseJsonBody, validateDeviceInput, validateRegistrationInput } from "./validation";

describe("SALLAM request validation", () => {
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

  it("rejects malformed registration fields with field-specific issues", () => {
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
        expect.arrayContaining(["username", "displayName", "email", "phone", "password"]),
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
    expect(validateDeviceInput({ platform: "IOS", installationId: "abc" }).success).toBe(false);
  });

  it("reports malformed JSON without throwing", () => {
    expect(parseJsonBody("{")).toEqual({ success: false });
    expect(parseJsonBody('{"ok":true}')).toEqual({ success: true, value: { ok: true } });
  });
});
