import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { CommanderError } from "commander";
import { PluginInstallError } from "@jini-ai/plugins/host/node";
import { mapErrorToCliOutcome, PortInUseError, ExportIncompleteError, ExportBlockedPendingRecoveryError } from "../../errors.js";
import { ValidationError, InitDirNotEmptyError, SiteDirInvalidError, SiteNewerThanRuntimeError, SiteCorruptError, SiteRepairRefusedError, InternalError } from "../../../platform/site-dir/index.js";
import { ExportOutputNotEmptyError } from "@jini-ai/devops/static-export";

for (const code of ["commander.helpDisplayed", "commander.help", "commander.version"]) {
  test(`commander success ${code} omits diagnostics`, () => {
    assert.deepEqual(mapErrorToCliOutcome({ err: new CommanderError(9, code, "error: ignored") }), { exitCode: 0 });
  });
}
for (const code of ["commander.missingArgument", "commander.invalidArgument", "commander.excessArguments", "commander.unknownOption", "commander.unknownCommand", "commander.missingMandatoryOptionValue", "commander.optionMissingArgument", "commander.futureCode"]) {
  test(`commander ${code} preserves usage property presence`, () => {
    const expected = { exitCode: 2, stderrLine: "tovu: VALIDATION: bad input" };
    assert.deepEqual(mapErrorToCliOutcome({ err: new CommanderError(9, code, "error:  bad input") }),
      code === "commander.futureCode" ? expected : { ...expected, printUsage: code === "commander.unknownCommand" });
  });
}
for (const [error, code, exitCode] of [
  [new PluginInstallError("PLUGIN_REFUSED", "detail"), "PLUGIN_REFUSED", 2],
  [new ValidationError({ message: "detail" }), "VALIDATION", 2], [new InitDirNotEmptyError({ message: "detail" }), "INIT_DIR_NOT_EMPTY", 3],
  [new SiteDirInvalidError({ message: "detail" }), "SITE_DIR_INVALID", 3], [new SiteNewerThanRuntimeError({ message: "detail" }), "SITE_NEWER_THAN_RUNTIME", 4],
  [new SiteCorruptError({ message: "detail" }), "SITE_CORRUPT", 5], [new PortInUseError({ message: "detail", port: 3000 }), "PORT_IN_USE", 1],
  [new ExportOutputNotEmptyError("detail"), "EXPORT_OUTPUT_NOT_EMPTY", 3],
  [new ExportIncompleteError({ message: "detail" }), "EXPORT_INCOMPLETE", 6], [new ExportBlockedPendingRecoveryError({ message: "detail" }), "EXPORT_BLOCKED_PENDING_RECOVERY", 7],
  [new InternalError({ message: "detail" }), "INTERNAL", 1], [new Error("detail"), "INTERNAL", 1], ["detail", "INTERNAL", 1],
] as const) {
  test(`maps ${code}/${String(error)} by class`, () => {
    assert.deepEqual(mapErrorToCliOutcome({ err: error }), { exitCode, stderrLine: `tovu: ${code}: detail` });
  });
}
for (const reason of ["NOT_A_DIRECTORY", "MARKER_ALREADY_EXISTS", "CONTENT_DB_MISSING", "CONTENT_DB_UNMIGRATED", "CONTENT_DB_DIVERGED"] as const) {
  test(`repair refusal ${reason} uses its typed reason`, () => {
    const diverged = reason === "CONTENT_DB_DIVERGED";
    assert.deepEqual(mapErrorToCliOutcome({ err: new SiteRepairRefusedError({ message: "detail", reason }) }), {
      exitCode: diverged ? 4 : 3, stderrLine: `tovu: ${diverged ? "SITE_NEWER_THAN_RUNTIME" : "SITE_DIR_INVALID"}: detail`,
    });
  });
}
test("an error name cannot impersonate a domain class", () => {
  const error = new Error("foreign");
  error.name = "ValidationError";
  assert.deepEqual(mapErrorToCliOutcome({ err: error }), { exitCode: 1, stderrLine: "tovu: INTERNAL: foreign" });
});

for (const err of [
  new Error("Cannot open /site/content.db: tovu_ak_0123456789ab.SECRETSECRETSECRETSECRET"),
  new ValidationError({ message: "Invalid credential tovu_ak_0123456789ab.SECRETSECRETSECRETSECRET" }),
  new CommanderError(2, "commander.invalidArgument", "error: tovu_ak_0123456789ab.SECRETSECRETSECRETSECRET"),
  "Cannot open /site/content.db: tovu_ak_0123456789ab.SECRETSECRETSECRETSECRET",
]) {
  test(`CLI diagnostics redact application-key secrets for ${typeof err === "string" ? "string failures" : err.constructor.name}`, () => {
    const outcome = mapErrorToCliOutcome({ err });
    assert.doesNotMatch(outcome.stderrLine ?? "", /SECRETSECRETSECRETSECRET/);
    assert.match(outcome.stderrLine ?? "", /tovu_ak_0123456789ab\./, "the public key identifier remains useful");
    assert.match(outcome.stderrLine ?? "", /REDACTED/);
    assert.ok(outcome.exitCode > 0);
  });
}

test("one-shot commands install console redaction before parsing or running the command", () => {
  const source = readFileSync(new URL("../../main.ts", import.meta.url), "utf8");
  const capture = source.indexOf("installServerLogCapture({");
  assert.ok(capture >= 0, "one-shot commands can log failures outside the final error mapper");
  assert.ok(capture < source.indexOf("createProgram();"));
});
