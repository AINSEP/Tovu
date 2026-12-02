import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Request } from 'express';
import { isLocalAdminRequest } from '../local-admin-request.js';

type Input = {
  localAddress?: string;
  remoteAddress?: string;
  host?: string;
  origin?: string;
  protocol?: string;
  headers?: Record<string, string>;
};

// Socket addresses cannot be omitted on a live loopback connection. Model only the Request
// fields this predicate consumes, so missing transport evidence can be tested independently.
function requestFor({ localAddress, remoteAddress, host, origin, protocol, headers }: Input, _optional = {}): Request {
  return {
    socket: { localAddress, remoteAddress }, protocol, headers: { host, ...headers },
    get: (name: string) => ({ host, origin })[name as 'host' | 'origin'],
  } as unknown as Request;
}

const local: Input = {
  localAddress: '127.0.0.1', remoteAddress: '127.0.0.1',
  host: 'localhost:4317', origin: 'http://localhost:4317', protocol: 'http',
};

const cases: ReadonlyArray<{ name: string; input: Input; allowed: boolean }> = [
  { name: 'same-origin loopback browser', input: {}, allowed: true },
  { name: 'loopback client without Origin', input: { origin: undefined }, allowed: true },
  { name: 'IPv4-mapped loopback sockets', input: { localAddress: '::ffff:127.0.0.1', remoteAddress: '::ffff:127.0.0.1' }, allowed: true },
  { name: 'IPv6 loopback listener', input: { localAddress: '::1', remoteAddress: '::1', host: '[::1]:4317', origin: 'http://[::1]:4317' }, allowed: true },
  { name: 'missing local address', input: { localAddress: undefined }, allowed: false },
  { name: 'missing remote address', input: { remoteAddress: undefined }, allowed: false },
  { name: 'non-loopback listener', input: { localAddress: '192.0.2.10' }, allowed: false },
  { name: 'remote caller with spoofed local Host', input: { remoteAddress: '192.0.2.20' }, allowed: false },
  { name: 'empty Forwarded marker', input: { headers: { forwarded: '' } }, allowed: false },
  { name: 'empty X-Forwarded marker', input: { headers: { 'x-forwarded-host': '' } }, allowed: false },
  { name: 'ordinary header', input: { headers: { accept: 'application/json' } }, allowed: true },
  { name: 'foreign Host', input: { host: 'evil.test:4317', origin: 'http://evil.test:4317' }, allowed: false },
  { name: 'Host containing credentials', input: { host: 'user@localhost:4317' }, allowed: false },
  { name: 'noncanonical Host', input: { host: 'LOCALHOST:4317' }, allowed: false },
  { name: 'malformed Host', input: { host: '[' }, allowed: false },
  { name: 'missing Host', input: { host: undefined }, allowed: false },
  { name: 'foreign Origin', input: { origin: 'http://evil.test:4317' }, allowed: false },
  { name: 'different origin port', input: { origin: 'http://localhost:4318' }, allowed: false },
  { name: 'different origin scheme', input: { origin: 'https://localhost:4317' }, allowed: false },
  { name: 'empty Origin', input: { origin: '' }, allowed: false },
  { name: 'unsupported protocol', input: { protocol: 'ftp', origin: 'ftp://localhost:4317' }, allowed: false },
];

for (const { name, input, allowed } of cases) {
  test(`local admin admission: ${name}`, () => {
    assert.equal(isLocalAdminRequest({ req: requestFor({ ...local, ...input }) }), allowed);
  });
}
