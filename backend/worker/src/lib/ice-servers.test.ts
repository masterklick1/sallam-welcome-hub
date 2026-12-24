import { describe, expect, it } from "vitest";
import { buildSallamIceServers } from "./ice-servers";

describe("buildSallamIceServers", () => {
  it("always returns the two public Google STUN servers", () => {
    expect(buildSallamIceServers({ })).toEqual([{
      urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"],
    }]);
  });

  it("adds TURN only when URL and both credentials are configured", () => {
    expect(buildSallamIceServers({
      TURN_URL: "turn:relay.example.com:3478, turns:relay.example.com:5349",
      TURN_USERNAME: "sallam-user",
      TURN_CREDENTIAL: "private-secret",
    })).toEqual([
      { urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"] },
      {
        urls: ["turn:relay.example.com:3478", "turns:relay.example.com:5349"],
        username: "sallam-user",
        credential: "private-secret",
      },
    ]);
  });

  it("does not expose partial or malformed TURN configuration", () => {
    expect(buildSallamIceServers({
      TURN_URL: "turn:relay.example.com:3478",
      TURN_USERNAME: "sallam-user",
    })).toHaveLength(1);
    expect(buildSallamIceServers({
      TURN_URL: "https://relay.example.com",
      TURN_USERNAME: "sallam-user",
      TURN_CREDENTIAL: "private-secret",
    })).toHaveLength(1);
  });
});
