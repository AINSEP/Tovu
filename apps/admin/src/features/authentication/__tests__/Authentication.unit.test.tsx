import { render, screen } from "@/__tests__/fetch-query-render";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { ADMIN_PANELS } from "@/panels";
import { Placeholder } from "@/components/Placeholder";
import { useHostAdminLocale } from "@/hooks/admin-locale-dependencies.hooks";
import { Authentication } from "../index";

/**
 * @file The Authentication provider-credential preview. Provider panels must expose the real
 * credential shape while remaining unmistakably disabled until a backend contract exists.
 */

describe("Authentication", () => {
  it("is wired into the Authentication panel registry entry", async () => {
    const authenticationPanel = ADMIN_PANELS.find((panel) => panel.id === "authentication");

    expect(authenticationPanel).toBeDefined();
    render(
      <>
        {authenticationPanel?.render({
          view: null,
          params: {},
          query: new URLSearchParams(),
          Placeholder,
          useAdminLocaleHook: useHostAdminLocale,
        })}
      </>,
    );

    // Registry pages now mount through Suspense; assert the real screen after its lazy entry resolves.
    expect(await screen.findByRole("note")).toHaveTextContent(/Signing in with another provider is not available yet/i);
  });

  it("states the current backend boundary on the Home tab", () => {
    render(<Authentication />);

    expect(screen.getByRole("note")).toHaveTextContent(/Tovu signs administrators in with a local username and password/i);
    expect(screen.getByRole("note")).toHaveTextContent(/Signing in with another provider is not available yet/i);
  });

  it("keeps the settings sidebar in the active language without resetting the selected tab", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<Authentication useAdminLocaleHook={() => "es"} />);
    expect(screen.getByRole("complementary", { name: "Secciones de configuración" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Google" }));

    rerender(<Authentication useAdminLocaleHook={() => "de"} />);
    expect(await screen.findByRole("complementary", { name: "Einstellungsbereiche" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Google" })).toHaveAttribute("aria-pressed", "true");
  });

  it.each([
    ["Google", ["Client ID", "Client secret"]],
    ["Facebook", ["App ID", "App secret"]],
    ["LinkedIn", ["Client ID", "Client secret"]],
  ] as const)("renders disabled, required, secret-safe %s credential controls", async (tabLabel, fieldLabels) => {
    const user = userEvent.setup();
    render(<Authentication />);

    await user.click(screen.getByRole("button", { name: tabLabel }));

    expect(screen.getByRole("note")).toHaveTextContent(`${tabLabel} sign-in is not available yet.`);
    expect(screen.getByRole("note")).toHaveTextContent("Tovu does not save them.");
    const [identityInput, secretInput] = fieldLabels.map((fieldLabel) =>
      screen.getByLabelText(new RegExp(`^${fieldLabel}`, "i")),
    );

    expect(identityInput).toBeDisabled();
    expect(identityInput).toBeRequired();
    expect(identityInput).toHaveAttribute("type", "text");
    expect(secretInput).toBeDisabled();
    expect(secretInput).toBeRequired();
    expect(secretInput).toHaveAttribute("type", "password");
    expect(secretInput).toHaveAttribute("autocomplete", "new-password");
    expect(secretInput).toHaveValue("");
    expect(screen.queryByRole("button", { name: /save|enable|connect/i })).not.toBeInTheDocument();
  });
});
