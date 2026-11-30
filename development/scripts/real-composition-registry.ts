import fs from "node:fs";
import path from "node:path";

// These are Tovu's registry domains, not a general test-discovery convention. Keep browser and
// desktop journeys out: their boot and evidence requirements belong to T34.
const suitesByDomain = {
  "auth-rbac": ["admin-logout-session", "rbac-grants-real-composition", "users-admin-real-composition", "member-magic-link-real-composition", "credentials-real-composition"],
  "content-cms": ["trash-purge-real-composition", "change-set-revert-real-composition", "redirects-real-composition", "collections-entries-real-composition", "menus-real-composition", "pages-real-composition", "media-real-composition", "taxonomy-terms-real-composition", "comments-moderation-real-composition", "forms-real-composition", "widgets-regions-real-composition"],
  "db-recovery": ["gated-mutations-real-composition", "publish-content-import-real-composition", "recovery-restore-real-composition"],
  plugins: ["plugins-real-composition"],
  "settings-export": ["settings-real-composition", "themes-activation-real-composition", "site-export-real-composition"],
  boot: ["pglite-boot-owner", "site-reboot-persistence"],
  concurrency: ["concurrent-saves-and-list-validation"],
} as const;

export type CompositionDomain = keyof typeof suitesByDomain;
export const COMPOSITION_DOMAINS = Object.keys(suitesByDomain) as CompositionDomain[];
const prefix = "apps/website/src/server/__tests__/integration/";
const suffix = ".unrun.integration.test.ts";
const domainBySuite = new Map<string, CompositionDomain>(COMPOSITION_DOMAINS.flatMap(domain =>
  suitesByDomain[domain].map(suite => [suite, domain] as const)));

function readRegisteredFiles({ repoRoot }: { repoRoot: string }, _optional = {}): string[] {
  const registry = fs.readFileSync(path.join(repoRoot, "development/UNRUN-TESTS.md"), "utf8");
  const files = [...new Set([...registry.matchAll(/^- (apps\/website\/src\/server\/__tests__\/integration\/[a-z0-9-]+\.unrun\.integration\.test\.ts)\s*\|/gm)].map(match => match[1]))].sort();
  if (files.length === 0) throw new Error("UNRUN-TESTS.md contains no website composition suites.");
  return files;
}

function validateRegistry({ repoRoot, files }: { repoRoot: string; files: string[] }, _optional = {}): void {
  for (const file of files) {
    const suite = file.slice(prefix.length, -suffix.length);
    if (!domainBySuite.has(suite)) throw new Error(`Classify website registry suite: ${suite} in real-composition-registry.ts.`);
    if (!fs.existsSync(path.join(repoRoot, file))) throw new Error(`Registered composition suite is missing: ${file}. Reconcile its registry entry before running.`);
  }
  for (const name of fs.readdirSync(path.join(repoRoot, prefix))) {
    if (name.endsWith(suffix) && !files.includes(prefix + name)) {
      throw new Error(`Website suite is absent from UNRUN-TESTS.md: ${prefix + name}. Register and classify it before running.`);
    }
  }
}

/** Fail closed on registry drift so a green domain cannot silently omit an authored suite. */
export function selectCompositionFiles(
  { repoRoot, domain }: { repoRoot: string; domain: string }, _optional = {},
): string[] {
  if (domain !== "all" && !COMPOSITION_DOMAINS.includes(domain as CompositionDomain)) {
    throw new Error(`Unknown composition domain: ${domain}. Choose ${COMPOSITION_DOMAINS.join(", ")} or all.`);
  }
  const files = readRegisteredFiles({ repoRoot });
  validateRegistry({ repoRoot, files });
  const selected = files.filter(file => domain === "all" || domainBySuite.get(file.slice(prefix.length, -suffix.length)) === domain);
  if (selected.length === 0) throw new Error(`No website composition suites registered for ${domain}.`);
  return selected;
}
