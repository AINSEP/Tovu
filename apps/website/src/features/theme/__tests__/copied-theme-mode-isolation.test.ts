import assert from 'node:assert/strict';
import test from 'node:test';
import { runThemeToggle, themeToggleScriptPath } from './theme-toggle-vm-harness.fixture.js';

// why: owner decision 2026-11-30 — revisiting either copy must restore its own saved mode.
for (const [themeId, suffix] of [['tovu-starter', 'mode'], ['tovu-theme', 'relay']] as const) {
  test(`${themeId}: switching between two copies preserves each visitor preference`, () => {
    const scriptPath = themeToggleScriptPath({ tree: 'static', themeId });
    const originalKey = `${themeId}:${suffix}`;
    const firstKey = `first-copy:${suffix}`;
    const secondKey = `second-copy:${suffix}`;
    const first = runThemeToggle({
      scriptPath,
      scriptSrc: 'https://site.example/theme-assets/first-copy/scripts/theme-toggle.js?v=1',
      seeded: { [originalKey]: 'light', [firstKey]: 'dark', [secondKey]: 'light' },
    });
    assert.deepEqual(first.reads, [firstKey]);
    assert.deepEqual(first.writes, [[firstKey, 'light']], 'the first copy toggles its saved dark mode');
    const second = runThemeToggle({
      scriptPath,
      scriptSrc: 'https://site.example/preview/theme-assets/second-copy/scripts/theme-toggle.js#toggle',
      seeded: Object.fromEntries(first.store),
    });
    assert.deepEqual(second.reads, [secondKey]);
    assert.deepEqual(second.writes, [[secondKey, 'dark']], 'the second copy toggles its saved light mode');
    assert.equal(second.store.get(firstKey), 'light', 'switching themes preserves the first copy choice');
    assert.equal(second.store.get(originalKey), 'light', 'neither copy changes the stock theme choice');
  });
}
