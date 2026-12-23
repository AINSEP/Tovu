/** Preload before test discovery so every worker inherits the same disposable bundled root.
 * Reuse the real package-selection fixture; no build, npm staging, or checkout output is needed.
 * Explicit roots remain available to tests that exercise custom bundles.
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { processComposedBundledSourceRoot } from '../../apps/website/src/features/agent-plugins/__tests__/fixtures/bundled-source-root.js';

if (process.env.TOVU_BUNDLED_AGENT_PLUGINS_DIR === undefined) {
  process.env.TOVU_BUNDLED_AGENT_PLUGINS_DIR = await processComposedBundledSourceRoot();
}

// In-memory route deps would otherwise read, and write into, the developer's own site folder.
if (process.env.TOVU_MEMORY_SITE_DIR === undefined) {
  const root = mkdtempSync(path.join(tmpdir(), 'tovu-test-site-'));
  process.env.TOVU_MEMORY_SITE_DIR = path.join(root, 'sites', 'tovu-dev');
  mkdirSync(process.env.TOVU_MEMORY_SITE_DIR, { recursive: true });
  process.on('exit', () => rmSync(root, { recursive: true, force: true }));
}
