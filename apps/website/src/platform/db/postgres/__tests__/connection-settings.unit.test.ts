import assert from "node:assert/strict";
import net from "node:net";
import { test } from "node:test";

import { preferredConnectionString } from "../connection-settings.js";

/**
 * @file Connection settings added when a new Postgres connection string is first saved.
 *
 * Outcome Matrix:
 *   Given a server that accepts the settings           -> they are appended, the rest of the string untouched
 *   Given a server that does not, or cannot be reached -> the string is returned as given
 *   Given a string that already chooses them           -> returned as given, the server is never tried
 */

const BASE = "postgresql://owner:p%40ss@db.example.test:5432/site";
const ADDED = "uselibpqcompat=true&sslmode=require";
const env = {};

test("settings the server accepts are appended without rewriting the rest", async () => {
  const tried: string[] = [];
  const connects = async ({ connectionString }: { connectionString: string }) => { tried.push(connectionString); return true; };
  assert.equal(await preferredConnectionString({ connectionString: BASE }, { connects, env }), `${BASE}?${ADDED}`);
  assert.equal(await preferredConnectionString({ connectionString: `${BASE}?application_name=x` }, { connects, env }),
    `${BASE}?application_name=x&${ADDED}`);
  assert.deepEqual(tried, [`${BASE}?${ADDED}`, `${BASE}?application_name=x&${ADDED}`]);
});

test("a server that does not accept them leaves the string as given", async () => {
  assert.equal(await preferredConnectionString({ connectionString: BASE }, { connects: async () => false, env }), BASE);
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
