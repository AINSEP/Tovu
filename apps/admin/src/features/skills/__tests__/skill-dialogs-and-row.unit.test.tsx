import { renderHook, waitFor } from "@/__tests__/fetch-query-render";
import { useSkills } from "../skills-host.hooks";
import { ApiError } from "@/lib/admin-http/request";
import userEvent from "@testing-library/user-event";
import { captureSkillDrop } from "@jini-ai/admin/screens/skills/skill-drop";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { useSkillInstall as useRealSkillInstall } from "../skills-host.hooks";
import { cleanup, fireEvent, render, screen, within } from "@/__tests__/fetch-query-render";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SkillRow } from "@jini-ai/admin/screens/skills/SkillRow";
import { PlainTextBlocks } from "@jini-ai/admin/shell/components/PlainTextBlocks";
import { SkillInstallConfirmation } from "@jini-ai/admin/screens/skills/SkillInstallConfirmation";
import { SKILL_INSTALL_CONFIRMATION_HOST, SKILLS_HOST_CLASSNAMES } from "../skill-install-confirmation-host";
import { SkillRemoveConfirmDialog } from "@jini-ai/admin/screens/skills/SkillRemoveConfirmDialog";
import type { SkillsController } from "@jini-ai/agentic/react/skills/use-skills.hooks";
import type { SkillRowView } from "@jini-ai/admin/screens/skills/skills-screen.types";
import type { useSkillInstall } from "../skills-host.hooks";

/**
 * The three render-only Skills pieces, driven from their view-model props. `Skills.unit.test.tsx`
 * mounts them through the real page; this file pins the states that page test does not reach:
 * an uploaded (non-GitHub) skill, the busy guards, the install error with nothing pending, and the
 * remove dialog's error line.
 */

afterEach(cleanup);

function rowView(overrides: Partial<SkillRowView> = {}): SkillRowView {
  return {
    skill: { toolId: "skill_notes", name: "notes", description: "Keep tidy notes.", enabled: true, source: "uploaded" },
    busy: false, expanded: false, detailId: "skill-notes-detail",
    onToggleExpanded: vi.fn(), onToggleEnabled: vi.fn(), onRemove: vi.fn(), onInspect: vi.fn(),
    ...overrides,
  };
}

describe("SkillRow", () => {
  it("labels an uploaded, enabled skill and routes each control to its own action", () => {
    const row = rowView();
    render(<ul><SkillRow row={row} PlainTextBlocks={PlainTextBlocks} classNames={SKILLS_HOST_CLASSNAMES} /></ul>);
    const item = screen.getByRole("listitem", { name: "notes" });
    expect(item).toHaveAttribute("data-enabled", "true");
    expect(within(item).getByText("Uploaded")).toBeInTheDocument();
    expect(within(item).queryByRole("link", { name: "GitHub" })).toBeNull();
    expect(within(item).getByText("Enabled")).toBeInTheDocument();
    expect(within(item).getByRole("switch", { name: "Enable notes" })).toHaveAttribute("aria-checked", "true");
    expect(document.getElementById("skill-notes-detail")).toHaveAttribute("hidden");

    fireEvent.click(within(item).getByRole("switch", { name: "Enable notes" }));
    fireEvent.click(within(item).getByRole("button", { name: "Remove notes" }));
    fireEvent.click(within(item).getByRole("button", { name: "Inspect skill files — notes" }));
    fireEvent.click(within(item).getByRole("button", { name: "notes" }));
    fireEvent.click(within(item).getByRole("button", { name: "Show or hide details — notes" }));
    expect(row.onToggleEnabled).toHaveBeenCalledOnce();
    expect(row.onRemove).toHaveBeenCalledOnce();
    expect(row.onInspect).toHaveBeenCalledTimes(2);
    expect(row.onToggleExpanded).toHaveBeenCalledOnce();
  });

  it("renders the expanded description as paragraphs, not one wall of text", () => {
    const row = rowView({
      expanded: true,
      skill: { toolId: "skill_notes", name: "notes", description: "Keeps notes.\n\nAlso tidies them.", enabled: true, source: "uploaded" },
    });
    render(<ul><SkillRow row={row} PlainTextBlocks={PlainTextBlocks} classNames={SKILLS_HOST_CLASSNAMES} /></ul>);
    const detail = document.getElementById("skill-notes-detail") as HTMLElement;
    expect([...detail.querySelectorAll(".jini-agent-plugin-detail-description p")].map((p) => p.textContent)).toEqual([
      "Keeps notes.",
      "Also tidies them.",
    ]);
  });

  it("shows GitHub provenance, the disabled state and blocks toggling/removal while busy", () => {
    const row = rowView({
      skill: { toolId: "skill_x", name: "x", description: "d", enabled: false, source: { githubUrl: "https://github.com/acme/x", commit: "abcdef0123" } },
      sourceUrl: "https://github.com/acme/x", shortCommit: "abcdef0", busy: true, expanded: true,
    });
    render(<ul><SkillRow row={row} PlainTextBlocks={PlainTextBlocks} classNames={SKILLS_HOST_CLASSNAMES} /></ul>);
    const item = screen.getByRole("listitem", { name: "x" });
    expect(within(item).getByRole("link", { name: "GitHub" })).toHaveAttribute("href", "https://github.com/acme/x");
    expect(within(item).getByText("abcdef0").tagName).toBe("CODE");
    expect(within(item).queryByText("Uploaded")).toBeNull();
    expect(within(item).getByText("Disabled")).toBeInTheDocument();
    const toggle = within(item).getByRole("switch", { name: "Enable x" });
    expect(toggle).toBeDisabled();
    expect(toggle).toHaveAttribute("aria-busy", "true");
    expect(within(item).getByRole("button", { name: "Remove x" })).toBeDisabled();
    expect(document.getElementById(row.detailId)).not.toHaveAttribute("hidden");
  });
});

type Install = ReturnType<typeof useSkillInstall>;
function install(overrides: Partial<Install> = {}): Install {
  return { pending: null, busy: false, error: null, cause: null, propose: vi.fn(), proposeFiles: vi.fn(), cancel: vi.fn(), confirm: vi.fn(async () => {}), fail: vi.fn(), ...overrides };
}

describe("SkillInstallConfirmation", () => {
  it("renders nothing with nothing pending and no error", () => {
    const { container } = render(<SkillInstallConfirmation install={install()} {...SKILL_INSTALL_CONFIRMATION_HOST} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("shows a failed read as an alert even with nothing pending", () => {
    render(<SkillInstallConfirmation install={install({ error: "SKILL.md is missing." })} {...SKILL_INSTALL_CONFIRMATION_HOST} />);
    expect(screen.getByRole("alert")).toHaveTextContent("SKILL.md is missing.");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("a failed skill drop is a compact alert that keyboard users can dismiss", async () => {
    function FailedDrop() {
      const state = useRealSkillInstall();
      return <><div data-testid="skill-drop-target" onDrop={event => captureSkillDrop({ event, proposeFiles: state.proposeFiles, fallback: vi.fn() }, { onError: state.fail })} /><SkillInstallConfirmation install={state} {...SKILL_INSTALL_CONFIRMATION_HOST} /></>;
    }
    const user = userEvent.setup();
    const style = document.createElement("style");
    style.textContent = ".admin-chat-dock > * { flex: 1; }" + readFileSync(createRequire(import.meta.url).resolve("@jini-ai/admin/screens/skills/skills.css"), "utf8");
    document.head.append(style);
    try {
      render(<aside className="admin-chat-dock"><FailedDrop /></aside>);
      let discovered = false;
      const skillFile = {
        name: "SKILL.md", fullPath: "/skill/SKILL.md", isDirectory: false, isFile: true,
        file: (resolve: (file: File) => void) => resolve(new File(["Skill"], "SKILL.md")),
      };
      const folder = { name: "skill", fullPath: "/skill", isDirectory: true, isFile: false,
        createReader: () => ({ readEntries: (resolve: (entries: [typeof skillFile]) => void, reject: (error: Error) => void) => {
          if (discovered) {
            reject(new Error("Could not read skill folder."));
            return;
          }
          discovered = true;
          resolve([skillFile]);
        } }),
      };
      fireEvent.drop(screen.getByTestId("skill-drop-target"), { dataTransfer: {
        items: [{ kind: "file", getAsFile: () => null, webkitGetAsEntry: () => folder }], files: [], types: ["Files"],
      } });
      const alert = await screen.findByRole("alert");
      expect(alert).toHaveTextContent("Could not read skill folder.");
      expect(alert).toHaveClass("jini-skills-install-error");
      expect(getComputedStyle(alert).flexGrow).toBe("0");
      const dismiss = within(alert).getByRole("button", { name: "Dismiss" });
      expect(getComputedStyle(dismiss).minHeight).toBe("44px");
      expect(getComputedStyle(dismiss).minWidth).toBe("44px");
      dismiss.focus();
      expect(dismiss).toHaveFocus();
      await user.keyboard("{Enter}");
      expect(screen.queryByRole("alert")).toBeNull();
    } finally { style.remove(); }
  });

  it("asks to confirm a GitHub install, naming its source, and confirms or cancels", () => {
    const pendingInstall = install({ pending: { githubUrl: "https://github.com/acme/incident" } });
    render(<SkillInstallConfirmation install={pendingInstall} {...SKILL_INSTALL_CONFIRMATION_HOST} />);
    const dialog = screen.getByRole("dialog", { name: "Install skill" });
    expect(within(dialog).getByText("https://github.com/acme/incident")).toBeInTheDocument();
    expect(within(dialog).queryByRole("alert")).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "Confirm install" }));
    expect(pendingInstall.confirm).toHaveBeenCalledOnce();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(pendingInstall.cancel).toHaveBeenCalledOnce();
  });

  it("names uploaded files, shows the install error inside the dialog and disables actions while busy", () => {
    const busyInstall = install({ pending: { files: [] }, busy: true, error: "Install failed." });
    render(<SkillInstallConfirmation install={busyInstall} {...SKILL_INSTALL_CONFIRMATION_HOST} />);
    const dialog = screen.getByRole("dialog", { name: "Install skill" });
    expect(dialog).toHaveAttribute("aria-busy", "true");
    expect(within(dialog).getByText("Uploaded skill files")).toBeInTheDocument();
    expect(within(dialog).getByRole("alert")).toHaveTextContent("Install failed.");
    expect(within(dialog).getByRole("button", { name: "Confirm install" })).toBeDisabled();
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toBeDisabled();
  });
});

function controller(overrides: Partial<SkillsController> = {}): SkillsController {
  return {
    removing: { toolId: "skill_notes", name: "notes", description: "", enabled: true, source: "uploaded" },
    busy: false, error: null, onCancelRemove: vi.fn(), onConfirmRemove: vi.fn(),
    confirmation: { dialogRef: { current: null }, onDialogClick: (event: { stopPropagation: () => void }) => event.stopPropagation() },
    ...overrides,
  } as unknown as SkillsController;
}

describe("SkillRemoveConfirmDialog", () => {
  it("names the skill and routes confirm and cancel", () => {
    const remove = controller();
    render(<SkillRemoveConfirmDialog controller={remove} classNames={SKILLS_HOST_CLASSNAMES} />);
    const dialog = screen.getByRole("dialog", { name: "Remove skill" });
    expect(within(dialog).getByRole("heading")).toHaveTextContent("Remove notes?");
    expect(within(dialog).queryByRole("alert")).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "Confirm remove" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(remove.onConfirmRemove).toHaveBeenCalledOnce();
    expect(remove.onCancelRemove).toHaveBeenCalledOnce();
  });

  it("shows the removal error and disables both actions while busy", () => {
    render(<SkillRemoveConfirmDialog controller={controller({ busy: true, error: "Could not change skills." })} classNames={SKILLS_HOST_CLASSNAMES} />);
    const dialog = screen.getByRole("dialog", { name: "Remove skill" });
    expect(dialog).toHaveAttribute("aria-busy", "true");
    expect(within(dialog).getByRole("alert")).toHaveTextContent("Could not change skills.");
    expect(within(dialog).getByRole("button", { name: "Confirm remove" })).toBeDisabled();
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toBeDisabled();
  });
});

it("the confirmation details redact the original cause and preserve its incident", () => {
  const cause = new Error("Could not install skill.", { cause: new Error("password=SKILL_DIALOG_CANARY") });
  render(<SkillInstallConfirmation install={install({ error: "Could not install skill.", cause })} {...SKILL_INSTALL_CONFIRMATION_HOST} />);
  expect(screen.getByRole("alert")).toHaveTextContent("Could not install skill.");
  expect(document.body.textContent).not.toContain("SKILL_DIALOG_CANARY");
  expect(screen.getByRole("button", { name: /Copy details/i })).toBeTruthy();
});

it("the skills list preserves API incident identity and redacts its displayed text", async () => {
  const cause = new ApiError({ message: "password=SKILL_LIST_CANARY", status: 500 }, { body: { errorId: "skills-list-incident" } });
  const port = { listSkills: async () => { throw cause; }, enableSkill: async () => {}, removeSkill: async () => {} };
  const { result } = renderHook(() => useSkills({ port }));
  await waitFor(() => expect(result.current.failure?.errorId).toBe("skills-list-incident"));
  expect(result.current.error).not.toContain("SKILL_LIST_CANARY");
  expect(result.current.failure?.copyText).not.toContain("SKILL_LIST_CANARY");
});
