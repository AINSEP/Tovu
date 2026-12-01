/** Fixture binding for the Jini operation using the production host ports. */
import { getPublishJobSnapshot as jobWithPorts } from '@jini-ai/devops/deploy/site/static-publish/publish-run';
import { staticPublishPorts } from '../adapter.js';

export function getPublishJobSnapshot(required: Omit<Parameters<typeof jobWithPorts>[0], 'deps'>, _options = {}) {
  return jobWithPorts({ ...required, deps: { publishJobs: staticPublishPorts.publishJobs } });
}
