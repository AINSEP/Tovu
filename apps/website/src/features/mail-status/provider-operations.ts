import { bindMailProviderCredentials } from "@jini-ai/user-management/mail/status/host-bindings";
import { createCustomCredential, describeCredential, updateCustomCredential, type CustomCredentialWriteDeps } from "#src/features/custom-credentials/index";

export const { planMailProviderCredential, saveMailProviderCredential } = bindMailProviderCredentials<CustomCredentialWriteDeps>({
  category: "ops",
  credentialsFrom: ({ credentials }) => ({
    create: input => createCustomCredential(credentials, input),
    describe: input => describeCredential(credentials, input),
    update: input => updateCustomCredential(credentials, input),
  }),
});
