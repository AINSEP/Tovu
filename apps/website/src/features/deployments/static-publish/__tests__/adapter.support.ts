/** Fixture binding for the Jini operation using the production host ports. */
import { publishStaticSite as publishWithPorts, type StaticPublishInput } from '@jini-ai/devops/deploy/site/static-publish/adapter';
import { staticPublishPorts, type StaticPublishDeps } from '../adapter.js';

export function publishStaticSite(deps: StaticPublishDeps, input: StaticPublishInput) {
  return publishWithPorts({ ...deps, ...staticPublishPorts }, input);
}
