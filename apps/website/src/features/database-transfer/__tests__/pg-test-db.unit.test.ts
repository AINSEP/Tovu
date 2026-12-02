import assert from "node:assert/strict";
import test from "node:test";

const cases = [
  { name: "defaults", env: {}, plain: "postgresql://la@localhost:5432/copy_fixture", secret: "postgresql://la:fixture-password@localhost:5432/copy_fixture" },
  { name: "overrides", env: { PGUSER: "ci_owner", PGPORT: "5544", PGHOST: "/tmp/pg socket&copy" },
    plain: "postgresql://ci_owner@localhost:5544/copy_fixture?host=%2Ftmp%2Fpg%20socket%26copy",
    secret: "postgresql://ci_owner:fixture-password@localhost:5544/copy_fixture?host=%2Ftmp%2Fpg%20socket%26copy" },
  { name: "empty host", env: { PGUSER: "socket_owner", PGPORT: "5545", PGHOST: "" },
    plain: "postgresql://socket_owner@localhost:5545/copy_fixture?host=",
    secret: "postgresql://socket_owner:fixture-password@localhost:5545/copy_fixture?host=" },
] satisfies Array<{ name: string; env: Partial<Record<"PGUSER" | "PGPORT" | "PGHOST", string>>; plain: string; secret: string }>;

for (const fixture of cases) {
  test(`connectionFor uses ${fixture.name} and adds credentials only when supplied`, async t => {
    const keys = ["PGUSER", "PGPORT", "PGHOST"] as const;
    const previous = keys.map(key => [key, process.env[key]] as const);
    t.after(() => {
      for (const [key, value] of previous) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    });
    for (const key of keys) delete process.env[key];
    Object.assign(process.env, fixture.env);
    // The fixture captures environment at module load; each case needs its own ESM instance.
    const url = new URL("./pg-test-db.js", import.meta.url);
    url.searchParams.set("connection-case", fixture.name);
    const { connectionFor }: typeof import("./pg-test-db.js") = await import(url.href);
    assert.equal(connectionFor("copy_fixture"), fixture.plain);
    assert.equal(connectionFor("copy_fixture", "fixture-password"), fixture.secret);
    assert.equal(connectionFor("copy_fixture", ""), fixture.secret.replace("fixture-password", ""));
  });
}
