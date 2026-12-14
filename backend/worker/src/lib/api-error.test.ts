import { describe, expect, it } from "vitest";
import { ApiError, errorResponse, readJsonBody } from "./api-error";

describe("SALLAM API error and body handling", () => {
  it("returns a consistent validation error envelope", async () => {
    const response = errorResponse(
      new ApiError(422, "VALIDATION_FAILED", "Invalid input.", { details: { field: "email" } }),
      "request-12345678",
    );
    const body = await response.json() as { success: boolean; error: { code: string; details: { field: string } } };
    expect(response.status).toBe(422);
    expect(body.success).toBe(false);
    expect(body.error.code).toBe("VALIDATION_FAILED");
    expect(body.error.details.field).toBe("email");
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("does not leak unexpected exception messages", async () => {
    const response = errorResponse(new Error("database password leaked"), "request-12345678");
    const body = await response.json() as { error: { message: string } };
    expect(response.status).toBe(500);
    expect(body.error.message).not.toContain("database password");
  });

  it("rejects non-JSON requests", async () => {
    await expect(readJsonBody(new Request("https://api.test", {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: "{}",
    }))).rejects.toMatchObject({ status: 415, code: "UNSUPPORTED_MEDIA_TYPE" });
  });

  it("rejects oversized and malformed JSON bodies", async () => {
    await expect(readJsonBody(new Request("https://api.test", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: '{"long":"value"}',
    }), 5)).rejects.toMatchObject({ status: 413, code: "PAYLOAD_TOO_LARGE" });

    await expect(readJsonBody(new Request("https://api.test", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{",
    }))).rejects.toMatchObject({ status: 400, code: "BAD_REQUEST" });
  });

  it("parses valid JSON with no content-length header", async () => {
    await expect(readJsonBody(new Request("https://api.test", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: '{"ready":true}',
    }))).resolves.toEqual({ ready: true });
  });
});
