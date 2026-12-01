import { describe, expect, it } from 'vitest';
import { securityApi } from '../security-ports';

describe('live security credential client', () => {
  it("exposes exactly the host client's 11 method names", () => {
    expect(Object.keys(securityApi).sort()).toEqual([
      'copyCredentials', 'createCustomCredential', 'createPublishCredential', 'deleteCustomCredential', 'deletePublishCredential',
      'listCredentialCopySources', 'listCustomCredentials', 'listPublishCredentials', 'updateCustomCredential', 'updatePublishCredential',
      'verifyPublishCredential',
    ]);
  });
});
