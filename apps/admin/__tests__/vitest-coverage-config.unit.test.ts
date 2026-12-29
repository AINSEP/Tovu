// @vitest-environment node
// This Node configuration imports Vitest's CLI/esbuild; jsdom's typed-array realm is incompatible.
import { expect, test, vi } from "vitest";

// Coverage policy is independent of React transform plugins; avoid starting a second Vite pipeline.
vi.mock("@vitejs/plugin-react", () => ({ default: () => ({ name: "coverage-policy-test" }) }));
vi.mock("vitest/config", () => ({ defineConfig: (config: unknown) => config }));
import config, { fullSuiteCoverageThresholds } from "../vitest.config";

// The denominator must retain unloaded source when a coverage run executes only a few tests.
test("admin coverage includes all runtime source and enforces the existing unit coverage policy", () => {
  const coverage = config.test?.coverage;
  expect(coverage?.include).toEqual(["src/**/*.{ts,tsx}", "plugin-adapters/**/*.{ts,tsx}"]);
  expect(coverage?.exclude).toEqual(["**/*.{test,spec}.{ts,tsx}", "**/__tests__/**", "**/*.d.ts"]);
  expect(coverage?.thresholds).toEqual({ statements: 98, branches: 98, functions: 98, lines: 98 });
  expect(coverage?.reportOnFailure).toBe(true);
});

// Website-only CI installs neither Vitest nor the admin's React plugin. Run CLI scope checks
// with the config's owning harness so both dependencies resolve from the admin install.
test.each([
  ["src/lib/__tests__/format-timestamp.unit.test.ts"],
  ["--testNamePattern", "renders a date"],
  ["--changed", "HEAD~1"],
  ["--related", "src/lib/format-timestamp.ts"],
  ["--shard", "1/2"],
  ["--exclude", "**/slow.test.ts"],
  ["--project", "one"],
  ["--dir", "src/lib"],
  ["--coverage.include", "src/lib/format-timestamp.ts"],
].map(args => ({ args, scope: args.join(" ") })))("scoped coverage ($scope) does not apply full-suite floors", ({ args }) => {
  expect(fullSuiteCoverageThresholds({ args: ["run", "--coverage", ...args] })).toBeUndefined();
});

test("unfiltered coverage applies every full-suite floor", () => {
  expect(fullSuiteCoverageThresholds({ args: ["run", "--coverage"] })).toEqual({
    statements: 98, branches: 98, functions: 98, lines: 98,
  });
});
