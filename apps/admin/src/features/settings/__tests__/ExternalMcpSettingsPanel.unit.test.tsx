import { render, screen, waitFor, within } from "@/__tests__/render-with-jini-kits";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { createFakeSourceConfigDependencies, type SourceConfigItem } from "@jini-ai/ui";

import { FetchQueryProvider } from "@/__tests__/fetch-query-provider.test-helper";
import { tabFromLastFocusableInDialog } from "@/hooks/__tests__/focus-trap.test-helpers";

import { ExternalMcpSettingsPanel } from "@jini-ai/mcp/react/external-mcp/ExternalMcpSettingsPanel";
import { hooks as panelHooks, kit as panelKit, deps as panelDeps } from "../ExternalMcpSettingsPanel";
import type { ExternalMcpAdmissionsController } from "@jini-ai/mcp/react/external-mcp/hooks/use-external-mcp-admissions.hooks";
import type { AdmissionDriftConnection } from "@jini-ai/admin/screens/settings/external-mcp-drift-types";

/**
 * @file Component-level coverage for `ExternalMcpSettingsPanel` — specifically the property
 * `rules.unit.test.ts`'s `buildExternalMcpFieldSpecs` tests cannot reach on their own: that the
 * add-form ACTUALLY re-renders with the right fields as an operator changes Connection type /
 * Credentials live, not just that the pure function returns the right array for a given snapshot.
 * Uses `@jini-ai/ui`'s own in-memory fake port (the same one `SettingsUi.unit.test.tsx` uses for tab
 * chrome), since this suite is about field reactivity, not the real `/mcp-servers` transport (see
 * `use-external-mcp.unit.test.ts` for that).
 */

function renderPanel() {
  const dependencies = createFakeSourceConfigDependencies<SourceConfigItem>({
    sources: [],
    createSource: (input) => ({ id: input.fields.id?.trim() || "new-server", fields: input.fields }),
  });
  // The panel now also asks the RUNNING assistant what it admitted
  // (`useWiredExternalMcpAdmissions` -> `useFetchQuery`), which needs the app's query client. In
  // production `FetchQueryProvider` is mounted at the app root; here it has to be explicit. The
  // reads themselves fail in jsdom and the banner degrades to its "could not ask" line, which is
  // exactly the behaviour under test elsewhere and is invisible to the field assertions below.
  return render(
    <FetchQueryProvider>
      <ExternalMcpSettingsPanel dependencies={dependencies} hooks={panelHooks} kit={panelKit} deps={panelDeps} />
    </FetchQueryProvider>,
  );
}

async function openAddForm(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "Add server" }));
  // Confirms the panel finished its first load (fetchSources resolves asynchronously even with 0
  // latency) before any field assertions run.
  await screen.findByLabelText(/Connection type/);
}

describe("ExternalMcpSettingsPanel — add-form field visibility reacts live to the operator's choices", () => {
  it("opens to the stdio default: Command is present, URL and the OAuth block are absent", async () => {
    const user = userEvent.setup();
    renderPanel();
    await openAddForm(user);

    expect(screen.getByLabelText(/^Command/)).toBeInTheDocument();
    expect(screen.queryByLabelText(/^URL/)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/^Client ID/)).not.toBeInTheDocument();
  });

  it("switching Connection type to a hosted server hides Command/Args/Env and reveals a required URL field", async () => {
    const user = userEvent.setup();
    renderPanel();
    await openAddForm(user);

    await user.selectOptions(screen.getByLabelText(/Connection type/), "streamable_http");

    expect(screen.queryByLabelText(/^Command/)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/^Args/)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/^Environment variables/)).not.toBeInTheDocument();
    expect(screen.getByLabelText(/^URL/)).toBeInTheDocument();
  });

  it("switching Credentials to OAuth reveals the OAuth identity fields, and switching back hides them again", async () => {
    const user = userEvent.setup();
    renderPanel();
    await openAddForm(user);

    await user.selectOptions(screen.getByLabelText(/Credentials/), "oauth");
    expect(screen.getByLabelText(/^Client ID/)).toBeInTheDocument();
    expect(screen.getByLabelText(/Sign-in method/)).toBeInTheDocument();
    // stdio (the still-active transport) + oauth needs an access-token env var.
    expect(screen.getByLabelText(/Access token environment variable/)).toBeInTheDocument();

    await user.selectOptions(screen.getByLabelText(/Credentials/), "static_env");
    expect(screen.queryByLabelText(/^Client ID/)).not.toBeInTheDocument();
    // The OAuth token-variable field is gone; static_env's own (same label, different key) takes its
    // place, so this checks the handle rather than the label.
    expect(document.querySelector('[data-agent-element="mcp-add-field-oauth-token-env-name"]')).toBeNull();
    expect(document.querySelector('[data-agent-element="mcp-add-field-access-token-env-name"]')).not.toBeNull();
  });

  it("oauth + a hosted transport does not ask for the (stdio-only) access-token env var", async () => {
    const user = userEvent.setup();
    renderPanel();
    await openAddForm(user);

    await user.selectOptions(screen.getByLabelText(/Connection type/), "streamable_http");
    await user.selectOptions(screen.getByLabelText(/Credentials/), "oauth");

    expect(screen.getByLabelText(/^Client ID/)).toBeInTheDocument();
    expect(screen.queryByLabelText(/Access token environment variable/)).not.toBeInTheDocument();
  });
});

/**
 * @file (continued) The owner's 2026-09-13 review of this form (screenshots 23–25): Credentials sat
 * below every connection field, "API key / token" had nowhere to type the token, Chrome filled the
 * saved admin password into Client secret, and there was no way to back out of the form.
 */
function addFormLabels(container: HTMLElement): string[] {
  return Array.from(container.querySelectorAll(".jini-ui-source-config-add-form .jini-ui-source-config-field-label")).map((label) =>
    (label.textContent ?? "").replace("*", "").trim(),
  );
}

describe("ExternalMcpSettingsPanel — add form order, access token, autofill and Cancel", () => {
  it("puts Credentials third, right under Connection type, and Access token fourth, right under Credentials", async () => {
    const user = userEvent.setup();
    const { container } = renderPanel();
    await openAddForm(user);

    expect(addFormLabels(container).slice(0, 4)).toEqual(["ID", "Connection type", "Credentials", "Access token"]);
  });

  it("a hosted server with an API key / access token shows the Access token field but no env-var name for it", async () => {
    const user = userEvent.setup();
    const { container } = renderPanel();
    await openAddForm(user);

    await user.selectOptions(screen.getByLabelText(/Connection type/), "streamable_http");

    expect(addFormLabels(container).slice(0, 4)).toEqual(["ID", "Connection type", "Credentials", "Access token"]);
    expect(screen.queryByLabelText(/Access token environment variable/)).not.toBeInTheDocument();
  });

  it("marks Client secret autoComplete=new-password, so Chrome cannot fill the saved admin password into it", async () => {
    const user = userEvent.setup();
    renderPanel();
    await openAddForm(user);

    await user.selectOptions(screen.getByLabelText(/Credentials/), "oauth");

    expect(screen.getByLabelText(/^Client secret/)).toHaveAttribute("autocomplete", "new-password");
  });

  it("Cancel closes the form without adding a server, and reopening starts from a blank draft", async () => {
    const user = userEvent.setup();
    renderPanel();
    await openAddForm(user);
    await user.type(screen.getByLabelText(/^ID/), "draft-server");

    await user.click(screen.getByRole("button", { name: "Cancel" }));

    expect(screen.queryByLabelText(/Connection type/)).not.toBeInTheDocument();
    expect(screen.getByText("No MCP servers configured.")).toBeInTheDocument();

    await openAddForm(user);
    expect(screen.getByLabelText(/^ID/)).toHaveValue("");
  });
});

/**
 * @file (continued) Regression coverage for the accidental-delete incident: an operator pressed
 * a configured server's "Remove" and it deleted immediately, with no confirmation — unrecoverable
 * for an OAuth connection, since its sealed secret is not returned by the read API. `onRemove`
 * must open a confirmation dialog instead of calling `list.remove` directly; the port is only
 * ever reached from the dialog's own confirm action.
 */
function renderPanelWithSources(sources: SourceConfigItem[]) {
  const dependencies = createFakeSourceConfigDependencies<SourceConfigItem>({
    sources,
    createSource: (input) => ({ id: input.fields.id?.trim() || "new-server", fields: input.fields }),
  });
  const removeSource = vi.spyOn(dependencies.port, "removeSource");
  const rendered = render(
    <FetchQueryProvider>
      <ExternalMcpSettingsPanel dependencies={dependencies} hooks={panelHooks} kit={panelKit} deps={panelDeps} />
    </FetchQueryProvider>,
  );
  return { ...rendered, removeSource };
}

const HIGGSFIELD: SourceConfigItem = { id: "higgsfield", fields: { id: "higgsfield", command: "npx" } };
const GITHUB: SourceConfigItem = { id: "github", fields: { id: "github", command: "npx" } };

describe("ExternalMcpSettingsPanel — Remove asks for confirmation before deleting", () => {
  it("pressing Remove does not delete the connection — it opens a confirmation dialog, and the row is untouched", async () => {
    const user = userEvent.setup();
    renderPanelWithSources([HIGGSFIELD]);
    await screen.findAllByTestId("source-config-item-card");

    await user.click(screen.getByRole("button", { name: "Remove" }));

    expect(screen.getByRole("dialog")).toBeInTheDocument();
    // Still there: the click must not have reached the port before confirmation.
    expect(screen.getAllByTestId("source-config-item-card")).toHaveLength(1);
  });

  it("names the right server when several are configured, not a sibling", async () => {
    const user = userEvent.setup();
    renderPanelWithSources([HIGGSFIELD, GITHUB]);
    await screen.findAllByTestId("source-config-item-card");

    const removeButtons = screen.getAllByRole("button", { name: "Remove" });
    await user.click(removeButtons[1]!); // github's row

    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent("github");
    expect(dialog).not.toHaveTextContent("higgsfield");
  });

  it("Confirm deletes exactly once", async () => {
    const user = userEvent.setup();
    const { removeSource } = renderPanelWithSources([HIGGSFIELD]);
    await screen.findAllByTestId("source-config-item-card");

    await user.click(screen.getByRole("button", { name: "Remove" }));
    const dialog = screen.getByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Remove" }));

    // The fake port's own removeSource resolves via a Promise (not synchronously), so the row's
    // removal is awaited rather than asserted immediately.
    await waitFor(() => expect(screen.queryAllByTestId("source-config-item-card")).toHaveLength(0));
    expect(removeSource).toHaveBeenCalledExactlyOnceWith("higgsfield");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("Cancel deletes nothing and leaves the row untouched", async () => {
    const user = userEvent.setup();
    renderPanelWithSources([HIGGSFIELD]);
    await screen.findAllByTestId("source-config-item-card");

    await user.click(screen.getByRole("button", { name: "Remove" }));
    const dialog = screen.getByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getAllByTestId("source-config-item-card")).toHaveLength(1);
  });

  it("Escape deletes nothing and leaves the row untouched", async () => {
    const user = userEvent.setup();
    renderPanelWithSources([HIGGSFIELD]);
    await screen.findAllByTestId("source-config-item-card");

    await user.click(screen.getByRole("button", { name: "Remove" }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    await user.keyboard("{Escape}");

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getAllByTestId("source-config-item-card")).toHaveLength(1);
  });
});

describe("ExternalMcpSettingsPanel — the Remove-confirm and Tools dialogs trap Tab", () => {
  it("ExternalMcpRemoveConfirmDialog keeps Tab inside the dialog: Tab on the last focusable element wraps to the first", async () => {
    const user = userEvent.setup();
    renderPanelWithSources([HIGGSFIELD]);
    await screen.findAllByTestId("source-config-item-card");

    await user.click(screen.getByRole("button", { name: "Remove" }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    const firstControl = within(screen.getByRole("dialog")).getAllByRole("button")[0]!;
    firstControl.focus();
    const ordinaryTab = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
    firstControl.dispatchEvent(ordinaryTab);
    expect(ordinaryTab.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(firstControl);
    const { event, first } = tabFromLastFocusableInDialog();
    expect(event.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(first);
  });

  it("ExternalMcpToolsModal keeps Tab inside the dialog: Tab on the last focusable element wraps to the first", async () => {
    const user = userEvent.setup();
    renderPanelWithSources([HIGGSFIELD]);
    await screen.findAllByTestId("source-config-item-card");

    await user.click(screen.getByRole("button", { name: /Open tool permissions/ }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    const { event, first } = tabFromLastFocusableInDialog();
    expect(event.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(first);
  });
});

/**
 * @file (continued) Regression coverage for the Tools modal's missing focus management — unlike
 * its sibling `ExternalMcpRemoveConfirmDialog` (`autoFocus` on Cancel), nothing moved focus into
 * this modal on open or restored it on close, so a keyboard/screen-reader user stayed on the
 * trigger button underneath the now-modal dialog and lost their place entirely once it closed.
 * Same regression `4d52c7783` fixed for `MediaEditDialog`.
 */
describe("ExternalMcpSettingsPanel — the Tools modal moves focus on open and restores it on close", () => {
  it("opens with focus already on the modal's own Close button, its first stable control", async () => {
    const user = userEvent.setup();
    renderPanelWithSources([HIGGSFIELD]);
    await screen.findAllByTestId("source-config-item-card");

    await user.click(screen.getByRole("button", { name: /Open tool permissions/ }));

    const dialog = screen.getByRole("dialog");
    expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Close" }));
  });

  it("restores focus to the trigger button once the modal closes", async () => {
    const user = userEvent.setup();
    renderPanelWithSources([HIGGSFIELD]);
    await screen.findAllByTestId("source-config-item-card");

    const trigger = screen.getByRole("button", { name: /Open tool permissions/ });
    await user.click(trigger);
    const dialog = screen.getByRole("dialog");

    await user.click(within(dialog).getByRole("button", { name: "Close" }));

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(document.activeElement).toBe(trigger);
  });
});

describe("ExternalMcpSettingsPanel — card actions, draft test, failures and write grants", () => {
  function idleAdmissions(connections: ExternalMcpAdmissionsController<AdmissionDriftConnection>["connections"] = []): ExternalMcpAdmissionsController<AdmissionDriftConnection> {
    return {
      loading: false,
      unavailable: null,
      waitingForAssistant: false,
      connections,
      restartHelps: false,
      canRestart: false,
      restarting: false,
      restartError: null,
      restartAccepted: false,
      restart: () => {},
    };
  }

  function renderWith(input: { sources: SourceConfigItem[]; connections?: ExternalMcpAdmissionsController<AdmissionDriftConnection>["connections"]; fetchError?: Error; showTitle?: boolean; saveStatusLabel?: string }) {
    const dependencies = createFakeSourceConfigDependencies<SourceConfigItem>({
      sources: input.sources,
      createSource: (draft) => ({ id: draft.fields.id?.trim() || "new-server", fields: draft.fields }),
    });
    if (input.fetchError) vi.spyOn(dependencies.port, "fetchSources").mockRejectedValue(input.fetchError);
    const savedIntents: Array<Record<string, unknown>> = [];
    render(
      <FetchQueryProvider>
        <ExternalMcpSettingsPanel
          dependencies={dependencies}
          {...(input.showTitle === undefined ? {} : { showTitle: input.showTitle })}
          {...(input.saveStatusLabel === undefined ? {} : { saveStatusLabel: input.saveStatusLabel })}
          kit={panelKit} deps={panelDeps}
          hooks={{ ...panelHooks, useExternalMcpAdmissionsHook: (saved) => { savedIntents.push(saved); return idleAdmissions(input.connections); } }}
        />
      </FetchQueryProvider>,
    );
    return { port: dependencies.port, savedIntents };
  }

  it("refreshes, tests and edits a configured server through the list port, showing its test result", async () => {
    const user = userEvent.setup();
    const { port } = renderWith({ sources: [{ id: "higgsfield", fields: { id: "higgsfield", transport: "stdio", authMode: "none", command: "npx" } }] });
    const refresh = vi.spyOn(port as Required<typeof port>, "refreshSource");
    const update = vi.spyOn(port as Required<typeof port>, "updateSource");
    const [card] = await screen.findAllByTestId("source-config-item-card");
    await user.click(within(card!).getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(refresh).toHaveBeenCalledWith("higgsfield"));
    await user.click(within(card!).getByRole("button", { name: "higgsfield" }));
    await user.click(within(card!).getByRole("button", { name: "Test" }));
    expect(await within(card!).findByText(/Connection ok\./)).toBeInTheDocument();
    await user.click(within(card!).getByRole("button", { name: "Edit" }));
    await user.click(within(card!).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    expect(update.mock.calls[0]![0]).toBe("higgsfield");
  });

  it("tests the unsaved add-form draft and shows the result inside the form", async () => {
    const user = userEvent.setup();
    const { port } = renderWith({ sources: [] });
    const test = vi.spyOn(port as Required<typeof port>, "testSource");
    await openAddForm(user);
    await user.type(screen.getByLabelText(/^ID/), "linear");
    await user.selectOptions(screen.getByLabelText(/^Credentials/), "None needed");
    await user.type(screen.getByLabelText(/^Command/), "npx");
    await user.click(screen.getByRole("button", { name: "Test" }));
    expect(await screen.findByText(/Connection ok\./)).toBeInTheDocument();
    expect(test.mock.calls[0]![0]).toBeUndefined();
  });

  it("shows the add form's submit failure inline", async () => {
    const user = userEvent.setup();
    const { port } = renderWith({ sources: [] });
    vi.spyOn(port, "addSource").mockResolvedValue({ ok: false, message: "Server id already exists" });
    await openAddForm(user);
    await user.type(screen.getByLabelText(/^ID/), "linear");
    await user.selectOptions(screen.getByLabelText(/^Credentials/), "None needed");
    await user.type(screen.getByLabelText(/^Command/), "npx");
    await user.click(screen.getAllByRole("button", { name: "Add server" }).at(-1)!);
    expect(await screen.findByText("Server id already exists")).toBeInTheDocument();
  });

  it("shows a failed roster read as the panel banner", async () => {
    renderWith({ sources: [], fetchError: new Error("roster unavailable") });
    expect(await screen.findByRole("alert")).toBeInTheDocument();
  });

  it("hands the admissions read each server's saved intent, an absent command reading as empty", async () => {
    const hosted: SourceConfigItem = { id: "hosted", fields: { id: "hosted", transport: "http", url: "https://mcp.example.test" } };
    const { savedIntents } = renderWith({ sources: [hosted] });
    await screen.findAllByTestId("source-config-item-card");
    expect(savedIntents.at(-1)).toMatchObject({ hosted: { allowedToolNames: "", enabled: true, command: "" } });
  });

  it("shows Connect only on an OAuth row that isn't signed in", async () => {
    const pending: SourceConfigItem = { id: "higgsfield", fields: { id: "higgsfield", transport: "streamable_http", authMode: "oauth", oauthStatus: "disconnected" } };
    const signedIn: SourceConfigItem = { id: "linear", fields: { id: "linear", transport: "streamable_http", authMode: "oauth", oauthStatus: "connected" } };
    renderWith({ sources: [pending, signedIn] });
    expect(await screen.findByRole("button", { name: "Sign in to higgsfield" })).toHaveTextContent("Connect");
    expect(screen.queryByRole("button", { name: "Sign in to linear" })).toBeNull();
  });

  it("toggles a built-in server's Enable checkbox through the list port", async () => {
    const user = userEvent.setup();
    const builtIn: SourceConfigItem = { id: "tovu-site", enabled: true, fields: { id: "tovu-site", builtIn: "true" } };
    const { port } = renderWith({ sources: [builtIn] });
    const update = vi.spyOn(port as Required<typeof port>, "updateSource");
    await user.click(await screen.findByRole("checkbox", { name: /^Enable / }));
    await waitFor(() => expect(update).toHaveBeenCalledWith("tovu-site", { enabled: false }));
  });

  it("omits the heading when told to and renders the save-status footer when given one", async () => {
    renderWith({ sources: [], showTitle: false, saveStatusLabel: "Restart the assistant to apply." });
    expect(await screen.findByText("Restart the assistant to apply.")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "External MCP servers" })).toBeNull();
  });

  it("opens no remove confirmation for a drift row naming a server that is not configured", async () => {
    const user = userEvent.setup();
    const missing = { connectionId: "ghost", remoteName: null, kind: "missing-launcher" as const, messageKey: "missing", messageVars: {} };
    renderWith({ sources: [HIGGSFIELD], connections: [{ connectionId: "ghost", liveToolCount: 0, notLoaded: [], savedToolCount: 0, entries: [missing] }] });
    await screen.findAllByTestId("source-config-item-card");
    await user.click(document.querySelector<HTMLButtonElement>('[data-agent-element="mcp-drift-remove-ghost"]')!);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("granting write from a drift row writes that tool into its own card, and ignores a row for an unknown server", async () => {
    const user = userEvent.setup();
    const entry = (connectionId: string) => ({
      connectionId,
      remoteName: "create_issue",
      kind: "needs-write-grant" as const,
      messageKey: "needs write",
      messageVars: {},
    });
    const connection = (connectionId: string) => ({ connectionId, liveToolCount: 1, notLoaded: [], savedToolCount: 1, entries: [entry(connectionId)] });
    const { port } = renderWith({ sources: [HIGGSFIELD], connections: [connection("higgsfield"), connection("ghost")] });
    const update = vi.spyOn(port as Required<typeof port>, "updateSource");
    await screen.findAllByTestId("source-config-item-card");
    await user.click(document.querySelector<HTMLInputElement>('[data-agent-element="mcp-drift-grant-ghost-create_issue"]')!);
    expect(update).not.toHaveBeenCalled();
    await user.click(document.querySelector<HTMLInputElement>('[data-agent-element="mcp-drift-grant-higgsfield-create_issue"]')!);
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    const [id, patch] = update.mock.calls[0]! as [string, { fields: Record<string, string> }];
    expect(id).toBe("higgsfield");
    expect(patch.fields.writeAllowedToolNames).toContain("create_issue");
  });
});
