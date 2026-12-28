import assert from "node:assert/strict";
import net from "node:net";
import { test } from "node:test";

import pg from "pg";

import { preferredConnectionString } from "../connection-settings.js";

/**
 * @file Connection settings added when a new Postgres connection string is first saved.
 *
 * Outcome Matrix:
 *   Given a server that accepts the stricter settings  -> they are appended, the rest of the string untouched
 *   Given a server that accepts only the looser ones   -> those are appended, after the stricter ones were tried
 *   Given a server that accepts neither, or is gone    -> the string is returned as given
 *   Given a string that already chooses them           -> returned as given, the server is never tried
 */

const BASE = "postgresql://owner:p%40ss@db.example.test:5432/site";
const STRICT = "sslmode=verify-full";
const ADDED = "uselibpqcompat=true&sslmode=require";
const env = {};

test("the stricter settings are appended when the server accepts them, and nothing looser is tried", async () => {
  const tried: string[] = [];
  const connects = async ({ connectionString }: { connectionString: string }) => { tried.push(connectionString); return true; };
  assert.equal(await preferredConnectionString({ connectionString: BASE }, { connects, env }), `${BASE}?${STRICT}`);
  assert.equal(await preferredConnectionString({ connectionString: `${BASE}?application_name=x` }, { connects, env }),
    `${BASE}?application_name=x&${STRICT}`);
  assert.deepEqual(tried, [`${BASE}?${STRICT}`, `${BASE}?application_name=x&${STRICT}`]);
});

test("settings the server accepts are appended without rewriting the rest, after the stricter ones were refused", async () => {
  const tried: string[] = [];
  const connects = async ({ connectionString }: { connectionString: string }) => { tried.push(connectionString); return connectionString.includes("uselibpqcompat"); };
  assert.equal(await preferredConnectionString({ connectionString: BASE }, { connects, env }), `${BASE}?${ADDED}`);
  assert.equal(await preferredConnectionString({ connectionString: `${BASE}?application_name=x` }, { connects, env }),
    `${BASE}?application_name=x&${ADDED}`);
  assert.deepEqual(tried, [`${BASE}?${STRICT}`, `${BASE}?${ADDED}`, `${BASE}?application_name=x&${STRICT}`, `${BASE}?application_name=x&${ADDED}`]);
});

test("the stricter settings check the server's certificate in the installed driver, the looser ones do not", () => {
  // The parsed options are the driver's own answer; its typings do not declare them.
  const options = (query: string) => (new pg.Client({ connectionString: `${BASE}?${query}` }) as unknown as { connectionParameters: { ssl: unknown } }).connectionParameters.ssl;
  assert.deepEqual(options(STRICT), {}, "no option relaxes the default check");
  assert.deepEqual(options(ADDED), { rejectUnauthorized: false }, "the looser settings are the only ones that relax it");
});

test("a server that accepts neither leaves the string as given", async () => {
  const tried: string[] = [];
  const connects = async ({ connectionString }: { connectionString: string }) => { tried.push(connectionString); return false; };
  assert.equal(await preferredConnectionString({ connectionString: BASE }, { connects, env }), BASE);
  assert.equal(tried.length, 2, "both forms are tried, one after the other");
});

test("a string or environment that already chooses is never changed or tried", async () => {
  const connects = async () => assert.fail("must not be tried");
  for (const query of ["sslmode=disable", "sslmode=verify-full", "ssl=true", "sslrootcert=/ca.pem", "sslcert=/c.pem", "sslkey=/k.pem",
    "sslnegotiation=direct", "uselibpqcompat=true"]) {
    assert.equal(await preferredConnectionString({ connectionString: `${BASE}?${query}` }, { connects, env }), `${BASE}?${query}`);
  }
  assert.equal(await preferredConnectionString({ connectionString: BASE }, { connects, env: { PGSSLMODE: "disable" } }), BASE);
  for (const other of ["not a url", "socket:/var/run/postgresql?db=site", `${BASE}#part`]) {
    assert.equal(await preferredConnectionString({ connectionString: other }, { connects, env }), other);
  }
});

test("a real server that declines, and one that is gone, both leave the string as given", async () => {
  // Answers the Postgres encryption request with "N" (not offered).
  const server = net.createServer(socket => { socket.on("error", () => {}); socket.once("data", () => socket.write("N")); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const connectionString = `postgresql://owner:pw@127.0.0.1:${(server.address() as net.AddressInfo).port}/site`;
  try {
    assert.equal(await preferredConnectionString({ connectionString }, { env }), connectionString);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
  assert.equal(await preferredConnectionString({ connectionString }, { env }), connectionString);
});
