import { act, cleanup, render, screen } from "@/__tests__/render-with-jini-kits";
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FetchQueryProvider } from '@/__tests__/fetch-query-provider.test-helper';
import { createMemoryFormsApi } from '@jini-ai/admin/forms/adapters/memory';
import { FormEditor } from '@jini-ai/admin/screens/forms';
import { createHostAdminScope } from '../modules.hooks';
import { AdminModulesContext } from '../module-context';
import { formsMount } from '../panel-mounts';
import { formsEvents } from '../forms-ports';
import { formsCatalog } from '../forms-catalog-ports';

/**
 * @file Leaving a form's editor and coming back inside the app, as the admin's own navigation does, shows the
 * form again. The editor once stayed on "Loading form…" on a second visit until the page was reloaded.
 */

const scopes: ReturnType<typeof createHostAdminScope>[] = [];
afterEach(() => {
  cleanup();
  for (const scope of scopes.splice(0)) { scope.admin.dispose(); scope.overlays.dispose(); }
  window.history.replaceState(null, '', '/');
});

const stamp = '2026-10-07T00:00:00Z';
const formFor = (id: string, slug: string, name: string) => ({ id, name, slug, fields: [{ id: 'email', label: 'Email', type: 'email', required: true }], notify: { enabled: false, recipients: [] }, status: 'active', createdAt: stamp, updatedAt: stamp });

function fixture() {
  const api = createMemoryFormsApi({}, { forms: [formFor('f1', 'contact', 'Contact'), formFor('f2', 'signup', 'Signup')] });
  const useAdminLocaleHook = () => 'en';
  const runtime = createHostAdminScope({ permissions: ['*'], useAdminLocaleHook }, { formsPorts: { formsApi: api, formsCatalog, formsTrash: api.trash, formsEvents, formsNavigation: { navigate: () => {} } } });
  scopes.push(runtime);
  // The provider stays mounted across visits, as the app's does, so a second visit meets the first visit's cache.
  const editor = (formId: string | null) => (
    <FetchQueryProvider><AdminModulesContext.Provider value={runtime}>
      {formId === null ? <p>Another screen</p> : <FormEditor formId={formId} tab="fields" {...formsMount({ useAdminLocaleHook })} />}
    </AdminModulesContext.Provider></FetchQueryProvider>
  );
  return { editor };
}

describe('Forms editor re-entry', () => {
  it('shows the form again when the editor is closed and opened a second time with the same scope', async () => {
    const { editor } = fixture();
    const view = render(editor('contact'));
    // The first render lazy-loads the editor bundle. Measure form loading after imports settle.
    await act(() => vi.dynamicImportSettled());
    expect(await screen.findByLabelText('Name')).toHaveValue('Contact');
    view.rerender(editor(null));
    expect(screen.getByText('Another screen')).toBeInTheDocument();
    view.rerender(editor('contact'));
    expect(await screen.findByLabelText('Name')).toHaveValue('Contact');
    expect(screen.queryByText('Loading form…')).toBeNull();
  });

  it('shows the next form when the open editor is pointed at another form and then back', async () => {
    const { editor } = fixture();
    const view = render(editor('contact'));
    expect(await screen.findByLabelText('Name')).toHaveValue('Contact');
    view.rerender(editor('signup'));
    expect(await screen.findByDisplayValue('Signup')).toBeInTheDocument();
    view.rerender(editor('contact'));
    expect(await screen.findByDisplayValue('Contact')).toBeInTheDocument();
    expect(screen.queryByText('Loading form…')).toBeNull();
  });
});
