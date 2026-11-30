import assert from "node:assert/strict";
import test from "node:test";
import type { Request } from "express";
import { isLocalAdminRequest } from "../local-admin-request.js";

function request({ localAddress = "127.0.0.1", remoteAddress = "127.0.0.1", protocol = "http", headers = { host: "localhost:303" } }: {
  localAddress?: string; remoteAddress?: string; protocol?: string; headers?: Record<string, string>;
}, _options = {}): Request {
  return { socket: { localAddress, remoteAddress }, protocol, headers,
    get: (name: string) => headers[name.toLowerCase()],
  } as unknown as Request;
}

for (const address of ["127.0.0.1", "::1", "::ffff:127.0.0.1"]) {
  test(`local request admits loopback sockets ${address} and a matching origin`, () => {
    assert.equal(isLocalAdminRequest({ req: request({ localAddress: address, remoteAddress: address,
      headers: { host: "localhost:303", origin: "http://localhost:303" } }) }), true);
  });
}

for (const socket of ["localAddress", "remoteAddress"] as const) {
  test(`a missing ${socket} refuses an otherwise local request`, () => {
    const req = request({});
    Object.defineProperty(req.socket, socket, { value: undefined });
    assert.equal(isLocalAdminRequest({ req }), false);
  });
}

test("a Host containing a path cannot gain local access through URL normalization", () => {
  assert.equal(isLocalAdminRequest({ req: request({ headers: { host: "localhost:303/path" } }) }), false);
});
