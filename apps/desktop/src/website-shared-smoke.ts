/** Executed by the shipped Electron binary before the static-entry smoke aborts evaluation. */
export function buildWebsiteRuntimeCheck({ resourcesDir }: { resourcesDir: string }, _optional = {}): string {
  return `{
    const assert = require("node:assert/strict");
    const { join } = require("node:path");
    const { pathToFileURL } = require("node:url");
    const { createRequire } = require("node:module");
    const resourcesPath = require("node:fs").realpathSync(${JSON.stringify(resourcesDir)});
    const appPath = join(resourcesPath, "app.asar");
    const shellRequire = createRequire(join(appPath, "package.json"));
    const { installWebsiteSharedRuntime } = await import(pathToFileURL(join(appPath, "src/website-shared-runtime.ts")).href);
    installWebsiteSharedRuntime({ appPath, resourcesPath });
    const shellModule = shellRequire.resolve("@jini-ai/core/contracts/server");
    const { ClientFacingError } = await import(pathToFileURL(shellModule).href);
    const reporterFile = join(resourcesPath, "website/src/server/runtime/composition/error-reporter.ts");
    assert.equal(createRequire(reporterFile).resolve("@jini-ai/core/contracts/server"), shellModule, "website require uses the shell runtime");
    const { createTovuErrorReporter } = await import(pathToFileURL(reporterFile).href);
    const reports = [];
    const reporter = createTovuErrorReporter({
      logger: { warn() {}, error() {} }, tracker: { error(report) { reports.push(report); } },
      clock: { nowMs: () => 1 }, versions: { app: "packaged-smoke", jini: "packaged-smoke" },
    });
    const apiError = { code: "FORBIDDEN", message: "This run cannot use another run token." };
    const context = { step: "Run desktop tool", scope: "http", operation: "desktop.tool",
      tracker: { end() {}, run(work) { return work(); } },
      fallback: { message: "The desktop tool could not run.", action: "Try again." } };
    const refused = reporter.describe({ ...context, error: new ClientFacingError({ apiError }) });
    assert.deepEqual(refused, { kind: "refusal", status: 403, error: apiError }, "website-reporter refusal");
    assert.deepEqual(reports, [], "a refusal never creates an incident");
    const incident = reporter.describe({ ...context, error: new Error("private smoke failure") });
    assert.equal(incident.kind, "incident"); assert.equal(incident.status, 500);
    assert.equal(reports.length, 1); assert.ok(!incident.error.message.includes("private smoke failure"));
  }`;
}
