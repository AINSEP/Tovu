import type { IncomingMessage, ServerResponse } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { timingSafeTokenMatch } from '@jini-ai/core';
import { launchCookieName, type LocalAccess } from '@tovu/contracts/local-access';
import { localAccessReply, localMcpConnection } from '@tovu/contracts/daemon-connection';
import { startupSecretEnvironment } from '../../../platform/secrets/startup-secrets.js';

type Request = { req: IncomingMessage };
type Mode = { localAccess: LocalAccess };
type ParentRequest = (payload: { operation: 'localAccess.set'; localAccess: LocalAccess } |
  { operation: 'localAccess.connection' }) => Promise<unknown>;

/** The launch secret remains present after IPC loss, so a disconnected site never becomes standalone. */
export function createSiteLocalAccess({ secret }: { secret: () => string | undefined }, _optional = {}) {
  let current: LocalAccess | undefined;
  let request: ParentRequest | undefined;
  return {
    owned: () => secret() !== undefined,
    mode: () => current,
    bind({ send }: { send: ParentRequest }) {
      request = send;
      current = undefined;
    },
    disconnect() {
      request = undefined;
      current = undefined;
    },
    apply({ localAccess }: Mode) {
      if (!request || !secret()) throw new Error('Missing Desktop launch');
      current = localAccess;
      return { localAccess };
    },
    async set({ localAccess }: Mode) {
      if (!request || !current) throw new Error('Desktop control unavailable');
      return localAccessReply.parse(await request({ operation: 'localAccess.set', localAccess }));
    },
    async connection() {
      if (!request || current !== 'locked') throw new Error('Desktop connection unavailable');
      return localMcpConnection.parse(await request({ operation: 'localAccess.connection' }));
    },
    hasCookie({ req }: Request) {
      const port = req.socket.localPort;
      const value = secret();
      if (!port || !value) return false;
      const prefix = launchCookieName({ port }) + '=';
      const matches = req.headers.cookie?.split(';').map(pair => pair.trim()).filter(pair => pair.startsWith(prefix));
      if (matches?.length !== 1) return false;
      return timingSafeTokenMatch({
        presented: matches[0]!.slice(prefix.length),
        expected: value,
        timingSafeEqual: ({ left, right }) => timingSafeEqual(left, right),
      });
    },
    appendCookie({ req, res }: Request & { res: ServerResponse }) {
      const port = req.socket.localPort;
      const value = secret();
      if (!port || !value || res.headersSent) return;
      const secure = 'encrypted' in req.socket && req.socket.encrypted ? '; Secure' : '';
      res.appendHeader('Set-Cookie', `${launchCookieName({ port })}=${value}; Path=/; HttpOnly; SameSite=Strict${secure}`);
    },
  };
}

export const siteLocalAccess = createSiteLocalAccess({
  secret: () => startupSecretEnvironment({ env: process.env }).TOVU_DESKTOP_LAUNCH_COOKIE,
});
