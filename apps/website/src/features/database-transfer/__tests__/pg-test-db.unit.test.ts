import assert from "node:assert/strict";
import test from "node:test";
import { connectionFor } from "./pg-test-db.js";

test("Postgres fixtures include CI credentials in the URL because the target drops inherited PG variables", () => {
  const connection = new URL(connectionFor({ database: "fixture" }, { env: {
    PGUSER: "ci@owner", PGPASSWORD: "p@ss:%#/word", PGPORT: "5433", PGHOST: "/tmp/pg socket",
  } }));
  assert.equal(decodeURIComponent(connection.username), "ci@owner");
  assert.equal(decodeURIComponent(connection.password), "p@ss:%#/word");
  assert.equal(connection.port, "5433");
  assert.equal(connection.searchParams.get("host"), "/tmp/pg socket");
});

test("the redaction fixture can use a dedicated login without changing the administrator's credentials", () => {
  const connection = new URL(connectionFor({ database: "fixture" }, {
    user: "fixture-owner", password: "PW-SENTINEL", env: { PGUSER: "postgres", PGPASSWORD: "administrator" },
  }));
  assert.equal(connection.username, "fixture-owner");
  assert.equal(connection.password, "PW-SENTINEL");
});
