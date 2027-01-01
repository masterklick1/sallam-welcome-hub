import { describe, expect, it } from "vitest";
import {
  cosineSimilarity,
  decodeVector,
  encodeVector,
  fuseHybridRanks,
} from "./bot-knowledge-embeddings";

describe("bot knowledge vector encoding", () => {
  it("round-trips Float32 values in little-endian form", () => {
    const original = [0.25, -1.5, 3.125];
    expect(Array.from(decodeVector(encodeVector(original)))).toEqual(original);
  });

  it("rejects malformed byte lengths", () => {
    expect(() => decodeVector(new Uint8Array([1, 2, 3]))).toThrow();
  });
});

describe("cosineSimilarity", () => {
  it("returns one for identical vectors and zero for orthogonal vectors", () => {
    expect(cosineSimilarity([1, 2], [1, 2])).toBeCloseTo(1);
    expect(cosineSimilarity([1, 0], [0, 1])).toBe(0);
  });

  it("safely handles zero vectors, dimension mismatches and invalid numbers", () => {
    expect(cosineSimilarity([0, 0], [1, 2])).toBe(0);
    expect(cosineSimilarity([1], [1, 2])).toBe(0);
    expect(cosineSimilarity([Number.NaN], [1])).toBe(0);
  });
});

describe("fuseHybridRanks", () => {
  it("ranks a result present in both lists above single-source matches", () => {
    const lexical = [{ id: "shared" }, { id: "lexical" }];
    const semantic = [{ id: "shared" }, { id: "semantic" }];
    expect(fuseHybridRanks(lexical, semantic, 4).map((row) => row.id)[0]).toBe("shared");
  });

  it("deduplicates chunk IDs and respects the requested limit", () => {
    const rows = fuseHybridRanks(
      [{ id: "a" }, { id: "b" }, { id: "a" }],
      [{ id: "b" }, { id: "c" }],
      2,
    );
    expect(rows).toHaveLength(2);
    expect(new Set(rows.map((row) => row.id)).size).toBe(2);
  });
});
