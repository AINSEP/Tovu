import { getPublishRunSnapshot as snapshotWithPorts,
  startPublishRun as startWithPorts } from '@jini-ai/devops/deploy/site/static-publish/publish-run';
import { staticPublishPorts, type StaticPublishDeps } from './adapter.js';

export function getPublishRunSnapshot() {
  return snapshotWithPorts({ publishJobs: staticPublishPorts.publishJobs });
}
export function startPublishRun(required: Omit<Parameters<typeof startWithPorts>[0], 'deps'> & { deps: StaticPublishDeps },
  optional: Parameters<typeof startWithPorts>[1] = {}) {
  return startWithPorts({ ...required, deps: { ...required.deps, ...staticPublishPorts } }, optional);
}
