// @vitest-environment node

import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, sep } from 'node:path';
import { expect, it } from 'vitest';
import { adminControlApproval } from '@tovu/headless';
import { THEME_FILE_GROUPS } from '../../themes/hooks/use-theme-explore.hooks';

// Scan publications in host source and the editor's rendered contracts. A new literal handle
// needs a policy entry even if the current fallback already prompts for it.
function sourceHandles({ source }: { source: string }): string[] {
  const handles = source.matchAll(/(?:\bhandle:\s*|\bagentHandle\s*[:=]\s*|\bdata-agent-element\s*=\s*|["\x27]data-agent-element["\x27]:\s*)["']([a-z][a-z0-9-]*)["']/g);
  return [...handles].map(match => match[1]!);
}

function literalHostHandles(): string[] {
  const root = new URL('../../../', import.meta.url);
  const files = readdirSync(root, { recursive: true, withFileTypes: true });
  return files.filter(file => file.isFile() && /\.(?:tsx?|snap)$/.test(file.name)
    && !file.name.startsWith('.') && (!file.parentPath.split(sep).includes('__tests__') || file.name.endsWith('.snap')))
    .flatMap(file => sourceHandles({ source: readFileSync(join(file.parentPath, file.name), 'utf8') }));
}

it('classifies literal admin handles and the controls emitted by editor snapshots', () => {
  const handles = literalHostHandles();
  expect(handles.length).toBeGreaterThan(0);
  expect([...new Set(handles)].filter(handle => adminControlApproval({ handle }) === undefined).sort()).toEqual([]);
});

it('classifies literal handles supplied by the shared editor, installer and trash screens', () => {
  const resolve = createRequire(import.meta.url).resolve;
  const components = [
    '@jini-ai/admin/pages/PageEditor',
    '@jini-ai/admin/pages/Pages',
    '@jini-ai/admin/screens/dashboard/Dashboard',
    '@jini-ai/admin/screens/plugins/AddPluginPanel',
    '@jini-ai/admin/screens/plugins/Plugins',
    '@jini-ai/admin/screens/skills/SkillInstallConfirmation',
    '@jini-ai/admin/screens/trash/Trash',
  ];
  const handles = components.flatMap(component => sourceHandles({ source: readFileSync(resolve(component), 'utf8') }));
  expect(handles.length).toBeGreaterThan(0);
  expect([...new Set(handles)].filter(handle => adminControlApproval({ handle }) === undefined).sort()).toEqual([]);
});

it('classifies per-row controls and the live theme explorer tab keys', () => {
  const handles = [
    'theme-page-row-sample-edit', 'theme-page-row-sample-view-live', 'theme-page-row-sample-publish',
    'theme-page-row-sample-menu', 'themes-card-sample-preview', 'themes-card-sample-activate',
    'themes-card-sample-explore', 'themes-card-sample-menu', 'themes-held-back-sample-check',
    'themes-held-back-sample-restore', 'theme-explore-file-sample-menu', 'sites-export-1-copy',
    'sites-export-1-download', 'sites-export-1-revoke', 'sites-import-1-finish', 'sites-import-1-open',
    'sites-create-token-sample', 'plugins-row-sample-remove-confirm', 'agent-plugin-row-sample-update-install',
    ...THEME_FILE_GROUPS.map(({ key }) => `theme-explore-group-${key}`),
  ];
  expect(handles.filter(handle => adminControlApproval({ handle }) === undefined)).toEqual([]);
});
