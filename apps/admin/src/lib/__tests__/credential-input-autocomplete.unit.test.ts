import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import { createElement, Fragment } from "react";
import { UiKitProvider } from "@jini-ai/ui/react-kit";
import { uiKit } from "@/integrations/jini-kits";
import { renderToStaticMarkup } from "react-dom/server";
import { fireEvent, render, waitFor, within } from "@/__tests__/render-with-jini-kits";
import { DEFAULT_PROVIDER_PRESETS, mediaProviderCatalogPolicy } from "@jini-ai/integrations/media-providers/catalog";
import { AgentCliEnvFields, ByokProviderForm, MediaProvidersTab, SourceConfigField, useMediaProvidersTab } from "@jini-ai/ui";
import { Users as JiniUsers } from "@jini-ai/user-management/react";
import { createFakeUsersPort } from "@jini-ai/user-management/react/testing";
import { render as renderWithFetchQuery } from "@/__tests__/fetch-query-render";
import { Login } from "@/features/auth";
import { FetchQueryProvider } from "@/__tests__/fetch-query-provider.test-helper";
import { MEDIA_PROPS } from "@/media-panel";

/**
 * @file Guard: every credential-shaped `<input>` in the admin says what the browser may autofill.
 *
 * Owner report 2026-09-27: Chrome filled a saved password into Users -> Reset password's
 * "New password" (`RevealablePasswordField` had no `autoComplete`), leaving "Confirm" empty and
 * showing "Passwords do not match." Same bug class as `fc64f2d9` (access tokens) and `06375f84`
 * (Composio key, create-site key): each was fixed one field at a time, and nothing stopped the next.
 *
 * Rules, checked over every non-test `.tsx` under `src/`:
 * 1. An `<input>`/`<Input>` whose `type` can be `password` (and every `<SecretInput>`, the shared
 *    eye-toggle field, which is a password input by definition), or whose id/name/label/placeholder names
 *    a credential (password, secret, token, API key, connection string, private key), carries an
 *    explicit `autoComplete`.
 * 2. A field whose `type` can be `password` never uses the literal `"off"`: Chrome ignores `off` on
 *    credential fields by design. Set/change-password and secret fields use `new-password`.
 * 3. Existing-password proof uses `current-password`: the login form and the owner's recovery-kit
 *    reauthentication field. New passwords and recovery codes must not receive a saved login.
 *
 * HTML-string builders are covered on the Jini side: `packages/ui/src/features/mcp-ui/__tests__/
 * surfaces/form.test.ts` ("credential autofill guard") checks that every `type="password"` input a
 * form surface emits carries `autocomplete="new-password"` (Jini 220ca42d; the database-transfer
 * destination form's password field).
 *
 * Parsed with the TypeScript AST, not regex, so comment prose never counts and an arrow function's
 * `=>` inside an attribute cannot cut the element short.
 */

const SRC = path.resolve(__dirname, "../..");
const CREDENTIAL = /passw|secret|token|api[-_ ]?key|credential|connection[-_ ]?string|private[-_ ]?key/i;
const NAMING_ATTRS = new Set(["id", "name", "aria-label", "placeholder"]);

interface InputFinding {
  file: string;
  line: number;
  id: string | null;
  passwordType: boolean;
  credentialNamed: boolean;
  autoComplete: string | null;
}

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name !== "__tests__" && name !== "node_modules") sourceFiles(full, out);
    } else if (name.endsWith(".tsx") && !/\.test\.tsx$/.test(name)) {
      out.push(full);
    }
  }
  return out;
}

/** Only string literals inside an attribute's value: no identifiers, no comments. */
function literalText(init: ts.JsxAttributeValue | undefined): string {
  if (!init) return "";
  const parts: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isStringLiteralLike(node) || ts.isJsxText(node)) parts.push(node.text);
    else if (ts.isTemplateExpression(node)) {
      parts.push(node.head.text);
      for (const span of node.templateSpans) {
        visit(span.expression);
        parts.push(span.literal.text);
      }
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(init);
  return parts.join(" ");
}

/** Resolve literal alternatives; identifiers/undefined cannot prove an autofill contract. */
function stringValues(node: ts.Node | undefined): string[] | null {
  if (!node) return null;
  if (ts.isStringLiteralLike(node)) return [node.text];
  if (ts.isJsxExpression(node)) return stringValues(node.expression);
  if (ts.isParenthesizedExpression(node)) return stringValues(node.expression);
  if (ts.isConditionalExpression(node)) {
    const yes = stringValues(node.whenTrue);
    const no = stringValues(node.whenFalse);
    return yes && no ? [...yes, ...no] : null;
  }
  return null;
}

/** A proof-field exception requires one fixed id, never a conditional choice of field identity. */
function literalInputId(node: ts.JsxSelfClosingElement | ts.JsxOpeningElement, source: ts.SourceFile): string | null {
  const attribute = node.attributes.properties.find((prop): prop is ts.JsxAttribute =>
    ts.isJsxAttribute(prop) && prop.name.getText(source) === "id");
  const values = stringValues(attribute?.initializer);
  return values?.length === 1 ? values[0]! : null;
}

/** Every `<input>`/`<Input>` in `source` that is credential-shaped. Pure, so testable on fixtures. */
function findCredentialInputs(file: string, source: string): InputFinding[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const out: InputFinding[] = [];
  const visit = (node: ts.Node) => {
    if ((ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) && /^(input|Input|SecretInput)$/.test(node.tagName.getText(sf))) {
      // SecretInput renders type="password" itself (a `secret={false}` one forces "off" internally).
      let passwordType = node.tagName.getText(sf) === "SecretInput";
      let credentialNamed = false;
      let autoComplete: string | null = null;
      let typeExpression: ts.Expression | undefined;
      let autoExpression: ts.Expression | undefined;
      for (const prop of node.attributes.properties) {
        if (!ts.isJsxAttribute(prop)) continue;
        const name = prop.name.getText(sf);
        if (name === "type") {
          passwordType ||= /password/.test(literalText(prop.initializer));
          if (prop.initializer && ts.isJsxExpression(prop.initializer)) typeExpression = prop.initializer.expression;
        }
        else if (NAMING_ATTRS.has(name)) credentialNamed ||= CREDENTIAL.test(literalText(prop.initializer));
        else if (name === "autoComplete" || name === "autocomplete") {
          const init = prop.initializer;
          autoComplete = stringValues(init)?.join(" ") ?? "<expression>";
          if (init && ts.isJsxExpression(init)) autoExpression = init.expression;
        }
      }
      // Dynamic field kinds may use "off" only in the SAME branch that renders a non-password.
      if (passwordType && typeExpression && autoExpression &&
          ts.isConditionalExpression(typeExpression) && ts.isConditionalExpression(autoExpression) &&
          typeExpression.condition.getText(sf) === autoExpression.condition.getText(sf)) {
        const values: string[] = [];
        for (const [type, auto] of [[typeExpression.whenTrue, autoExpression.whenTrue], [typeExpression.whenFalse, autoExpression.whenFalse]]) {
          if (stringValues(type)?.includes("password")) values.push(...(stringValues(auto) ?? ["<expression>"]));
        }
        if (values.length) autoComplete = values.join(" ");
      }
      if (passwordType || credentialNamed) {
        out.push({ file, line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1, id: literalInputId(node, sf), passwordType, credentialNamed, autoComplete });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

/** Validate the presence and resolution of the token before applying field-specific policy.
 * @complexity O(a) time and space, where a is the autocomplete attribute length. */
function autocompleteProblem(finding: InputFinding): string | null {
  if (finding.autoComplete === null) return "credential input has no autoComplete";
  if (finding.passwordType && finding.autoComplete === "off") return "password input uses \"off\" (Chrome ignores it)";
  if (!finding.autoComplete.trim() || finding.autoComplete.includes("<expression>")) return "credential input has unresolved or empty autoComplete";
  return null;
}

/** Existing-password proof fields use current-password; other password fields use new-password.
 * @complexity O(a) time and space, where a is the resolved autocomplete attribute length. */
function passwordPolicyProblem({ finding, autoComplete }: { finding: InputFinding; autoComplete: string }): string | null {
  // This exact field proves the existing owner password before issuing recovery codes; the
  // other password fields in the same component choose a NEW password and stay new-password.
  const currentPassword = finding.file === "features/auth/Login.tsx" ||
    (finding.file === "features/security/RecoveryCodesCard.tsx" && finding.id === "recovery-current-password");
  if (finding.credentialNamed && !currentPassword && autoComplete.split(" ").includes("current-password")) {
    return "secret input uses sign-in autoComplete";
  }
  if (finding.passwordType && autoComplete.split(" ").some(value => value !== (currentPassword ? "current-password" : "new-password"))) {
    return "password input has an inappropriate autoComplete";
  }
  return null;
}

/** Preserve one first diagnostic per field and its source location.
 * @complexity O(total token and source-location text) time and space across all findings. */
function violations(findings: InputFinding[]): string[] {
  const hits: string[] = [];
  for (const finding of findings) {
    const problem = autocompleteProblem(finding) ?? (finding.autoComplete === null ? null :
      passwordPolicyProblem({ finding, autoComplete: finding.autoComplete }));
    if (problem) hits.push(`${finding.file}:${finding.line}: ${problem}`);
  }
  return hits;
}

function scanAdmin(): InputFinding[] {
  return scanDir(SRC);
}

function scanDir(root: string): InputFinding[] {
  return sourceFiles(root).flatMap((full) => findCredentialInputs(path.relative(root, full), readFileSync(full, "utf8")));
}

describe("findCredentialInputs: the detector", () => {
  it("recognizes only the recovery kit's existing-password proof, without exempting its other fields", () => {
    const file = "features/security/RecoveryCodesCard.tsx";
    const proof = '<SecretInput id="recovery-current-password" autoComplete="current-password" />';
    expect(violations(findCredentialInputs(file, proof))).toEqual([]);
    expect(violations(findCredentialInputs("other.tsx", proof))).toHaveLength(1);
    expect(violations(findCredentialInputs(file, proof.replace('id="recovery-current-password"', 'id="desktop-owner-password"')))).toHaveLength(1);
    expect(violations(findCredentialInputs(file, proof.replace('id="recovery-current-password"', 'id={proof ? "recovery-current-password" : "desktop-owner-password"}')))).toHaveLength(1);
    for (const attribute of ['autoComplete="off"', 'autoComplete={undefined}', '']) {
      expect(violations(findCredentialInputs(file, proof.replace('autoComplete="current-password"', attribute)))).toHaveLength(1);
    }
  });

  it.each(['{undefined}', '""', '{autoComplete}', '{reveal ? "off" : "new-password"}', '"current-password"'])(
    "rejects unproven or inappropriate password autoComplete=%s", (value) => {
      expect(violations(findCredentialInputs("secret.tsx", `<input type="password" autoComplete=${value} />`))).toHaveLength(1);
    },
  );

  it("treats every SecretInput as a password field", () => {
    expect(violations(findCredentialInputs("secret.tsx", '<SecretInput label="Key" />'))).toEqual(["secret.tsx:1: credential input has no autoComplete"]);
    expect(violations(findCredentialInputs("secret.tsx", '<SecretInput label="Key" autoComplete="off" />'))).toHaveLength(1);
    expect(violations(findCredentialInputs("secret.tsx", '<SecretInput label="Key" autoComplete="new-password" />'))).toEqual([]);
  });

  it("rejects sign-in autocomplete on a revealed API-key field", () => {
    expect(violations(findCredentialInputs("secret.tsx", '<input type="text" id="api-key" autoComplete="current-password" />'))).toHaveLength(1);
  });

  it("accepts literal alternatives and correlated non-password off branches", () => {
    expect(violations(findCredentialInputs("secret.tsx", [
      '<input type="password" autoComplete={reveal ? "new-password" : "new-password"} />',
      '<input type={field.secret ? "password" : "text"} autoComplete={field.secret ? "new-password" : "off"} />',
    ].join("\n")))).toEqual([]);
    expect(violations(findCredentialInputs("secret.tsx",
      '<input type={field.secret ? "password" : "text"} autoComplete={field.secret ? "off" : "new-password"} />',
    ))).toHaveLength(1);
  });

  it("flags a conditional password type with no autoComplete, even with an arrow function before it", () => {
    const src = `const x = <input onChange={(e) => f(e)} type={v ? "text" : "password"} />;`;
    expect(violations(findCredentialInputs("a.tsx", src))).toEqual(["a.tsx:1: credential input has no autoComplete"]);
  });

  it("flags a credential-named text field and a password field set to off", () => {
    const src = [
      `const a = <input id="api-key" type="text" />;`,
      `const b = <input type="password" autoComplete="off" />;`,
    ].join("\n");
    expect(violations(findCredentialInputs("a.tsx", src))).toEqual([
      "a.tsx:1: credential input has no autoComplete",
      'a.tsx:2: password input uses "off" (Chrome ignores it)',
    ]);
  });

  it("ignores comment prose and plain fields, and accepts new-password", () => {
    const src = [
      `// <input type="password" />`,
      `const a = <div>{/* <input type="password" /> */}<input type="search" placeholder="Search" /></div>;`,
      `const b = <input type="password" autoComplete="new-password" />;`,
    ].join("\n");
    expect(violations(findCredentialInputs("a.tsx", src))).toEqual([]);
  });
});

function renderLoginPasswordFields(): HTMLInputElement[] {
  const useLoginHook = () => ({ username: "", setUsername: vi.fn(), password: "", setPassword: vi.fn(), error: null, busy: false, submit: vi.fn() });
  const { container } = renderWithFetchQuery(createElement(Login, { onLogin: vi.fn(), useAdminLocaleHook: () => "en", useLoginHook }));
  // Only the sign-in form itself (the owner-recovery form beside it chooses a NEW password).
  const form = container.querySelector('input[autocomplete="username"]')?.closest("form");
  expect(form).toBeTruthy();
  const passwords = [...form!.querySelectorAll<HTMLInputElement>('input[type="password"]')];
  return passwords;
}

async function renderOwnPasswordReset() {
  const port = createFakeUsersPort({}, { users: [{
    principalId: "credential-guard-user", workspaceId: "credential-guard",
    username: "autofill-guard", status: "active", createdAt: "2026-10-07T00:00:00.000Z",
    roleIds: [], policyIds: [],
  }] });
  const view = render(createElement(FetchQueryProvider, null,
    createElement(JiniUsers, { port, translate: (key: string) => key, queryScope: "credential-guard", openOwnPasswordReset: true }),
  ));
  await waitFor(() => expect(view.container.querySelectorAll('input[type="password"]')).toHaveLength(2));
  return view;
}

describe("admin credential inputs", () => {
  const findings = scanAdmin();

  it("scans a non-trivial set (a detector that finds nothing proves nothing)", async () => {
    const fieldIds = findings.map(({ id }) => id);
    expect(fieldIds).not.toContain("site-key-supabase");
    expect(fieldIds).toEqual(expect.arrayContaining([
      "site-admin-password",
      "sites-import-owner-password",
      "sites-import-owner-confirm",
      "sites-import-saved-keys-password",
    ]));

    // Login and password reset moved to Jini. Count the actual shipped inputs and
    // check their policy before including them in the same eight-field floor.
    const login = renderLoginPasswordFields();
    expect(login.map((field) => field.autocomplete)).toEqual(["current-password"]);
    const reset = await renderOwnPasswordReset();
    const resetFields = [...reset.container.querySelectorAll<HTMLInputElement>('input[type="password"]')];
    expect(resetFields.map((field) => field.autocomplete)).toEqual(["new-password", "new-password"]);
    expect(findings.length + login.length + resetFields.length).toBeGreaterThanOrEqual(8);
  });

  it("every credential-shaped input has an explicit, honored autoComplete", () => {
    expect(violations(findings)).toEqual([]);
  });

  it("the login form keeps username + current-password", () => {
    // The Login markup moved to `@jini-ai/admin/screens/auth/Login` (w3-users-sec), so it is no longer
    // in this source scan: render the host-bound screen and read the attributes it actually emits.
    expect(renderLoginPasswordFields().map((input) => input.getAttribute("autocomplete"))).toEqual(["current-password"]);
  });

  it("the installed Jini reset-password fields use new-password, hidden and revealed", async () => {
    // UsersPanel renders this package entry after extraction. Rendering it covers linked source
    // and published dist alike; scanning the removed Tovu Users.tsx would guard no actual field.
    const view = await renderOwnPasswordReset();
    for (const label of ["New password", "Confirm new password"]) {
      expect(view.getByLabelText(label).getAttribute("autocomplete")).toBe("new-password");
    }
    for (const label of ["New password", "Confirm new password"]) {
      fireEvent.click(view.getByRole("button", { name: `Show ${label}` }));
      expect(view.getByRole("button", { name: `Hide ${label}` }).getAttribute("aria-pressed")).toBeNull();
    }
    for (const label of ["New password", "Confirm new password"]) {
      const input = view.getByLabelText(label);
      expect(input.getAttribute("type")).toBe("text");
      expect(input.getAttribute("autocomplete")).toBe("new-password");
    }
  });
});

describe("installed Jini credential components", () => {
  const noop = () => {};
  it("the External Providers host slot renders a protected credential input", () => {
    const container = document.createElement("div");
    container.innerHTML = renderToStaticMarkup(createElement(UiKitProvider, { kit: uiKit, children:
      createElement(MEDIA_PROPS.kit.ExternalProvidersPanel, {
        locale: "en", catalog: [{ id: "fixture", label: "Fixture" }],
        useAdminThemeBoundaryHook: () => ({ "data-theme": "light" as const }),
      }),
    }));
    const passwords = container.querySelectorAll('input[type="password"]');
    expect(passwords).toHaveLength(1);
    expect(passwords[0].getAttribute("autocomplete")).toBe("new-password");
  });

  const components = [
    {
      name: "BYOK form", credential: /^API key/, ordinary: /^Base URL/, ordinaryType: "url", ordinaryAutocomplete: null,
      build: () => createElement(ByokProviderForm, {
        config: { protocol: "openai", providerId: null, apiKey: "", baseUrl: "https://example.test/v1", model: "fixture" },
        presets: DEFAULT_PROVIDER_PRESETS, onConfigChange: noop, preset: null, modelDiscovery: { status: "idle" },
        connectionTest: { status: "idle" }, onTestConnection: noop,
      }),
    },
    {
      name: "agent CLI environment", credential: "API key", ordinary: "Config directory", ordinaryType: "text", ordinaryAutocomplete: "off",
      build: () => createElement(AgentCliEnvFields, {
        agentId: "fixture", config: { agentId: "fixture", modelByAgentId: {} }, onChange: noop,
        fields: [
          { agentId: "fixture", envKey: "API_KEY", label: "API key", secret: true },
          { agentId: "fixture", envKey: "CONFIG_DIR", label: "Config directory" },
        ],
      }),
    },
    {
      name: "source configuration", credential: "API key", ordinary: "Source URL", ordinaryType: "url", ordinaryAutocomplete: null,
      build: () => createElement(Fragment, null,
        createElement(SourceConfigField, { spec: { key: "apiKey", label: "API key", kind: "password" }, value: "", onChange: noop }),
        createElement(SourceConfigField, { spec: { key: "url", label: "Source URL", kind: "url" }, value: "", onChange: noop }),
      ),
    },
    {
      name: "media providers", credential: "Fixture API key", ordinary: "Fixture Base URL", ordinaryType: "url", ordinaryAutocomplete: null,
      build: () => createElement(MediaProvidersTab, {
        useMediaProvidersTabHook: useMediaProvidersTab,
        catalog: [{ id: "fixture", label: "Fixture" }], catalogPolicy: mediaProviderCatalogPolicy, initialProviders: {},
        port: {
          fetchMediaProviders: async () => { throw new Error("static credential render must not fetch"); },
          saveMediaProviders: async () => { throw new Error("static credential render must not save"); },
        },
      }),
    },
  ] as const;

  it.each(components)("$name protects its labeled credential field and excludes its ordinary field", fixture => {
    const container = document.createElement("div");
    container.innerHTML = renderToStaticMarkup(createElement(UiKitProvider, { kit: uiKit, children: fixture.build() }));
    const view = within(container);
    const credential = view.getByLabelText(fixture.credential);
    const ordinary = view.getByLabelText(fixture.ordinary);
    expect(credential).toHaveAttribute("type", "password");
    expect(credential).toHaveAttribute("autocomplete", "new-password");
    expect(ordinary).toHaveAttribute("type", fixture.ordinaryType);
    expect(ordinary.getAttribute("autocomplete")).toBe(fixture.ordinaryAutocomplete);
    expect([...container.querySelectorAll('input[type="password"], input[autocomplete="new-password"]')]).toEqual([credential]);
  });
});
