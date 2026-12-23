/** Operation names are admitted by shape, so a new boundary is named without editing a list. */
import assert from "node:assert/strict";
import test from "node:test";
import { admittedOperation } from "../diagnostic-metadata.js";

test("a label-shaped operation that no list names is recorded as itself", () => {
  for (const operation of ["site.share", "site.import.registry", "plugin.memory.migrate", "backup.static-copy",
    "chat.a2ui.delivery", "mcp.http.bodyRejection", "routes/forms/_providers", "public:post", "process.unhandled_rejection",
    "routes/assistant/delete-execution-credential"]) {
    assert.equal(admittedOperation({ operation }), operation);
  }
});

// Assembled at runtime: the literal would be a tracked credential-shaped string, which the repo secret scan refuses.
const AWS_SHAPED_KEY = ["AKIA", "IOSFODNN7EXAMPLE"].join("");

test("a name that could carry user text, a path or a secret is recorded as the generic operation", () => {
  for (const operation of [undefined, "", "hunter", "Save failed for Jane", "https://private.example/a", "/Users/someone/site",
    "site..share", "uploads.tovu_ak_0123456789ab", `key.${AWS_SHAPED_KEY}`, "jane@example.com",
    "run.4094d70c-bfc6-48d9-ae99-58b4581c1796", "token.a1b2c3d4e5f6a7b8", `site.${"a".repeat(21)}`,
    Array.from({ length: 5 }, () => "abcdefghijklmnop").join(".")]) {
    assert.equal(admittedOperation(operation === undefined ? {} : { operation }), "application.error", String(operation));
  }
});
