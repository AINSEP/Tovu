import { expect, it, vi } from 'vitest';

// Let Vitest transform the dependency graph during collection, as for static imports.
// Reset the module cache before each order so initialization runs from scratch.
vi.resetModules();
const registry = vi.fn();
vi.doMock('../modules.hooks', async importOriginal => {
  registry();
  return importOriginal<typeof import('../modules.hooks')>();
});
await import('../security-module.hooks');
vi.doUnmock('../modules.hooks');

it('loads security without importing the host module registry', () => {
  expect(registry).not.toHaveBeenCalled();
});

for (const first of ['security', 'registry']) {
  vi.resetModules();
  if (first === 'security') await import('../security-module.hooks');
  else await import('../modules.hooks');
  const security = await import('../security-module.hooks');
  const modules = await import('../modules.hooks');
  it(`cold imports both modules starting with ${first}`, () => {
    expect(security.SecurityModulePanel).toBeTypeOf('function');
    expect(modules.createHostAdminScope).toBeTypeOf('function');
    expect(modules.useModulePanel).toBeTypeOf('function');
  });
}
