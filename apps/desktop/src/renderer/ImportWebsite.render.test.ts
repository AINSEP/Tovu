/**
 * @file The Import page rendered from its own module: the two sources, grouped under their own
 * headings with explanations as tooltips, an address button that waits for an address, and an error
 * with Copy details that leaves what was typed in place.
 */
import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { createElement } from 'react';
import { act, dom, mount, type TestContext } from './app/component-harness.js';
import { closeHost } from './app-render-harness.js';
import { ImportWebsite, type ImportWebsiteProps } from './ImportWebsite.js';

after(closeHost);

function render(t: TestContext, props: Partial<ImportWebsiteProps> = {}) {
  const calls: string[] = [];
  const view = mount({ t, element: createElement(ImportWebsite, {
    shown: true,
    onBack: () => { calls.push('back'); },
    adding: false,
    onChooseFolder: async () => { calls.push('folder'); },
    onDropFolder: async (folder: string) => { calls.push(`drop:${folder}`); },
    onImportArchive: async (source) => { calls.push(`archive:${JSON.stringify(source)}`); },
    onRefuse: (message: string) => { calls.push(`refuse:${message}`); },
    address: '',
    onAddressChange: (address: string) => { calls.push(`address:${address}`); },
    importing: false,
    archiveRun: 'none',
    onCancelImport: () => { calls.push('cancel-import'); },
    onPageOpen: () => { calls.push('page-open'); return () => { calls.push('page-closed'); }; },
    onImportAddress: async () => { calls.push('import'); },
    failure: null,
    addError: null,
    addDetails: null,
    ...props,
  }) });
  return { ...view, calls };
}

/** The address field, found by its label: the drop zone's own file input now comes first on the page. */
function addressInput(view: ReturnType<typeof render>): HTMLInputElement | null {
  return view.all({ selector: 'label' }).find((label) => label.textContent?.includes('Website address'))?.querySelector('input') ?? null;
}

test('ImportWebsite: files first, then the web address, explained by tooltips; no back link, label or second title', (t) => {
  const view = render(t);
  assert.deepEqual(view.all({ selector: 'h3' }).map((h) => h.textContent), ['From your computer', 'From the web']);
  assert.equal(view.all({ selector: 'h2' }).length, 0, 'the header carries the one title');
  assert.deepEqual(view.all({ selector: 'p' }).map((p) => p.textContent), ['From a folder, a .tovu.zip, or a web address.'], 'the subtitle is the only sentence');
  assert.equal(view.container.querySelectorAll('.info-tip').length, 3, 'one beside the subtitle, one per source');
  assert.ok(!view.byText({ text: '← All websites' }) && !view.byText({ text: 'Existing website' }) && !view.byText({ text: 'Where is it now?' }));
  assert.equal(view.byText({ text: 'Import as a new site' })?.hasAttribute('disabled'), true, 'nothing to import until an address is typed');
});

test('ImportWebsite: folder help explains changes on startup and limits the unchanged promise to the archive', (t) => {
  const view = render(t);
  const tips = view.all({ selector: '.info-tip' }).map(tip => tip.getAttribute('aria-label') ?? '');
  assert.ok(tips[0]?.includes('starts automatically'), 'the overview discloses automatic startup');
  assert.ok(tips[1]?.includes('starts in that folder'), 'adding a folder uses the existing website in place');
  assert.ok(tips[1]?.includes('may update its files'), 'startup can migrate an existing website');
  assert.ok(tips[1]?.includes('The ZIP file is not changed.'), 'the archive alone stays unchanged');
  for (const tip of tips) assert.equal(tip.includes('The original is not changed.'), false);
});

test('ImportWebsite: the shared drop zone holds both Choose buttons, and its own picker routes a .zip by its real path', async (t) => {
  const view = render(t);
  const zone = view.container.querySelector('.import-zone')!;
  assert.ok(zone.querySelector('.jini-file-dropzone__zone'), 'the @jini-ai/ui FileDropzone');
  assert.deepEqual([...zone.querySelectorAll('.import-actions button')].map((b) => b.textContent), ['Choose folder…', 'Choose file…']);
  await view.click({ el: view.byText({ text: 'Choose file…' }) });
  assert.equal(view.calls.at(-1), 'archive:{"pick":true}');
  const input = zone.querySelector<HTMLInputElement>('input[type="file"]')!;
  const picked = new File(['x'], 'a.png');
  Object.defineProperty(input, 'files', { value: [picked], configurable: true });
  // jsdom's own Event: Node's global one is from another realm, and jsdom's dispatchEvent refuses it.
  await act(async () => { input.dispatchEvent(new dom.window.Event('change', { bubbles: true })); });
  assert.match(view.calls.at(-1)!, /^refuse:.*website folder or a \.tovu\.zip/);
});

test('ImportWebsite: each button reaches its own source, and Cancel goes back', async (t) => {
  const view = render(t, { address: 'example.com' });
  await view.click({ el: view.byText({ text: 'Choose folder…' }) });
  await view.click({ el: view.byText({ text: 'Import as a new site' }) });
  await view.click({ el: view.byText({ text: 'Cancel' }) });
  assert.deepEqual(view.calls, ['page-open', 'folder', 'import', 'back']);
  await view.type({ input: addressInput(view)!, value: 'x.org' });
  assert.equal(view.calls.at(-1), 'address:x.org');
});

test('ImportWebsite: working disables both sources and says so on the button that was pressed', (t) => {
  const importing = render(t, { address: 'example.com', importing: true });
  assert.equal(importing.byText({ text: 'Importing…' })?.hasAttribute('disabled'), true);
  assert.equal(importing.byText({ text: 'Choose folder…' })?.hasAttribute('disabled'), true);
  assert.equal(addressInput(importing)?.hasAttribute('disabled'), true);
  const adding = render(t, { adding: true });
  assert.equal(adding.byText({ text: 'Adding…' })?.hasAttribute('disabled'), true);
});

test('ImportWebsite: a failure shows its words and a Copy details button; the address stays in the field', (t) => {
  const view = render(t, { address: 'example.com', failure: { message: "Couldn't create a website for that address.", details: 'EACCES' } });
  assert.equal(view.container.querySelector('[role="alert"]')?.textContent, "Couldn't create a website for that address.");
  assert.ok(view.byText({ text: 'Copy details' }));
  assert.equal(addressInput(view)?.value, 'example.com');
  const folder = render(t, { addError: 'That folder is not a Tovu site.', addDetails: '' });
  assert.ok(folder.container.querySelector('[role="alert"]'));
  assert.ok(!folder.byText({ text: 'Copy details' }), 'no details, no button');
});

test('ImportWebsite: not shown renders nothing', (t) => {
  assert.equal(render(t, { shown: false }).container.textContent, '');
});

test('ImportWebsite: while an archive imports, Cancel stops the import instead of hiding the page', async (t) => {
  const view = render(t, { importing: true, archiveRun: 'running' });
  await view.click({ el: view.byText({ text: 'Cancel' }) });
  assert.equal(view.calls.at(-1), 'cancel-import');
  assert.equal(view.calls.includes('back'), false);
});

test('ImportWebsite: once asked to stop, Cancel says so and cannot be pressed twice', (t) => {
  const view = render(t, { importing: true, archiveRun: 'cancelling' });
  assert.equal(view.byText({ text: 'Cancelling…' })?.hasAttribute('disabled'), true);
});

test('ImportWebsite: Cancel is disabled while a live address makes its site, which cannot be stopped', (t) => {
  const view = render(t, { importing: true, archiveRun: 'none', address: 'example.com' });
  assert.equal(view.byText({ text: 'Cancel' })?.hasAttribute('disabled'), true);
});

test('ImportWebsite: tells its owner when the page opens, and not while it is hidden', (t) => {
  const hidden = render(t, { shown: false });
  assert.deepEqual(hidden.calls, []);
  assert.equal(render(t).calls[0], 'page-open');
});

test('Copy details writes the full diagnostic rather than the inline summary', async (t) => {
  const previous = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  const copies: string[] = [];
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
    writeText: async (text: string) => { copies.push(text); },
  } });
  t.after(() => {
    if (previous) Object.defineProperty(navigator, 'clipboard', previous);
    else Reflect.deleteProperty(navigator, 'clipboard');
  });
  const detail = 'EACCES\nThe target could not be opened.';
  const view = render(t, { failure: { message: 'Could not import this website.', details: detail } });
  assert.deepEqual(copies, []);
  await view.click({ el: view.byText({ text: 'Copy details' }) });
  assert.deepEqual(copies, [detail]);
  assert.equal(view.byText({ text: 'Copied' })?.textContent, 'Copied');
  assert.equal(view.container.querySelector('[role="alert"]')?.textContent, 'Could not import this website.');
});

/** The picker's one file, through jsdom's own change event (see the drop-zone test above). */
async function pickFile(view: ReturnType<typeof render>, file: File): Promise<void> {
  const input = view.container.querySelector<HTMLInputElement>('.import-zone input[type="file"]')!;
  Object.defineProperty(input, 'files', { value: [file], configurable: true });
  await act(async () => { input.dispatchEvent(new dom.window.Event('change', { bubbles: true })); });
}

test('ImportWebsite: a .zip from the zone\'s own picker imports by the path the desktop bridge reports', async (t) => {
  const seen: string[] = [];
  const previous = window.tovuRunner;
  window.tovuRunner = { getPathForFile: (file: File) => { seen.push(file.name); return '/srv/exports/site.tovu.zip'; } } as never;
  t.after(() => { window.tovuRunner = previous; });
  const view = render(t);
  await pickFile(view, new File(['x'], 'site.tovu.zip'));
  assert.deepEqual(seen, ['site.tovu.zip']);
  assert.equal(view.calls.at(-1), 'archive:{"file":"/srv/exports/site.tovu.zip"}');
});

test('ImportWebsite: a .zip picked with no desktop bridge has no path, so it is refused rather than imported', async (t) => {
  const previous = window.tovuRunner;
  window.tovuRunner = undefined;
  t.after(() => { window.tovuRunner = previous; });
  const view = render(t);
  await pickFile(view, new File(['x'], 'site.tovu.zip'));
  assert.ok(!view.calls.some((call) => call.startsWith('archive:')), view.calls.join(' | '));
  assert.equal(view.calls.at(-1), "refuse:Tovu couldn't tell where that file is. Use Choose file instead.");
});

test('ImportWebsite: a folder dropped on the page imports that folder by its real path', async (t) => {
  const previous = window.tovuRunner;
  window.tovuRunner = { getPathForFile: () => '/srv/sites/acme' } as never;
  t.after(() => { window.tovuRunner = previous; });
  const view = render(t);
  const page = view.container.querySelector('section[aria-label="Import a website"]')!;
  const drop = new dom.window.Event('drop', { bubbles: true, cancelable: true });
  Object.defineProperty(drop, 'dataTransfer', { value: {
    items: [{ kind: 'file', webkitGetAsEntry: () => ({ isDirectory: true }) }],
    files: [new File([], 'acme')],
  } });
  await act(async () => { page.dispatchEvent(drop); });
  assert.equal(drop.defaultPrevented, true, 'the browser does not open the dropped folder');
  assert.equal(view.calls.at(-1), 'drop:/srv/sites/acme');
});

test('ImportWebsite: dragging over the page marks the drop zone and accepts a copy', async (t) => {
  const view = render(t);
  const page = view.container.querySelector('section[aria-label="Import a website"]')!;
  const zone = view.container.querySelector('.import-zone')!;
  assert.equal(zone.classList.contains('is-dragging'), false);
  const over = new dom.window.Event('dragover', { bubbles: true, cancelable: true });
  const dataTransfer = { dropEffect: 'none' };
  Object.defineProperty(over, 'dataTransfer', { value: dataTransfer });
  await act(async () => { page.dispatchEvent(over); });
  assert.equal(zone.classList.contains('is-dragging'), true);
  assert.equal(dataTransfer.dropEffect, 'copy');
  assert.equal(over.defaultPrevented, true);
});
