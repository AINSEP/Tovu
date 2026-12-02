import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { load } from "js-yaml";

test("the registry Jini release gate verifies the installed charts payload against Tovu's approval", () => {
  const workflow = load(readFileSync(new URL("../../../.github/workflows/jini-published-typecheck.yml", import.meta.url), "utf8")) as {
    jobs: Record<string, { steps: { run?: string; if?: string; "continue-on-error"?: boolean }[] }>;
  };
  const steps = workflow.jobs["typecheck-against-registry"]!.steps;
  const pinStep = steps.find(step => step.run?.includes("recharts-package-pin.unit.test.ts"));
  assert.ok(pinStep, "Jini dependency bumps must check the approved chart version, payload and integrity map");
  assert.notEqual(pinStep["continue-on-error"], true, "a failed pin check must block deployment");
  assert.equal(pinStep.if, undefined, "the pin check must run for every invocation of the release gate");
  assert.match(pinStep.run ?? "", /node\s+--import\s+tsx\s+--test\s/);
});
