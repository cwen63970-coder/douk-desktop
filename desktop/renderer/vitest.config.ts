import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  root: __dirname,
  test: { include: ["src/**/*.test.{ts,tsx}"], environment: "node" },
  resolve: { alias: { "@": path.resolve(__dirname, "src") } },
});
