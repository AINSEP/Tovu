/**
 * @file Public surface for the `source-control` feature (structural mirror of
 * `features/deployments/publish-credentials/index.ts`).
 */


export { createSourceControlCredential, SOURCE_CONTROL_CREDENTIAL_DEPS, updateSourceControlCredential } from "./store.js";

export { InMemorySourceControlCredentialSetRepo } from "./repo.memory.js";

export { bindSourceControlWritePort } from "./write-port.js";
