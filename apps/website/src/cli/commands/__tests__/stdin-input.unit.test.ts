import "../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import test from "node:test";
import { DEFAULT_MAX_READ_BYTES, readStreamText } from "@jini-ai/cli";

import { ValidationError } from "../../../platform/site-dir/errors.js";
import { runInitCommand } from "../init.js";
import { readNewSiteAgentPluginTokensFromStdin } from "../agent-plugin-tokens.js";

test("both init stdin paths refuse over-cap input with safe command errors before creating anything", async () => {
  for (const flag of ["--agent-plugin-tokens-stdin", "--create-input-stdin"]) {
    const input = new PassThrough();
    const read = () => readStreamText({ input });
    const reading = flag === "--create-input-stdin"
      ? runInitCommand({ dir: "/unused", createInputStdin: true, readCreateInput: read })
      : readNewSiteAgentPluginTokensFromStdin({}, { read });
    input.end(Buffer.alloc(DEFAULT_MAX_READ_BYTES + 1, "private-stream-text"));
    await assert.rejects(reading, (error: unknown) => {
      assert.ok(error instanceof ValidationError);
      assert.equal(error.message, `init: ${flag} expects a JSON object on stdin`);
      assert.equal(error.message.includes("private-stream-text"), false);
      return true;
    });
  }
});

test("non-cap stream errors pass through unchanged", async () => {
  const input = new PassThrough();
  const failure = new Error("stream failed");
  const reading = readStreamText({ input });
  input.destroy(failure);
  await assert.rejects(reading, (error: unknown) => error === failure);
});

test("stdin returns the complete text without trimming whitespace or breaking split UTF-8 characters", async () => {
  const input = new PassThrough();
  const reading = readStreamText({ input });
  const bytes = Buffer.from("  café\n");
  input.write(bytes.subarray(0, 6));
  input.end(bytes.subarray(6));
  assert.equal(await reading, "  café\n");
});
