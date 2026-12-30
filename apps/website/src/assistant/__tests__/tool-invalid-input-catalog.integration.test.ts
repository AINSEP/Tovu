import assert from "node:assert/strict";
import test from "node:test";
import { createInMemoryEventLog, createRunLifecycle, createToolExecutor } from "@jini-ai/daemon";
import { delegatedToolExecuteRoute } from "@jini-ai/daemon/http";
import { createRouteIncidentReporter } from "../../server/__tests__/helpers/route-incident-reporter.js";
import { realToolCatalog } from "./real-tool-catalog.fixture.js";

test("malformed input to each registered first-party tool is refused with a reason", async t => {
  const { registry, catalog, principal } = await realToolCatalog();
  t.after(() => catalog.dispose());
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  const { run } = await lifecycle.start({ contextRef: "invalid-input-catalog" }, { runId: "invalid-input-catalog" });
  const deps = { lifecycle, toolExecutor: createToolExecutor({ registry }), resolvePrincipal: () => principal,
    toolRegistry: registry, reportInternalError: createRouteIncidentReporter().reportInternalError };
  const tools = registry.list({});
  assert.ok(tools.length > 100, "exercise the composed catalog rather than the fixture's empty state");
  const failures: string[] = [];

  for (const { id } of tools) {
    const result = await delegatedToolExecuteRoute.handle({
      deps, input: { toolId: id, runId: run.id, toolUseId: `invalid-${id}`, input: [] },
    });
    if (result.ok) {
      failures.push(`${id}: accepted an array where the tool expects arguments by name`);
      continue;
    }
    const { code, message } = result.error;
    // Schema validation follows the execution policy. A refused operation keeps its policy answer.
    if (!message.trim() || (code !== "BAD_REQUEST" && code !== "TOOL_OPERATION_DENIED")) {
      failures.push(`${id}: ${code} ${message}`);
    }
  }
  assert.deepEqual(failures, [], "each malformed call must have a caller-facing validation or policy refusal");
});
