/** Fixed filenames owned by Tovu's coverage adapters; other cloud artifacts are left alone. */
/** @type {readonly string[]} */
export const TEST_EVIDENCE_FILES = ['test-results.tap', 'test-results.json', 'runner-stderr.txt', 'runner-result.json'];
/** @type {readonly string[]} */
export const SETUP_EVIDENCE_FILES = ['setup-result.json', 'setup-stdout.txt', 'setup-stderr.txt', 'setup-resources.json'];

/**
 * Each suite retains its native structured reporter; the report must not expect TAP from Vitest.
 * @param {{ suite: string }} input
 */
export function coverageEvidenceFiles({ suite }, _optional = {}) {
  return [suite === 'admin' ? 'test-results.json' : 'test-results.tap', 'runner-stderr.txt', 'runner-result.json'];
}
