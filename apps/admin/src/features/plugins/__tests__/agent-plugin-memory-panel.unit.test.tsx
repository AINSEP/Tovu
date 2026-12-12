import { AdminContentEditorContext, createAdminContentExecutors, type AdminContentTarget } from "@/lib/admin-live-content";
import { defaultAgentPluginSurfacesPort } from "../hooks/agent-plugin-surfaces-dependencies.hooks";
import { useHostAdminSurfaceFrame } from "../hooks/use-host-admin-surface-frame.hooks";
import { AgentPluginSurfaceFrame } from "@jini-ai/admin/screens/plugins/AgentPluginSurfaceFrame";
import { PackageFilesModal } from "@jini-ai/admin/screens/plugins/PackageFilesModal";
import { AgentPluginMaturity } from "@jini-ai/admin/screens/plugins/AgentPluginMaturity";
import { useAgentPluginDetailsView } from "@jini-ai/admin/screens/plugins/hooks/use-agent-plugin-details-modal.hooks";
import { useWiredAgentPluginMemory } from "@/features/plugins/hooks/use-agent-plugin-memory.hooks";
import { useAgentPluginSurfaces } from "@jini-ai/admin/screens/plugins/hooks/use-agent-plugin-surfaces.hooks";
// @vitest-environment jsdom
import { render, screen, waitFor, within } from "@/__tests__/fetch-query-render";
import userEvent from '@testing-library/user-event';
import { describeApiError } from '@/lib/admin-http/request';
import { beforeEach, expect, test, vi } from 'vitest';
import { AgentPluginMemoryPanel } from "@jini-ai/admin/screens/plugins/AgentPluginMemoryPanel";
import { AgentPluginDetailsModal } from '@jini-ai/agent-plugins/react/AgentPluginDetailsModal';
import { useAgentPluginMemory } from "@jini-ai/admin/screens/plugins/hooks/use-agent-plugin-memory.hooks";
import type { AgentPluginMemoryPort, PluginMemoryListing } from '@jini-ai/admin/screens/plugins/hooks/agent-plugin-memory-port.hooks';

const requiredAgentPluginDetailsModalHooks = {
  kit: { AgentPluginMemoryPanel, AgentPluginMaturity, PackageFilesModal, AgentPluginSurfaceFrame },
  useHostAdminSurfaceFrame,
  surfacesPort: defaultAgentPluginSurfacesPort,
  useAgentPluginMemoryHook: useWiredAgentPluginMemory,
  useAgentPluginDetailsViewHook: useAgentPluginDetailsView,
  useAgentPluginSurfacesHook: useAgentPluginSurfaces,
};

const memoryPort = vi.hoisted(() => ({ read: vi.fn(), saveNote: vi.fn() }));
vi.mock('../hooks/agent-plugin-memory-dependencies.hooks', () => ({ defaultAgentPluginMemoryPort: memoryPort }));
vi.mock('@/hooks/use-admin-locale.hooks', () => ({ useAdminLocale: () => 'en' }));

const t = (key: string) => key;
const empty = (): PluginMemoryListing => ({ pluginId: 'higgsfield-media', notes: [], learned: [],
  limits: { learned: 1048576, notes: 16384, files: 128 } });

function MemoryHarness({ port }: { port: AgentPluginMemoryPort }) {
  const controller = useAgentPluginMemory({ pluginId: 'higgsfield-media', port, t, describeApiError });
  return <AgentPluginMemoryPanel controller={controller} />;
}

beforeEach(() => {
  memoryPort.read.mockReset().mockResolvedValue(empty());
  memoryPort.saveNote.mockReset().mockResolvedValue(empty());
});

test('the editor uses padded admin form primitives and accessible labels, with Save below the fields', async () => {
  const { container } = render(<MemoryHarness port={memoryPort} />);
  const path = screen.getByRole('textbox', { name: 'Note file' });
  const notes = screen.getByRole('textbox', { name: 'Project notes' });
  await waitFor(() => expect(path).toBeEnabled());
  expect(container.firstElementChild).toHaveClass('card', 'field-group');
  expect(path.parentElement).toHaveClass('field');
  expect(notes.parentElement).toHaveClass('field');
  expect(notes).toHaveAttribute('rows', '12');
  const save = screen.getByRole('button', { name: 'Save note' });
  expect(save).toHaveClass('btn-primary');
  expect(notes.compareDocumentPosition(save) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  await userEvent.type(notes, 'Keep the brand voice calm.');
  await userEvent.click(save);
  expect(memoryPort.saveNote).toHaveBeenCalledWith({ pluginId: 'higgsfield-media', entryPath: 'project.md', text: 'Keep the brand voice calm.' });
});

test('empty memory explains both named sections, and populated memory renders each list separately', async () => {
  const { unmount } = render(<MemoryHarness port={memoryPort} />);
  expect(await screen.findByText('No note files yet. Save a project note to get started.')).toBeInTheDocument();
  expect(screen.getByRole('heading', { name: 'Note files' })).toBeInTheDocument();
  expect(screen.getByRole('heading', { name: 'Learned knowledge' })).toBeInTheDocument();
  expect(screen.getByText('Nothing learned yet. The assistant saves what it verifies here.')).toBeInTheDocument();
  unmount();

  memoryPort.read.mockResolvedValue({ ...empty(), notes: [{ relativePath: 'brand.md', text: 'Brand notes' }],
    learned: [{ relativePath: 'account.json', text: 'Verified account facts' }] });
  render(<MemoryHarness port={memoryPort} />);
  const noteFiles = screen.getByRole('region', { name: 'Note files' });
  const learned = screen.getByRole('region', { name: 'Learned knowledge' });
  expect(await within(noteFiles).findByRole('button', { name: 'brand.md' })).toBeInTheDocument();
  expect(within(learned).getByText('account.json')).toBeInTheDocument();
  expect(within(learned).getByText('Verified account facts')).toBeInTheDocument();
  expect(screen.queryByText('No note files yet. Save a project note to get started.')).not.toBeInTheDocument();
  expect(screen.queryByText('Nothing learned yet. The assistant saves what it verifies here.')).not.toBeInTheDocument();
});

test('Memory and Package files switch the header and selected ARIA tab together in both directions', async () => {
  render(<AgentPluginDetailsModal {...requiredAgentPluginDetailsModalHooks} plugin={{ id: 'higgsfield-media', displayName: 'Higgsfield Media' }} t={t}
    onClose={vi.fn()} useDetails={() => ({ files: [], selectedFile: null, selectFile: vi.fn() })} />);
  const packageTab = screen.getByRole('tab', { name: 'Package files' });
  const memoryTab = screen.getByRole('tab', { name: 'Memory' });
  expect(packageTab).toHaveAttribute('aria-selected', 'true');
  expect(memoryTab).toHaveAttribute('aria-selected', 'false');
  expect(screen.getByRole('dialog')).toHaveAccessibleName('Higgsfield Media package files preview');

  await userEvent.click(memoryTab);
  expect(memoryTab).toHaveAttribute('aria-selected', 'true');
  expect(packageTab).toHaveAttribute('aria-selected', 'false');
  expect(screen.getByRole('dialog')).toHaveAccessibleName('Higgsfield Media Memory preview');
  // Neither tab carries a subtitle (owner, 2026-10-06).
  expect(screen.queryByText('Edit project notes and review what this plugin has learned.')).not.toBeInTheDocument();
  expect(screen.queryByText("Read-only view of this plugin's files; nothing runs from this screen.")).not.toBeInTheDocument();

  await userEvent.click(packageTab);
  expect(packageTab).toHaveAttribute('aria-selected', 'true');
  expect(memoryTab).toHaveAttribute('aria-selected', 'false');
  expect(screen.getByRole('dialog')).toHaveAccessibleName('Higgsfield Media package files preview');
  expect(screen.queryByText("Read-only view of this plugin's files; nothing runs from this screen.")).not.toBeInTheDocument();
  expect(screen.queryByText('Edit project notes and review what this plugin has learned.')).not.toBeInTheDocument();
});

test('choosing a listed note opens it, and typing a note path renames the open note without losing its text', async () => {
  memoryPort.read.mockResolvedValue({ ...empty(), notes: [{ relativePath: 'project.md', text: 'Project text' }, { relativePath: 'brand.md', text: 'Brand notes' }] });
  render(<MemoryHarness port={memoryPort} />);
  const path = screen.getByRole('textbox', { name: 'Note file' });
  const notes = screen.getByRole('textbox', { name: 'Project notes' });
  await waitFor(() => expect(notes).toHaveValue('Project text'));
  await userEvent.click(within(screen.getByRole('region', { name: 'Note files' })).getByRole('button', { name: 'brand.md' }));
  expect(path).toHaveValue('brand.md');
  expect(notes).toHaveValue('Brand notes');
  await userEvent.clear(path);
  await userEvent.type(path, 'new.md');
  expect(path).toHaveValue('new.md');
  expect(notes).toHaveValue('Brand notes');
});

// B218: clicking a saved note while the editor holds unsaved edits must not re-file those edits
// under the clicked note's name; the draft stays put and the panel says why.
test('clicking a saved note with unsaved edits keeps the draft under its own name', async () => {
  memoryPort.read.mockResolvedValue({ ...empty(), notes: [{ relativePath: 'project.md', text: 'Project text' }, { relativePath: 'brand.md', text: 'Brand notes' }] });
  render(<MemoryHarness port={memoryPort} />);
  const path = screen.getByRole('textbox', { name: 'Note file' });
  const notes = screen.getByRole('textbox', { name: 'Project notes' });
  await waitFor(() => expect(notes).toHaveValue('Project text'));
  await userEvent.type(notes, ' plus an unsaved edit');
  await userEvent.click(within(screen.getByRole('region', { name: 'Note files' })).getByRole('button', { name: 'brand.md' }));
  expect(path).toHaveValue('project.md');
  expect(notes).toHaveValue('Project text plus an unsaved edit');
  expect(screen.getByRole('status')).toHaveTextContent('Save this note before opening another one.');
  await userEvent.click(screen.getByRole('button', { name: 'Save note' }));
  expect(memoryPort.saveNote).toHaveBeenCalledWith({ pluginId: 'higgsfield-media', entryPath: 'project.md', text: 'Project text plus an unsaved edit' });
});

test("the live memory command follows the selected saved note and never reads another plugin or unsaved text", async () => {
  memoryPort.read.mockResolvedValue({ ...empty(), notes: [
    { relativePath: "project.md", text: "Project text" }, { relativePath: "brand.md", text: "Brand notes\npassword: hunter2\ntoken=secret-value\nkey: exposed-value\nprivate key is another-value\nhttps://example.test/_share/private-link/site.zip" },
  ], learned: [{ relativePath: "facts.json", text: '{"account":"known"}' }] });
  window.history.replaceState(null, "", "/admin/agent-plugins");
  const slot = { current: null as AdminContentTarget | null };
  const commands = createAdminContentExecutors({ readEditor: () => slot.current,
    readScreen: () => ({ path: "/agent-plugins", section: "agent-plugins" }), readPath: () => "/agent-plugins", isAttached: () => true });
  const read = (input = {}) => commands.agent_plugin_memory_read("agent_plugin_memory_read", input);
  function Panel() {
    const controller = useWiredAgentPluginMemory({ pluginId: "higgsfield-media" });
    return <AgentPluginMemoryPanel controller={controller} />;
  }
  const view = render(<AdminContentEditorContext.Provider value={slot}><Panel /></AdminContentEditorContext.Provider>);
  await screen.findByDisplayValue("Project text");
  const initial = await read();
  expect(initial).toMatchObject({ id: "higgsfield-media", selectedPath: "project.md", text: "Project text", revision: expect.any(String) });
  await userEvent.click(screen.getByRole("button", { name: "brand.md" }));
  await userEvent.type(screen.getByLabelText("Project notes"), " unsaved-value");
  expect(await read({ expectedRevision: "revision-from-another-note" })).toMatchObject({ status: "stale" });
  const note = await read();
  expect(note).toMatchObject({ selectedPath: "brand.md", text: expect.stringContaining("Brand notes"), dirty: true });
  expect(JSON.stringify(note)).not.toMatch(/hunter2|secret-value|unsaved-value|exposed-value|another-value|private-link/);
  expect(await read({ id: "other" })).toMatchObject({ status: "stale", message: expect.any(String) });
  expect(await read({ path: "../project.md" })).toMatchObject({ status: "missing" });
  expect(await read({ section: "learned", path: "facts.json" })).toMatchObject({ text: '{"account":"known"}' });
  expect(memoryPort.saveNote).not.toHaveBeenCalled();
  view.unmount();
  window.history.replaceState(null, "", "/");
  expect(await read()).toMatchObject({ status: "unavailable" });
});
