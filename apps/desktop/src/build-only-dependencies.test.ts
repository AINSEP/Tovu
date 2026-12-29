/** electron-builder packs every production dependency into app.asar, so a library only the screen
 * build uses must be a devDependency: Vite has already inlined it into dist/renderer. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

/** Not imported by the main process, preload or child processes. react, react-dom and jszip are not
 * listed: packaged Jini packages load or require them at run time. */
const BUILD_ONLY = [
  '@mcp-ui/client',
  '@radix-ui/react-checkbox',
  '@radix-ui/react-label',
  '@radix-ui/react-radio-group',
  '@radix-ui/react-select',
  '@radix-ui/react-slot',
];

test('build-only libraries stay out of the desktop production dependencies', () => {
  const manifest = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.deepEqual(BUILD_ONLY.filter(name => name in manifest.dependencies), [], 'move these to devDependencies');
  assert.deepEqual(BUILD_ONLY.filter(name => !(name in manifest.devDependencies)), [], 'the screen build still needs these');
});
