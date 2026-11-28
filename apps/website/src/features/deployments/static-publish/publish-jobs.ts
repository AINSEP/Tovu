import { createPublishJobStore } from '@jini-ai/devops/deploy';
import type { StaticPublishOutcome } from '@jini-ai/devops/deploy/site/static-publish/types';

export const publishJobs = createPublishJobStore<StaticPublishOutcome>({});
