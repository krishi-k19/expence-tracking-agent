import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

const alias = {
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
};

export default defineConfig({
  test: {
    // Applies to the whole run (root-only option): test files execute one at
    // a time, in a fixed order.
    fileParallelism: false,
    projects: [
      {
        ...alias,
        test: {
          name: "main",
          include: ["tests/phase*.test.ts", "tests/ocr.test.ts"],
          env: {
            TEST_BASE_URL: process.env.TEST_BASE_URL ?? "http://localhost:3000",
          },
          testTimeout: 180000,
          hookTimeout: 60000,
        },
      },
      {
        // Reliability suites run against the isolated stack (own Postgres,
        // app, and portal volumes) so they never touch existing demo data.
        ...alias,
        test: {
          name: "isolated",
          include: [
            "tests/concurrency.test.ts",
            "tests/portal-storage.test.ts",
            "tests/ui.test.ts",
            "tests/validation.test.ts",
            "tests/agent-scope.test.ts",
            "tests/confirm.test.ts",
          ],
          env: {
            TEST_BASE_URL: process.env.CONCURRENCY_BASE_URL ?? "http://localhost:3002",
            PORTAL_URL: process.env.CONCURRENCY_PORTAL_URL ?? "http://localhost:3003",
            DATABASE_URL:
              process.env.CONCURRENCY_DATABASE_URL ??
              "postgresql://expense:expense@localhost:5433/expense",
          },
          testTimeout: 180000,
          hookTimeout: 60000,
        },
      },
    ],
  },
});
