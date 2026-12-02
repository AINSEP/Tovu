import assert from "node:assert/strict";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

import { ensurePgContentSchema, hasPgContentSchema } from "./pg-content-schema.js";

test("content schema detection distinguishes public.posts from a namesake in another schema", async () => {
  const client = new PGlite();
  try {
    assert.equal(await hasPgContentSchema(client), false);
    await client.exec("CREATE SCHEMA other; CREATE TABLE other.posts (id text); SET search_path TO other, public");
    assert.equal(await hasPgContentSchema(client), false);
    await client.exec("CREATE TABLE public.posts (id text); INSERT INTO public.posts VALUES ('preserve-existing')");
    assert.equal(await hasPgContentSchema(client), true);
    // Existing databases are detection-only: no DDL or data replacement is permitted here.
    await ensurePgContentSchema(client);
    assert.deepEqual((await client.query("SELECT id FROM public.posts")).rows, [{ id: "preserve-existing" }]);
    assert.deepEqual((await client.query("SELECT to_regclass('public.workspaces')::text AS t")).rows, [{ t: null }]);
  } finally {
    await client.close();
  }
});
