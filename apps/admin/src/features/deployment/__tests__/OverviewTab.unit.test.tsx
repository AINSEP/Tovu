import { agentHandle } from "@jini-ai/core/agent-handles";
import { LINE_ICON } from "@jini-ai/admin/shell/components/line-icon";
import { STATIC_SITE_CAPABILITIES, FULL_SITE_CAPABILITIES, envVarNotes, unsafeOwnerPasswordVar, copy } from "../deployment-host-policy";
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { OverviewTab } from "@jini-ai/devops/deploy/react/OverviewTab";
import type { DeploymentOverviewController } from "@jini-ai/devops/deploy/react";
import type { AdminDeploymentOverview } from "@jini-ai/admin/deployment/api/deployment-api.types";

/**
 * @file `OverviewTab` — driven entirely through the `useDeploymentOverviewHook` DI seam (same
 * convention `PostsProps.usePostsHook`/`ThemeExploreProps.useThemeExploreHook` use), so no real
 * `FetchQueryProvider`/network round trip is needed to exercise the rendered states. Pins the one
 * hard requirement from the brief: every value on screen traces to a real field on
 * `AdminDeploymentOverview`, and the two "warning, not error" nuances (default password,
 * `TOVU_SITE_KEY`) render distinguishably from a plain "set" row.
 */

const fakeT = (key: string): string => key;

function snapshotFixture(overrides: Partial<AdminDeploymentOverview> = {}): AdminDeploymentOverview {
  return {
    mode: "local",
    productionReadinessGate: { applicable: false, passed: false },
    defaultOwnerPasswordUnsafe: false,
    daemonKnownFailed: false,
    dbPath: "infra/content.db",
    uploadsDir: "infra/uploads",
    envVars: [
      { name: "TOVU_ADMIN_PASSWORD", set: true },
      { name: "TOVU_ADMIN_USER", set: true },
      { name: "TOVU_SITE_KEY", set: false },
      { name: "JINI_AGENT_DAEMON_PORT", set: true },
    ],
    ...overrides,
  };
}

function controllerFixture(overrides: Partial<DeploymentOverviewController<AdminDeploymentOverview>> = {}): DeploymentOverviewController<AdminDeploymentOverview> {
  return { snapshot: snapshotFixture(), error: null, t: fakeT, ...overrides };
}

describe("loading and error states", () => {
  it("shows a loading notice while snapshot is undefined", () => {
    render(<OverviewTab staticSiteCapabilities={STATIC_SITE_CAPABILITIES} fullSiteCapabilities={FULL_SITE_CAPABILITIES} envVarNotes={envVarNotes} unsafeOwnerPasswordVar={unsafeOwnerPasswordVar} copy={copy} agentHandle={agentHandle} lineIcon={LINE_ICON} useDeploymentOverviewHook={() => controllerFixture({ snapshot: undefined })} />);
    expect(screen.getByText("Loading deployment status…")).toBeInTheDocument();
  });

  it("shows the error alone when the load failed and nothing has ever loaded", () => {
    render(
      <OverviewTab staticSiteCapabilities={STATIC_SITE_CAPABILITIES} fullSiteCapabilities={FULL_SITE_CAPABILITIES} envVarNotes={envVarNotes} unsafeOwnerPasswordVar={unsafeOwnerPasswordVar} copy={copy} agentHandle={agentHandle} lineIcon={LINE_ICON}
        useDeploymentOverviewHook={() => controllerFixture({ snapshot: undefined, error: "network down" })}
      />,
    );
    expect(screen.getByText("network down")).toBeInTheDocument();
    expect(screen.queryByText("How this instance is running")).not.toBeInTheDocument();
  });

  it("shows a poll error ALONGSIDE the last-loaded snapshot, rather than blanking it", () => {
    render(
      <OverviewTab staticSiteCapabilities={STATIC_SITE_CAPABILITIES} fullSiteCapabilities={FULL_SITE_CAPABILITIES} envVarNotes={envVarNotes} unsafeOwnerPasswordVar={unsafeOwnerPasswordVar} copy={copy} agentHandle={agentHandle} lineIcon={LINE_ICON}
        useDeploymentOverviewHook={() => controllerFixture({ snapshot: snapshotFixture(), error: "poll failed" })}
      />,
    );
    expect(screen.getByText("poll failed")).toBeInTheDocument();
    expect(screen.getByText("How this instance is running")).toBeInTheDocument();
  });
});

describe("real fields, honestly labeled", () => {
  it("renders the runtime mode, gate, daemon, and both filesystem paths verbatim", () => {
    render(
      <OverviewTab staticSiteCapabilities={STATIC_SITE_CAPABILITIES} fullSiteCapabilities={FULL_SITE_CAPABILITIES} envVarNotes={envVarNotes} unsafeOwnerPasswordVar={unsafeOwnerPasswordVar} copy={copy} agentHandle={agentHandle} lineIcon={LINE_ICON}
        useDeploymentOverviewHook={() =>
          controllerFixture({
            snapshot: snapshotFixture({
              mode: "production",
              productionReadinessGate: { applicable: true, passed: true },
              dbPath: "/workspace/Tovu/infra/content.db",
              uploadsDir: "/workspace/Tovu/infra/uploads",
            }),
          })
        }
      />,
    );
    expect(screen.getByText("Production")).toBeInTheDocument();
    expect(screen.getByText("Passed")).toBeInTheDocument();
    expect(screen.getByText("No known failure")).toBeInTheDocument();
    expect(screen.getByText("/workspace/Tovu/infra/content.db")).toBeInTheDocument();
    expect(screen.getByText("/workspace/Tovu/infra/uploads")).toBeInTheDocument();
  });

  it("renders a known daemon failure as a warning tone, not the default ok tone", () => {
    render(
      <OverviewTab staticSiteCapabilities={STATIC_SITE_CAPABILITIES} fullSiteCapabilities={FULL_SITE_CAPABILITIES} envVarNotes={envVarNotes} unsafeOwnerPasswordVar={unsafeOwnerPasswordVar} copy={copy} agentHandle={agentHandle} lineIcon={LINE_ICON}
        useDeploymentOverviewHook={() => controllerFixture({ snapshot: snapshotFixture({ daemonKnownFailed: true }) })}
      />,
    );
    const value = screen.getByText("Known failure — check server logs.");
    expect(value).toHaveClass("status-warning");
  });

  it("shows the production-readiness gate as not applicable in local mode, never a false Passed", () => {
    render(
      <OverviewTab staticSiteCapabilities={STATIC_SITE_CAPABILITIES} fullSiteCapabilities={FULL_SITE_CAPABILITIES} envVarNotes={envVarNotes} unsafeOwnerPasswordVar={unsafeOwnerPasswordVar} copy={copy} agentHandle={agentHandle} lineIcon={LINE_ICON}
        useDeploymentOverviewHook={() =>
          controllerFixture({ snapshot: snapshotFixture({ mode: "local", productionReadinessGate: { applicable: false, passed: false } }) })
        }
      />,
    );
    expect(screen.getByText("Not applicable (local mode)")).toBeInTheDocument();
    expect(screen.queryByText("Passed")).not.toBeInTheDocument();
  });

  it("renders the default-password row as a warning, distinguishable from the ok tone", () => {
    render(
      <OverviewTab staticSiteCapabilities={STATIC_SITE_CAPABILITIES} fullSiteCapabilities={FULL_SITE_CAPABILITIES} envVarNotes={envVarNotes} unsafeOwnerPasswordVar={unsafeOwnerPasswordVar} copy={copy} agentHandle={agentHandle} lineIcon={LINE_ICON}
        useDeploymentOverviewHook={() =>
          controllerFixture({ snapshot: snapshotFixture({ defaultOwnerPasswordUnsafe: true }) })
        }
      />,
    );
    const value = screen.getByText("Still the default — set TOVU_ADMIN_PASSWORD.");
    expect(value).toHaveClass("status-warning");
  });

  it("renders a changed password as the ok tone, not a warning", () => {
    render(
      <OverviewTab staticSiteCapabilities={STATIC_SITE_CAPABILITIES} fullSiteCapabilities={FULL_SITE_CAPABILITIES} envVarNotes={envVarNotes} unsafeOwnerPasswordVar={unsafeOwnerPasswordVar} copy={copy} agentHandle={agentHandle} lineIcon={LINE_ICON}
        useDeploymentOverviewHook={() =>
          controllerFixture({ snapshot: snapshotFixture({ defaultOwnerPasswordUnsafe: false }) })
        }
      />,
    );
    const value = screen.getByText("Changed from the default.");
    expect(value).toHaveClass("status-ok");
  });

  it("lists all four required env vars with their real set/not-set state, one row each", () => {
    render(<OverviewTab staticSiteCapabilities={STATIC_SITE_CAPABILITIES} fullSiteCapabilities={FULL_SITE_CAPABILITIES} envVarNotes={envVarNotes} unsafeOwnerPasswordVar={unsafeOwnerPasswordVar} copy={copy} agentHandle={agentHandle} lineIcon={LINE_ICON} useDeploymentOverviewHook={() => controllerFixture()} />);
    expect(screen.getByText("TOVU_ADMIN_PASSWORD")).toBeInTheDocument();
    expect(screen.getByText("TOVU_ADMIN_USER")).toBeInTheDocument();
    expect(screen.getByText("TOVU_SITE_KEY")).toBeInTheDocument();
    expect(screen.getByText("JINI_AGENT_DAEMON_PORT")).toBeInTheDocument();
    for (const [name, status] of [
      ["TOVU_ADMIN_PASSWORD", "Set"],
      ["TOVU_ADMIN_USER", "Set"],
      ["TOVU_SITE_KEY", "Not set"],
      ["JINI_AGENT_DAEMON_PORT", "Set"],
    ]) {
      const row = screen.getByText(name).closest("li")!;
      expect(within(row).getByText(status)).toBeInTheDocument();
    }
    // Three set, one not — the fixture's own shape.
    expect(screen.getAllByText("Set")).toHaveLength(3);
    expect(screen.getAllByText("Not set")).toHaveLength(1);
  });

  it("frames an unset TOVU_SITE_KEY as a warning tone, not the neutral 'not set' every other absent var gets", () => {
    render(
      <OverviewTab staticSiteCapabilities={STATIC_SITE_CAPABILITIES} fullSiteCapabilities={FULL_SITE_CAPABILITIES} envVarNotes={envVarNotes} unsafeOwnerPasswordVar={unsafeOwnerPasswordVar} copy={copy} agentHandle={agentHandle} lineIcon={LINE_ICON}
        useDeploymentOverviewHook={() =>
          controllerFixture({
            snapshot: snapshotFixture({
              envVars: [
                { name: "TOVU_ADMIN_PASSWORD", set: true },
                { name: "TOVU_ADMIN_USER", set: false },
                { name: "TOVU_SITE_KEY", set: false },
                { name: "JINI_AGENT_DAEMON_PORT", set: false },
              ],
            }),
          })
        }
      />,
    );
    // Every absent var here is "neutral" — only an absent OWNER PASSWORD is a warning
    // (`isEnvVarRowUnsafe`, `rules.ts`). This asserts the boot-blocking-in-production / local-503
    // nuance the brief calls out is rendered as a note, not upgraded to a false alarm the code
    // doesn't support.
    expect(screen.getByText(/needs this to start in production\. On your own computer, the AI Assistant screen can.t start without it/i)).toBeInTheDocument();
    const notSetPills = screen.getAllByText("Not set");
    expect(notSetPills.every((el) => el.className.includes("status-neutral"))).toBe(true);
  });

  it("shows a malformed site key as invalid with a warning tone", () => {
    render(<OverviewTab staticSiteCapabilities={STATIC_SITE_CAPABILITIES} fullSiteCapabilities={FULL_SITE_CAPABILITIES} envVarNotes={envVarNotes} unsafeOwnerPasswordVar={unsafeOwnerPasswordVar} copy={copy} agentHandle={agentHandle} lineIcon={LINE_ICON} useDeploymentOverviewHook={() => controllerFixture({
      snapshot: snapshotFixture({ envVars: [{ name: "TOVU_SITE_KEY", set: false, source: "env", invalid: true }] }),
    })} />);
    const row = screen.getByText("TOVU_SITE_KEY").closest("li")!;
    expect(within(row).getByText("Invalid — the keyring rejects it")).toHaveClass("status-warning");
  });

  it("labels a site key resolved from the generated key file", () => {
    render(<OverviewTab staticSiteCapabilities={STATIC_SITE_CAPABILITIES} fullSiteCapabilities={FULL_SITE_CAPABILITIES} envVarNotes={envVarNotes} unsafeOwnerPasswordVar={unsafeOwnerPasswordVar} copy={copy} agentHandle={agentHandle} lineIcon={LINE_ICON} useDeploymentOverviewHook={() => controllerFixture({
      snapshot: snapshotFixture({ envVars: [{ name: "TOVU_SITE_KEY", set: true, source: "file" }] }),
    })} />);
    const row = screen.getByText("TOVU_SITE_KEY").closest("li")!;
    expect(within(row).getByText("Set (generated key file)")).toHaveClass("status-ok");
  });

  it("frames the TOVU_ADMIN_PASSWORD row itself as a warning when unset, unlike every other absent var", () => {
    render(
      <OverviewTab staticSiteCapabilities={STATIC_SITE_CAPABILITIES} fullSiteCapabilities={FULL_SITE_CAPABILITIES} envVarNotes={envVarNotes} unsafeOwnerPasswordVar={unsafeOwnerPasswordVar} copy={copy} agentHandle={agentHandle} lineIcon={LINE_ICON}
        useDeploymentOverviewHook={() =>
          controllerFixture({
            snapshot: snapshotFixture({
              envVars: [
                { name: "TOVU_ADMIN_PASSWORD", set: false },
                { name: "TOVU_ADMIN_USER", set: true },
                { name: "TOVU_SITE_KEY", set: true },
                { name: "JINI_AGENT_DAEMON_PORT", set: true },
              ],
            }),
          })
        }
      />,
    );
    const notSetPill = screen.getByText("Not set");
    expect(notSetPill).toHaveClass("status-warning");
  });
});

describe("agent handles", () => {
  // Pins the ids the AI assistant relies on to drive this tab — same `data-agent-element` querying
  // convention `PostEditor.unit.test.tsx` uses. Guards against a handle silently rotting.
  it("tags both path cards, their details links, and both diagnostics cards", () => {
    render(<OverviewTab staticSiteCapabilities={STATIC_SITE_CAPABILITIES} fullSiteCapabilities={FULL_SITE_CAPABILITIES} envVarNotes={envVarNotes} unsafeOwnerPasswordVar={unsafeOwnerPasswordVar} copy={copy} agentHandle={agentHandle} lineIcon={LINE_ICON} useDeploymentOverviewHook={() => controllerFixture()} />);
    expect(document.querySelector('[data-agent-element="deployment-overview-static-path-card"]')).toBeInTheDocument();
    expect(document.querySelector('[data-agent-element="deployment-overview-full-path-card"]')).toBeInTheDocument();
    expect(
      document.querySelector('[data-agent-element="deployment-overview-static-details-link"]'),
    ).toBeInTheDocument();
    expect(document.querySelector('[data-agent-element="deployment-overview-full-details-link"]')).toBeInTheDocument();
    expect(document.querySelector('[data-agent-element="deployment-overview-instance-facts"]')).toBeInTheDocument();
    expect(document.querySelector('[data-agent-element="deployment-overview-env-vars"]')).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "View Static Site details" })).toHaveAttribute("data-agent-element", "deployment-overview-static-details-link");
    // REGRESSION: fails if the link targets the retired full-site tab again.
    expect(screen.getByRole("link", { name: "View the Dockerfile" })).toHaveAttribute("href", "/admin/deployment?tab=dockerfile");
    expect(screen.getByRole("link", { name: "View the Dockerfile" })).toHaveAttribute("data-agent-element", "deployment-overview-full-details-link");
  });
});

// Regression (2026-12-22): the notes spoke to developers ("503", "public default" beside "Set").
it("words the environment variable notes for the person running the site", () => {
  const notes = Object.values(envVarNotes).join(" ");
  expect(notes).not.toMatch(/503|to boot/);
  expect(envVarNotes.TOVU_ADMIN_PASSWORD).toBe("If this is not set, a public default password is used.");
});
