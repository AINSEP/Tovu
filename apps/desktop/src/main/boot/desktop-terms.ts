import path from "node:path";
import type { App, Dialog, Shell } from "electron";
import { readFile } from "node:fs/promises";
import { isNonArrayRecord } from "@jini-ai/core/registration-kit";
import { writeJsonFileAtomicAsync } from "@jini-ai/platform/fs";

interface TermsRelease {
  version: string;
  url: string;
}

type TermsChoice = "read" | "agree" | "quit";

interface DesktopTermsPorts {
  choose: (terms: TermsRelease) => Promise<TermsChoice>;
  open: (input: { url: string }) => Promise<void>;
}

async function readOptionalJson({ filePath }: { filePath: string }, _optional = {}): Promise<unknown> {
  try {
    return JSON.parse(await readFile(filePath, "utf8")) as unknown;
  } catch (error) {
    // An absent policy means this build has no configured agreement. Other read errors must surface.
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

function parseTermsRelease(required: { value: unknown }, _optional = {}): TermsRelease {
  // Release configuration is optional, but a supplied document must have a reviewable version and address.
  if (!isNonArrayRecord(required)) {
    throw new Error("The desktop terms configuration is invalid.");
  }
  const { version, url } = required.value;
  if (typeof version !== "string" || version.trim() === "" || typeof url !== "string") {
    throw new Error("The desktop terms configuration needs a version and an HTTPS address.");
  }
  return { version, url: termsDocumentUrl({ url }) };
}

function termsDocumentUrl({ url }: { url: string }, _optional = {}): string {
  const parsed = URL.parse(url);
  // Only open a web document from the release configuration, without embedded sign-in credentials.
  if (parsed?.protocol !== "https:" || parsed.username || parsed.password) {
    throw new Error("The desktop terms configuration needs an HTTPS address without credentials.");
  }
  return parsed.href;
}

async function isAccepted({ receiptPath, terms }: { receiptPath: string; terms: TermsRelease }, _optional = {}): Promise<boolean> {
  let receipt: unknown;
  try {
    receipt = await readOptionalJson({ filePath: receiptPath });
  } catch (error) {
    // A corrupted receipt cannot prove consent. Offer the agreement again so it can be repaired.
    if (error instanceof SyntaxError) return false;
    throw error;
  }
  const candidate = { value: receipt };
  return isNonArrayRecord(candidate) && candidate.value.version === terms.version && candidate.value.url === terms.url;
}

/** Resolve the local desktop agreement before launching windows, workers, or background services. */
export async function ensureDesktopTerms({ policyPath, receiptPath, ports }: {
  policyPath: string;
  receiptPath: string;
  ports: DesktopTermsPorts;
}, _optional = {}): Promise<boolean> {
  const config = await readOptionalJson({ filePath: policyPath });
  // Development and release builds without an owner-approved agreement have no first-run prompt.
  if (config === undefined) return true;
  const terms = parseTermsRelease({ value: config });
  // An existing receipt applies only to this edition of the agreement in this desktop profile.
  if (await isAccepted({ receiptPath, terms })) return true;

  // Reading opens the user's browser and brings them back to the same explicit choice.
  for (;;) {
    const choice = await ports.choose(terms);
    // Closing or declining must leave no receipt and stop launch.
    if (choice === "quit") return false;
    // Only an explicit Agree click can persist acceptance.
    if (choice === "agree") {
      await writeJsonFileAtomicAsync({ filePath: receiptPath, data: terms }, { createParent: true, mode: 0o600 });
      return true;
    }
    await ports.open({ url: terms.url });
  }
}

export async function confirmDesktopTerms({ app, dialog, shell }: {
  app: Pick<App, "isPackaged" | "getAppPath" | "getPath" | "quit">;
  dialog: Pick<Dialog, "showMessageBox">;
  shell: Pick<Shell, "openExternal">;
}): Promise<boolean> {
  if (!app.isPackaged) return true;
  const accepted = await ensureDesktopTerms({
    policyPath: path.join(app.getAppPath(), "desktop-terms.json"),
    receiptPath: path.join(app.getPath("userData"), "desktop-terms-agreement.json"),
    ports: {
      open: ({ url }) => shell.openExternal(url),
      choose: async ({ version }) => {
        const { response } = await dialog.showMessageBox({
          type: "info", title: "Terms of Service", message: "Review the Terms of Service",
          detail: `Version ${version}. Select Agree to continue using this app.`,
          buttons: ["Read Terms", "Agree", "Quit"], defaultId: 0, cancelId: 2,
        });
        // Closing the native dialog is treated the same as selecting Quit.
        return (["read", "agree", "quit"] as const)[response] ?? "quit";
      },
    },
  });
  if (!accepted) app.quit();
  return accepted;
}
