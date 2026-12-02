/** Fixture binding for the Jini operation using the production host ports. */
import { verifySubmittedPublishCredential as submittedWithPorts } from '@jini-ai/devops/deploy/site/static-publish/verify';
import { verificationPorts } from '../verify.js';

export function verifySubmittedPublishCredential(required: Omit<Parameters<typeof submittedWithPorts>[0], 'deps'> & {
  deps: Omit<Parameters<typeof submittedWithPorts>[0]['deps'], keyof typeof verificationPorts>;
}, _options = {}) {
  return submittedWithPorts({ ...required, deps: { ...required.deps, ...verificationPorts } });
}
