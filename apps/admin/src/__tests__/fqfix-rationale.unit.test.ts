import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { expect, it } from 'vitest';

// Documentation-only regressions: pin the rationale to its owning code, not merely somewhere
// in a file. Behavioral cache tests cover the execution; these preserve the requested why notes.
const require = createRequire(import.meta.url);
// Published Jini packages ship commented JavaScript in dist, without the checkout's src tree.
const read = (file: string) => readFileSync(file.startsWith('@jini-ai/') ? require.resolve(file) : path.resolve(__dirname, '..', file), 'utf8');
// The Dashboard's advisory site-key rationale moved with its hook to `@jini-ai/admin`
// (`screens/dashboard/__tests__/dashboard-rationale.unit.test.ts` pins it there).
it('keeps the non-static tier explanation beside the template query enablement', () => {
  const source = read('components/TemplateSource/use-template-source.hooks.ts');
  expect(source).toContain('// Nothing to fetch — the caller renders the tier explanation instead for non-static themes.\n  const query = useFetchQuery(');
  expect(source).toContain('enabled: themeTier === "static"');
});
it.each([
  'features/dashboard/hooks/use-dashboard.hooks.ts', 'features/posts/hooks/use-posts.hooks.ts',
  'features/pages/hooks/use-pages.hooks.ts', '@jini-ai/admin/recovery/hooks/use-recovery.hooks',
  'hooks/use-admin-locale.hooks.ts', 'hooks/admin-locale-dependencies.hooks.ts',
  'components/WidgetPickerDialog/WidgetPickerDialog.hooks.tsx', 'components/TemplateSource/use-template-source.hooks.ts',
])('removes detached descriptions of replaced read lifecycles in %s', file => {
  expect(read(file)).not.toContain('Read-lifecycle rationale retained from the preceding implementation');
});
