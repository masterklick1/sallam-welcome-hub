import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    globals: true,
    include: ["sallam/src/lib/e2e-crypto.test.ts"],
  },
});
