import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import test from "node:test";

import { parseAgentPluginManifest } from "@jini-ai/agent-plugins/lifecycle";
import { parseAgentPluginMcpConfig } from "@jini-ai/agent-plugins/lifecycle";
import { packAgentPluginDirectory } from "../../lifecycle.js";
import { agentPluginSourceDir } from "../../../../../../../development/test-support/agent-plugin-source.mjs";

/**
 * @file The `github` bundled Agent Plugin's package is VALID, INSTALLABLE, host-AGNOSTIC, and still
 * says the specific things it was built to say.
 *
 * Mirrors `content/agent-plugin-overlays/fly/__tests__/bundled-package.test.mjs` and
 * `bundled-site-compliance-package.unit.test.ts` deliberately — same kinds of assertion, for the
 * same reasons — with one whole class those two do not need:
 *
 * **Host-agnosticism is a CONTENT CONTRACT here, not a style preference.** This plugin exists
 * because GitHub know-how was previously entangled with fly.io deploy procedure inside
 * the old `tovu-deploy-fly` plugin (merged into `deploy` 2026-09-29), which made it unreusable by
 * any future host plugin (Render, Railway) and made two plugins' skills overlap in the assistant's
 * prompt. Every enabled plugin's skill reaches that prompt SIMULTANEOUSLY, so an overlapping
 * instruction is a contradiction rather than emphasis. A later edit that "helpfully" adds one fly.toml example back here would silently undo both
 * properties while every other assertion in this file still passed — so the absence gets its own
 * test, across every file in the package rather than SKILL.md alone.
 *
 * The rules asserted below are each a real, paid-for failure: a dispatch reported as a deploy, a
 * push to a branch no trigger names, a force-push that dropped two build args from a MODIFIED file
 * nobody diffed, a 403 on an org listing misread as a dead credential, and a rendered static export
 * committed where app source was needed.
 */

const PACKAGE_ROOT = agentPluginSourceDir({ pluginId: "github" });
const SKILL_DIR = path.join(PACKAGE_ROOT, "skills", "github");

async function readPackageFile(relativePath: string): Promise<string> {
  return readFile(path.join(PACKAGE_ROOT, relativePath), "utf8");
}

async function readSkill(): Promise<string> {
  return readFile(path.join(SKILL_DIR, "SKILL.md"), "utf8");
}

async function readReference(name: string): Promise<string> {
  return readFile(path.join(SKILL_DIR, "references", name), "utf8");
}

test("plugin.json parses under the Agent Plugins v1.0.0 validator", async () => {
  const parsed = parseAgentPluginManifest({ value: JSON.parse(await readPackageFile("plugin.json")) });
  assert.equal(parsed.ok, true);
  assert.equal(parsed.ok && parsed.manifest.name, "github");
  assert.deepEqual(parsed.ok ? parsed.warnings : ["unreachable"], []);
});

test("plugin.json's keywords carry the vocabulary that moved off the fly deploy procedure", async () => {
  const parsed = parseAgentPluginManifest({ value: JSON.parse(await readPackageFile("plugin.json")) });
  assert.equal(parsed.ok, true);
  const keywords = new Set(parsed.ok ? (parsed.manifest.keywords ?? []) : []);
  for (const expected of ["github", "commit", "actions", "github-actions", "workflow-dispatch", "ci", "secrets", "branch"]) {
    assert.ok(keywords.has(expected), `plugin.json keywords must include '${expected}' — it is a primary discovery term`);
  }
});

test("mcp.json declares ZERO servers — this plugin ships no server, it drives existing native tools", async () => {
  const parsed = parseAgentPluginMcpConfig({ value: JSON.parse(await readPackageFile("mcp.json")) });
  assert.equal(parsed.ok, true);
  assert.deepEqual(
    parsed.ok ? parsed.config.serverIds : ["unreachable"],
    [],
    "adding a server here would declare a capability nothing in this repo can run — every step goes " +
      "through custom_credential_make_request / custom_credential_write_files, both NATIVE tools " +
      "(features/custom-credentials)",
  );
});

test("the eponymous skill folder exists — run-start injection resolves skills/<pluginId>/SKILL.md by that exact name", async () => {
  assert.ok((await readSkill()).length > 0);
});

test("the package packs through the real installer's own packer, every reference included", async () => {
  const packed = await packAgentPluginDirectory({ sourceDir: PACKAGE_ROOT });

  assert.ok(packed.files.includes("plugin.json"));
  assert.ok(packed.files.includes("skills/github/SKILL.md"));

  for (const reference of [
    "skills/github/references/actions.md",
    "skills/github/references/repo-files.md",
    "skills/github/references/auth-and-tokens.md",
    "skills/github/references/source-control.md",
    "skills/github/references/site-backup.md",
  ]) {
    assert.ok(packed.files.includes(reference), `${reference} must survive packing — the assistant reads it off disk`);
  }

  assert.match(packed.sha256, /^[a-f0-9]{64}$/);
});

test("SKILL.md points at every reference file, and every reference file is pointed at", async () => {
  const references = (await readdir(path.join(SKILL_DIR, "references"))).sort();
  assert.deepEqual(references, ["actions.md", "auth-and-tokens.md", "repo-files.md", "site-backup.md", "source-control.md"]);

  const skill = await readSkill();
  for (const reference of references) {
    assert.ok(skill.includes(`references/${reference}`), `SKILL.md must point at references/${reference} — an unreferenced asset is one nothing reads`);
  }
});

test("the package knows NOTHING about fly.io — every file, not just SKILL.md", async () => {
  // The owner's hard constraint. This plugin must stay reusable by a future Render/Railway host
  // plugin, and the `deploy` plugin must stay the ONE place fly-specific rules live. A single
  // fly.toml example added back here re-entangles the two and reintroduces the prompt-level
  // contradiction this split exists to end.
  const packed = await packAgentPluginDirectory({ sourceDir: PACKAGE_ROOT });
  const forbidden = [/\bfly\.io\b/i, /\bflyctl\b/i, /\bfly\.toml\b/i, /FLY_API_TOKEN/, /machines\.dev/i, /\bfly secrets\b/i];

  for (const relativePath of packed.files) {
    const body = await readPackageFile(relativePath);
    for (const pattern of forbidden) {
      assert.ok(!pattern.test(body), `${relativePath} must not mention ${pattern} — this plugin is host-agnostic by design`);
    }
  }
});

test("SKILL.md declares its own scope and disclaims deploy/host semantics", async () => {
  const skill = await readSkill();
  assert.match(skill, /## Scope/);
  // The reason, not just the rule: overlapping skills reach one prompt together.
  assert.match(skill, /same time|simultaneous/i);
  assert.match(skill, /contradiction/i);
});

test("SKILL.md: a repository secret is ALWAYS the human's step, and says WHY", async () => {
  const skill = await readSkill();
  const auth = await readReference("auth-and-tokens.md");
  assert.ok(skill.includes("### Rule 1 — A repository secret is ALWAYS the human's step. This is not negotiable."));
  assert.ok(skill.includes("So you never call `PUT /repos/{owner}/{repo}/actions/secrets/{name}`, you never fetch\n`.../actions/secrets/public-key` in order to encrypt something, and you never ask a human to paste\na token into the chat so you can do it for them."));
  assert.ok(skill.includes("You hand them the exact instruction instead:"));
  assert.ok(skill.includes("Go to **Settings → Secrets and variables → Actions → New repository secret**"));
  assert.ok(auth.includes("Then **wait for confirmation before dispatching anything that needs it.**"));

  // The mechanism is the whole argument — a rule with no reason gets treated as friction and
  // routed around. Encrypting against the repo's public key means holding the plaintext.
  assert.match(skill, /public key/i);
  assert.match(skill, /failure mode/i);
  assert.match(auth, /public key/i);

  // The specific API call that must never be made.
  assert.match(auth, /actions\/secrets/);
  assert.ok(/never/i.test(auth));

  // And the imperative forms a drifting edit would introduce. Checked as instructions, not as the
  // bare word "token" — both documents necessarily discuss tokens in order to forbid handling them.
  for (const document of [skill, auth]) {
    for (const banned of [
      /(?:^|\n)\s*(?:[-*]\s*)?(?:upload|set|create|write|store)\s+(?:the\s+)?(?:repo|repository)\s+secrets?\b[^\n]*custom_credential_make_request/i,
      /ask (the |a )?(human|operator|user) (for|to paste) (the |their )?(api )?token/i,
      /set the (repo(sitory)? )?secret (yourself|via the api|through the api)/i,
      /paste the token into/i,
      /echo the token/i,
    ]) {
      assert.ok(!banned.test(document), `must not contain an instruction matching ${banned}`);
    }
  }
});

test("SKILL.md: a 204 dispatch means QUEUED, never deployed", async () => {
  const skill = await readSkill();
  assert.ok(skill.includes("### Rule 2 — A 204 from a workflow dispatch means QUEUED. It does not mean anything ran."));
  assert.match(skill, /204/);
  assert.match(skill, /queued/i);
  assert.match(skill, /Never report success/i);

  const actions = await readReference("actions.md");
  assert.match(actions, /204 with an empty body/);
  assert.match(actions, /queued/i);
});

test("SKILL.md: a workflow only fires on the branch its own trigger names", async () => {
  const skill = await readSkill();
  assert.match(skill, /only fires on the branch/i);
  // The silent half is the dangerous half: no run, no error, no warning.
  assert.match(skill, /nothing happen|does \*\*nothing\*\*|no run, no error/i);
  assert.match(skill, /default_branch/);
});

test("SKILL.md: editing an existing file means diffing the MODIFIED files, not just added and deleted", async () => {
  const skill = await readSkill();

  assert.match(skill, /MODIFIED/);
  assert.match(skill, /added and deleted|added.*deleted/i);
  // The incident that paid for the rule. Losing the concrete story turns a hard rule back into
  // generic advice about being careful.
  assert.match(skill, /force-push/i);
  assert.match(skill, /build-arg|build args?/i);

  // And the remedy, which is what makes it actionable: read the current content first, because the
  // write replaces the WHOLE file rather than patching it.
  assert.match(skill, /replaces a file's \*\*entire content\*\*|does not patch/i);
  assert.match(await readReference("repo-files.md"), /does not patch/i);
});

test("SKILL.md: a 403 on an org-wide listing is a permission BOUNDARY, not a broken credential", async () => {
  const skill = await readSkill();
  assert.match(skill, /403/);
  assert.match(skill, /org-wide|account-wide/i);
  assert.match(skill, /app-scoped|repo-scoped/i);
  assert.match(skill, /not a broken credential|BOUNDARY/i);
  // The actionable half: prefer per-resource endpoints over listings.
  assert.match(skill, /per-resource/i);

  const auth = await readReference("auth-and-tokens.md");
  assert.match(auth, /per-resource/i);
  // A 403 caused by a spent rate limit is the other thing misdiagnosed as a dead token.
  assert.match(auth, /x-ratelimit-remaining/i);
});

test("SKILL.md distinguishes pushing app source from committing a rendered static export", async () => {
  const skill = await readSkill();
  assert.match(skill, /app source/i);
  assert.match(skill, /rendered static export|static export/i);
  assert.match(skill, /commit through source control/);
  assert.match(skill, /write named repository files with confirmation/);

  const sourceControl = await readReference("source-control.md");
  // The two facts that make the distinction real rather than a naming quibble: the export tool
  // generates its own content and DELETES paths it previously wrote, and it reads a different
  // credential store entirely.
  assert.match(sourceControl, /delete/i);
  assert.match(sourceControl, /filesDeleted/);
  assert.match(sourceControl, /Source Control page/);
  assert.match(sourceControl, /Access Tokens/);
});

test("site-backup.md: a site backup is plan-then-push, private-only, and never forced", async () => {
  const skill = await readSkill();
  const backup = await readReference("site-backup.md");

  // The three-way choice is the thing a model gets wrong: a backup of the site itself is neither
  // the rendered export nor a handful of named files.
  assert.match(skill, /preview a site backup/);
  for (const tool of ["preview a site backup", "publish the site backup", "commit through source control", "write named repository files with confirmation"]) {
    assert.ok(backup.includes(tool), `site-backup.md must name ${tool} — the choice between them is the reason it exists`);
  }

  // The database holds user data, so a public or internal repository is refused, not warned about.
  assert.match(backup, /REPOSITORY_NOT_PRIVATE/);
  assert.match(backup, /private/i);

  // A missing credential and an undecryptable one are different fixes; the second starts with the
  // site key, and swapping the GitHub token would not help.
  assert.match(backup, /CREDENTIAL_NOT_FOUND/);
  assert.match(backup, /CREDENTIAL_UNREADABLE/);
  assert.match(backup, /Site key/);
  // Tovu's Site key start commands (`npm run dev`, `npm run desktop`) moved to the overlay with
  // D-W5; content/agent-plugin-overlays/github/__tests__/github-overlay.test.mjs pins them.

  // Every "the world moved since the plan" outcome is answered by planning again, never by force.
  for (const code of ["PLAN_EXPIRED", "PLAN_STALE", "DIVERGED_BRANCH", "LIMIT_EXCEEDED"]) {
    assert.ok(backup.includes(code), `site-backup.md must say what to do on ${code}`);
  }
  assert.match(backup, /plan again|re-plan/i);
  assert.match(backup, /never force/i);

  // The limits, as numbers: a model that does not know them promises backups that cannot happen.
  assert.match(backup, /100 MiB/);
  assert.match(backup, /1 GiB/);
  assert.match(backup, /3000 files/);
});

// Shell, git and gh are deliberately allowed (no restriction on tools). What must hold is that the
// saved credential is used through the GitHub tools and never reaches the model.
test("SKILL.md keeps the saved token behind the GitHub tools, and never invents a tool", async () => {
  const skill = await readSkill();
  assert.match(skill, /Use these tools for anything that needs the saved GitHub credential/i);
  assert.match(skill, /Never put that token in your\s+context/i);
  // The host allowlist is a security property, not an obstacle — a drift that framed it as one
  // would invite exactly the "try another host" behaviour it exists to prevent.
  assert.match(skill, /allowlist/i);
  assert.match(skill, /before any request is sent/i);

  // This plugin ships no server, so it must not promise a tool that does not exist.
  assert.match(skill, /ships no MCP server|adds no tool/i);
});

/**
 * The deploy-ref gap (ADS-memory/reports/2026-09-18-deploy-ref-gap.md, §G4 and recommendation W2).
 *
 * A production deploy on 2026-09-18 succeeded and changed nothing on the live site: the dispatch
 * named the ref `main`, `main` had not moved since 2026-09-11, and NO layer — workflow, plugin or
 * tool — ever told the operator which commit they were shipping. A branch name cannot distinguish
 * "your work is on this ref" from "your work is 480 commits away from this ref"; only a SHA and a
 * date can, and both are one GET away on an endpoint this procedure already had a credential for.
 *
 * These assertions pin the RESOLUTION STEP, not its wording: the endpoint, the three fields read
 * off it, and the two properties a later edit would most plausibly drop — that the step reports
 * rather than gates (gating is a separate, owner-only decision), and that the assistant must not
 * pretend to see a local working copy it has no shell to read.
 */

test("actions.md: the ref is RESOLVED to a commit before dispatch, via the branches endpoint", async () => {
  const actions = await readReference("actions.md");

  assert.ok(
    actions.includes("https://api.github.com/repos/<owner>/<repo>/branches/<ref>"),
    "the pre-dispatch resolution call must name the branches endpoint literally — a described-but-unwritten URL is one a model composes wrong",
  );
  assert.ok(actions.includes("commit.sha"), "the resolved commit's field path must be named exactly — `sha` alone is a different field on that response");
  assert.ok(
    actions.includes("commit.commit.committer.date"),
    "the tip's DATE is the half that exposed the incident: a week-old tip under a week of local work. Naming the field path is what makes it reportable",
  );
});

test("actions.md: the resolved ref, its SHA and its date are STATED to the human before the POST", async () => {
  const actions = await readReference("actions.md");
  assert.match(actions, /before you POST the dispatch/i);
  // A branch name read at two different times is the same string and a different commit. That is
  // the whole reason the SHA is required rather than nice to have.
  assert.match(actions, /A branch name is not a commit/i);
});

test("actions.md: the resolution step REPORTS and does not gate — refusing is a separate owner decision", async () => {
  const actions = await readReference("actions.md");

  // Turning this into a confirmation prompt would extend the DELETE-only gate the owner named as
  // "the one exception, not a template to extend" (custom-credentials/tool-registrations.ts:122).
  assert.ok(actions.includes("This step reports. It never blocks."), "the report-not-gate property must be stated, not merely implied by the absence of a gate");
  assert.match(actions, /Do not ask for\s+confirmation/i);
});

test("actions.md: an identical head_sha predicts a no-op deploy, and head_sha is read when polling", async () => {
  const actions = await readReference("actions.md");

  assert.ok(actions.includes("workflow_runs[0].head_sha"), "the last run's built commit is the cheap comparison — same list the poll loop already reads");
  assert.match(actions, /byte-identical source to the last one/i);

  // And the poll loop must carry the field forward, or the follow-up report drops back to a branch
  // name and the pre-dispatch fact cannot be confirmed against what actually built.
  assert.ok(
    actions.includes("`head_branch`, `head_sha`"),
    "head_sha must be in the list of fields read off workflow_runs[0] — it is already in that response and costs nothing",
  );
});

test("actions.md: the human's LOCAL working copy is declared invisible, not guessed at", async () => {
  const actions = await readReference("actions.md");
  assert.match(actions, /cannot see their local branch/i);
  assert.match(actions, /do not guess\s+at them, and do not imply you checked/i);
});
