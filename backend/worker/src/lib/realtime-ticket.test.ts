import { describe, expect, it } from "vitest";
import { createRealtimeTicket, verifyRealtimeTicket } from "./realtime-ticket";

describe("SALLAM realtime tickets", () => {
  it("issues a short-lived ticket bound to the authenticated user", async () => {
    const issued = await createRealtimeTicket("user-123", "session-456", "a-secure-test-secret-that-is-long-enough");
    const claims = await verifyRealtimeTicket(issued.ticket, "a-secure-test-secret-that-is-long-enough");

    expect(issued.expiresIn).toBe(60);
    expect(claims?.userId).toBe("user-123");
    expect(claims?.sessionId).toBe("session-456");
    expect(claims?.nonce).toBeTruthy();
    expect(claims?.expiresAt).toBeGreaterThan(Math.floor(Date.now() / 1000));
  });

  it("rejects a ticket signed with a different secret or modified payload", async () => {
    const issued = await createRealtimeTicket("user-123", "session-456", "a-secure-test-secret-that-is-long-enough");
    expect(await verifyRealtimeTicket(issued.ticket, "another-secure-test-secret")).toBeNull();

    const payload = issued.ticket.split(".")[0]!;
    const signature = issued.ticket.split(".")[1]!;
    const tampered = (payload.startsWith("e") ? "f" : "e") + payload.slice(1) + "." + signature;
    expect(await verifyRealtimeTicket(tampered, "a-secure-test-secret-that-is-long-enough")).toBeNull();
  });

  it("rejects malformed tickets", async () => {
    expect(await verifyRealtimeTicket("not-a-ticket", "a-secure-test-secret-that-is-long-enough")).toBeNull();
  });
});
