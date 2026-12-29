import { Command } from "commander";
import { TOVU_SITE_PLUGIN_MANIFEST_READ } from "#src/contracts/core/site-plugin-vocabulary";
import { runPluginIntegrityCommand } from "@jini-ai/plugins/host/node";

import { deployConfigTargetOptionHelp, runDeployConfigCommand } from "./commands/deploy-config.js";
import { OWNER_STORE_ACTIONS, runOwnerStoreCommand } from "./commands/owner-store.js";
import { registerStorageCommands as registerStorageGroup } from "./commands/storage-program.js";
import { runIntrospectCommand } from "./commands/introspect.js";
import { introspectProgram } from "@jini-ai/cli/introspection";

const JSON_SUMMARY_DESCRIPTION = "print the full machine-readable result instead of a human-readable summary";
function registerSiteCommands(program: Command): void {
  program.command("reset-owner").description("recover the stored site owner using hidden password input or TOVU_ADMIN_RESET_PASSWORD; never accepts a password argument")
    .argument("<dir>", "site directory with an already-migrated identity database")
    .action(async (dir: string) => {
      const { runResetOwnerCommand } = await import("./commands/reset-owner.js");
      await runResetOwnerCommand({ dir });
    });
  program.command("site").description("manage local site folders")
    .command("rename").description("rename a stopped site's folder in the sites home; preserve its display name")
    .argument("<old-name>", "current folder name")
    .argument("<new-name>", "new folder name")
    .action(async (oldName: string, newName: string) => {
      const { runSiteRenameCommand } = await import("./commands/site-rename.js");
      await runSiteRenameCommand({ oldName, newName });
    });
  program.command("import").description("install a Tovu share into a NEW site via a running admin server; reads {authorization,url|uploadId,displayName?,requestId?} JSON from stdin; owner password setup stays private in the browser")
    .requiredOption("--server <origin>", "running admin server origin")
    .requiredOption("--workspace <id>", "workspace authorizing local site creation")
    .action(async (options: { server: string; workspace: string }) => {
      const { runImportSiteCommand } = await import("./commands/import-site.js");
      console.log(JSON.stringify(await runImportSiteCommand({ server: options.server, workspaceId: options.workspace })));
    });
  program.command("import-local").description("make a NEW site from a .tovu.zip or share link with no running server; reads one {file|url} JSON line from stdin and stops if stdin then closes; prints {dir,name,siteId,warnings}")
    .action(async () => {
      // Loaded here, as `sites move-home` does: the importer's wiring is not worth paying for on every command.
      const { runImportLocalCommand } = await import("./commands/import-local.js");
      await runImportLocalCommand();
    });

  program.command("sites").description("manage shared local sites")
    .command("move-home").argument("<dir>", "stopped site inside the former default sites/ folder")
    .option("--projects-path <file>", "also update this desktop profile's catalog")
    .action(async (dir: string, options: { projectsPath?: string }) => {
      const { moveLegacySite } = await import("../platform/site-dir/moves.js");
      const { createSitesWorkspace } = await import("../platform/site-dir/index.js");
      const workspace = createSitesWorkspace({});
      const to = await moveLegacySite({ dir }, { workspace,
        projectsPaths: [...workspace.projectsPaths, ...(options.projectsPath ? [options.projectsPath] : [])],
      });
      console.log(JSON.stringify({ to }));
    });
}

function registerPluginCommands(program: Command): void {

  const pluginProgram = program.command("plugin").description("install and inspect local site plugins");
  pluginProgram.command("install").argument("<dir>", "plugin package folder")
    .option("--site <dir>", "site directory (default: TOVU_SITE_DIR / active site)")
    .option("--replace", "replace the same version, only while disabled everywhere")
    .option("--yes", "acknowledge the full-machine-access consent warning")
    .action(async (dir: string, options: { site?: string; replace?: boolean; yes?: boolean }) => {
      const { runPluginInstallCommand } = await import("./commands/plugin/install.js");
      await runPluginInstallCommand({ dir, ...options });
    });
  pluginProgram.command("integrity").argument("<dir>", "plugin package folder")
    .option("--write", "write the complete integrity map to jini.plugin.json")
    .action(async (dir: string, options: { write?: boolean }) => { await runPluginIntegrityCommand({ dir, ...options }, TOVU_SITE_PLUGIN_MANIFEST_READ); });
}

/** Print the public catalogs from their owners without opening a site or reading grants. */
function registerCatalogCommands({ program }: { program: Command }, _optional = {}): void {
  program.command("hooks").description("inspect plugin hook points")
    .command("list").description("list hook names, owners and signatures as JSON")
    .action(async () => {
      const { HOOK_POINTS } = await import("@tovu/sdk");
      console.log(JSON.stringify(HOOK_POINTS));
    });
  program.command("permissions").description("inspect available permission definitions")
    .command("list").description("list registered permission IDs, owners and descriptions as JSON")
    .action(async () => {
      const { createAppPermissionGrants } = await import("#src/server/runtime/composition/app-permission-grants");
      const { listPermissions } = await import("@jini-ai/user-management");
      createAppPermissionGrants({});
      console.log(JSON.stringify(listPermissions({}).sort((left, right) => left.id.localeCompare(right.id))));
    });
}

function registerInitCommand(program: Command): void {

  program
    .command("init")
    .description("instantiate the starter template into a new install dir")
    .argument("<dir>", "target install directory")
    .option("--name <name>", "site display name (defaults to the directory's basename)")
    .option("--with-sample-content", "include the starter demo posts and pages (for demos and test fixtures)")
    .option("--admin-password <password>", "new site's admin password (default: tovu-dev; ignores TOVU_ADMIN_PASSWORD)")
    .option("--create-input-stdin", "read {adminPassword, agentPluginTokens?} JSON privately from stdin")
    .option("--storage <kind>", "where the site keeps its data: sqlite (default), pglite, or postgres")
    .option("--storage-env <name>", "postgres: read the connection string from this environment variable (default: asked for once and sealed in the site folder)")
    .option("--agent-plugin-tokens-stdin", "read {\"<pluginId>\": \"<access token>\"} JSON from stdin; each token is checked, then connects that plugin when the site first starts")
    .action(async (dir: string, options: { name?: string; withSampleContent?: boolean; adminPassword?: string; createInputStdin?: boolean; storage?: string; storageEnv?: string; agentPluginTokensStdin?: boolean }) => {
      // Initialization opens the starter and storage stack only when creating a site.
      const { runInitCommand } = await import("./commands/init.js");
      await runInitCommand({
        dir,
        name: options.name,
        withSampleContent: options.withSampleContent === true,
        adminPassword: options.adminPassword,
        createInputStdin: options.createInputStdin === true,
        storage: options.storage,
        storageEnv: options.storageEnv,
        agentPluginTokensStdin: options.agentPluginTokensStdin === true,
      });
    });
}

function registerStorageCommands(program: Command): void {

  program
    .command("agent-plugins")
    .description("Agent Plugin commands")
    .command("token-sign-in")
    .description("list the bundled Agent Plugins a new site can connect with a pasted access token")
    .option("--json", "print JSON (the only format)")
    .action(async () => {
      const { runTokenSignInPluginsCommand } = await import("./commands/agent-plugin-tokens.js");
      await runTokenSignInPluginsCommand({});
    });

  // Compaction was never bound; the storage group exposes only its shipped operations.
  registerStorageGroup({ program, stdout: process.stdout, env: process.env, setExitCode: code => { process.exitCode = code; } }, {});

  // Registered next to `init` deliberately: the two are the only ways a directory becomes servable,
  // and they are exact complements — `init` creates a site in an EMPTY folder, `adopt` takes an
  // EXISTING one that predates the marker convention. Keeping them adjacent in `--help` is what
  // makes the second discoverable to an operator who only knows the first.
  program
    .command("adopt")
    .description("give an existing site directory the marker files 'serve' requires — derived from its own database, which is never modified")
    .argument("<dir>", "existing site directory to adopt")
    .option("--name <name>", "site display name (defaults to the directory's basename)")
    .option("--dry-run", "print exactly what would be written, and write nothing")
    .action(async (dir: string, options: { name?: string; dryRun?: boolean }) => {
      const { runAdoptCommand } = await import("./commands/adopt.js");
      await runAdoptCommand({ dir, name: options.name, dryRun: options.dryRun === true });
    });
}

function registerServeExportCommands(program: Command): void {

  program
    .command("failure-record")
    .description("look up a local error reference and print its masked summary as JSON")
    .argument("<dir>", "site data directory or desktop application profile directory")
    .argument("<error-id>", "error reference shown by Tovu")
    .action(async (dir: string, errorId: string) => {
      // Load the diagnostics reader only for an explicit lookup.
      const { readLocalFailureRecord } = await import("./commands/failure-record.js");
      console.log(JSON.stringify(await readLocalFailureRecord({ dir, errorId })));
    });

  program
    .command("serve")
    .description(
      "validate, migrate, and boot an install dir — serves site + admin; listens on 127.0.0.1 unless TOVU_HOST is set (e.g. TOVU_HOST=0.0.0.0 for a server or container)"
    )
    .argument("<dir>", "install directory to serve")
    .option("--port <port>", "port to listen on (default: config.json.port, then PORT env, then 3000)")
    .option("--host <ip>", "IP address to listen on (default: TOVU_HOST env, then 127.0.0.1 — this computer only; use 0.0.0.0 for a server or container)")
    .option("--workspace <id>", "workspace id to serve (default: the oldest workspace, if the install has more than one)")
    // Opt-in and off by default, so an operator running `tovu serve` by hand never sees a secret in
    // their terminal. See `boot-session-token.ts` for what the token is and what it cannot do.
    .option("--emit-boot-token", "print a single-use loopback token on stdout that a launching process can exchange once for an admin session")
    .action(async (dir: string, options: { port?: string; host?: string; workspace?: string; emitBootToken?: boolean }) => {
      // The server graph is only needed when starting a site, after parsing the command.
      const { runServeCommand } = await import("./commands/serve.js");
      await runServeCommand({ dir, port: options.port, host: options.host, workspaceId: options.workspace, emitBootToken: options.emitBootToken === true }, {
        // If the event loop drains during rollback, the CLI still exits with failure.
        markStartupFailed: () => { process.exitCode = 1; },
      });
    });

  program
    .command("export")
    .description("render the install dir's public site to a folder of static files (no admin, no browser)")
    .argument("<dir>", "install directory to export")
    .option("--out <dir>", "output directory (default: $TOVU_EXPORT_DIR, then <cwd>/infra/export)")
    .option("--workspace <id>", "workspace id to export (default: the oldest workspace, if the install has more than one)")
    .option("--clean", "remove the output directory's existing contents first, if any")
    .option("--base-path <path>", 'rewrite root-relative links/assets for a subpath deploy (e.g. "/my-repo" for a host that serves a project site under a subpath) — omit for an apex-domain deploy')
    .option("--public-url <https-url>", "public HTTPS destination for absolute sitemap, feed and canonical URLs (omit when unknown)")
    .action(async (dir: string, options: { out?: string; workspace?: string; clean?: boolean; basePath?: string; publicUrl?: string }) => {
      // Export loads the rendering stack. Leave it unloaded for site startup and help.
      const { runExportCommand } = await import("./commands/export.js");
      await runExportCommand({ dir, out: options.out, workspaceId: options.workspace, clean: options.clean, basePath: options.basePath, publicUrl: options.publicUrl });
    });
}

function registerThemeValidationCommands(themeProgram: Command): void {
  themeProgram
    .command("validate")
    .description("validate a theme package directory against the theme.json schema, package shape, and markup rules")
    .argument("<dir>", "theme package directory to validate")
    .option("--profile <profile>", "validation strictness: author (default), publish, or install", "author")
    .option("--json", JSON_SUMMARY_DESCRIPTION)
    .action(async (dir: string, options: { profile?: string; json?: boolean }) => {
      const { runThemeValidateCommand } = await import("./commands/theme/validate.js");
      await runThemeValidateCommand({ dir, profile: options.profile, json: options.json });
    });
  themeProgram
    .command("migrate")
    .description("migrate a v1 theme package directory to schema v2 in place (idempotent; keeps a v1 backup alongside on success)")
    .argument("<dir>", "theme package directory to migrate")
    .option("--dry-run", "stage the v2 output and verify it, but never touch the real theme directory")
    .option("--json", JSON_SUMMARY_DESCRIPTION)
    .action(async (dir: string, options: { dryRun?: boolean; json?: boolean }) => {
      const { runThemeMigrateCommand } = await import("./commands/theme/migrate.js");
      await runThemeMigrateCommand({ dir, dryRun: options.dryRun, json: options.json });
    });
}

function registerThemeBuildCommands(themeProgram: Command): void {
  themeProgram
    .command("generate-index")
    .description("(re)generate a static-tier theme's portability-backup root index.html — real nav/footer partials spliced in, dynamic menu/post/content markers placeholdered")
    .argument("<dir>", "theme package directory to generate into")
    .option("--json", JSON_SUMMARY_DESCRIPTION)
    .action(async (dir: string, options: { json?: boolean }) => {
      const { runThemeGenerateIndexCommand } = await import("./commands/theme/generate-index.js");
      await runThemeGenerateIndexCommand({ dir, json: options.json });
    });
  themeProgram
    .command("sync-originals")
    .description(
      "(re)generate every shipped theme's '__original-themes__' entry from its live folder, filtered the same way the Explore file list is (no generated preview output) — removes the need to hand-maintain the 'reset to original' catalog"
    )
    .argument("<themesRoot>", "themes root directory (e.g. content/themes) — NOT a single theme's own folder")
    .option("--json", JSON_SUMMARY_DESCRIPTION)
    .action(async (themesRoot: string, options: { json?: boolean }) => {
      const { runThemeSyncOriginalsCommand } = await import("./commands/theme/sync-originals.js");
      await runThemeSyncOriginalsCommand({ themesRoot, json: options.json });
    });
  themeProgram
    .command("normalize-build")
    .description("normalize a code-tier framework's raw build output (e.g. `ng build`) in place into Tovu's static-asset-contract shape, ready for artifactHashes + publish")
    .argument("<dir>", "the build's flat output directory (e.g. Angular's dist/<project>/browser/) — mutated in place")
    .option("--primary-stylesheet <file>", "the build's global CSS entry point's output filename (e.g. \"styles.css\"), matching angular.json's styles entry point")
    .option("--pages <files>", "comma-separated top-level HTML page files to rewrite", "index.html")
    .option("--json", JSON_SUMMARY_DESCRIPTION)
    .action(async (dir: string, options: { primaryStylesheet?: string; pages?: string; json?: boolean }) => {
      const { runThemeNormalizeBuildCommand } = await import("./commands/theme/normalize-build.js");
      await runThemeNormalizeBuildCommand({ dir, primaryStylesheet: options.primaryStylesheet, pages: options.pages, json: options.json });
    });
}

function registerDeployCommands(program: Command): void {

  // Namespaced command group (mirrors `theme`'s own group above) — `deploy config` today, with room
  // for sibling `deploy` subcommands later without a flat-command rename.
  const deployProgram = program.command("deploy").description("deployment config generation commands");
  deployProgram
    .command("config")
    .description(
      "generate one platform's deploy config file from Tovu's single deployment descriptor (Dockerfile/package.json as source of truth) — prints to stdout, or writes to --out"
    )
    .option("--target <target>", deployConfigTargetOptionHelp())
    .option("--region <region>", "platform region (required — no default region is assumed)")
    .option("--site <name>", "which local site's id to stamp as TOVU_SITE_ID (default: the site this process serves)")
    .option("--out <file>", "write the generated config to this file instead of stdout")
    .action(async (options: { target?: string; region?: string; site?: string; out?: string }) => {
      await runDeployConfigCommand({ target: options.target, region: options.region, site: options.site, out: options.out });
    });
}


/**
 * @file SPEC-003 — the single `commander` `Command` program: the one source of truth for the
 * `tovu` CLI's subcommands and options (ADR-PIPE-003 v1.1.0 Enforcement — no command may
 * hand-roll its own argv tokenization alongside this).
 *
 * Purpose:
 * Declares `init`/`serve` and their positional/option shape. Commander itself performs argv
 * tokenization and basic coercion (e.g. required-argument enforcement); all VALUE-level
 * validation (empty `--name`, out-of-range `--port`) is `site-dir`'s / the command modules' job,
 * not commander's, so validation error text and classes stay stable regardless of the parsing
 * library underneath.
 *
 * `configureOutput({ writeErr: () => {} })` suppresses commander's OWN default error/usage
 * writes to stderr — `cli/main.ts` is the sole writer of the `tovu: <CODE>: <message>` stderr
 * contract (errors.spec.md §1: "exactly one machine-parseable stderr line"); commander's help
 * output (`--help`, `helpInformation()`) still goes through `writeOut` (stdout), unaffected.
 *
 * Architectural role:
 * `cli` layer. Never imports Drizzle types directly (dependency-cruiser rule
 * `cli-no-direct-drizzle-imports`).
 */
export function createProgram(): Command {
  const program = new Command("tovu");
  program.description("Tovu — the website product you own. Manage local site install directories.");
  program.exitOverride();
  program.configureOutput({ writeErr: () => {} });
  registerOwnerStoreCommands({ program });
  registerSiteCommands(program);
  registerPluginCommands(program);
  registerCatalogCommands({ program });
  registerInitCommand(program);
  registerStorageCommands(program);
  registerServeExportCommands(program);

  // Namespaced command group (2026-08-18, Milestone 2 of the theme v2 build) — a sibling `theme
  // migrate`/`theme package` are expected from later milestones, hence a real subcommand group
  // rather than a flat `theme-validate` command. `theme` itself has no `.action()`: invoked alone it
  // prints commander's own default usage for a group with subcommands, which is the right behavior
  // for a namespace that is not itself invocable.
  const themeProgram = program.command("theme").description("theme package authoring/validation commands");
  registerThemeValidationCommands(themeProgram);
  registerThemeBuildCommands(themeProgram);
  registerDeployCommands(program);

  program
    .command("introspect")
    .description("output a machine-readable JSON description of this CLI's own commands and options (for programmatic/agent callers, e.g. Tovu-Runner)")
    .option("--format <format>", 'output format: "commander" (raw command/option shape) or "mcp" (MCP tool definitions)', "commander")
    .action(async (options: { format?: string }) => {
      await runIntrospectCommand({ manifest: introspectProgram({ program, excludedCommands: ["introspect", "help"] }), format: options.format });
    });

  return program;
}

/** The private desktop protocol has no inline secret flags; Commander owns argv parsing. */
function registerOwnerStoreCommands({ program }: { program: Command }, _options = {}): void {
  const ownerStore = program.command("owner-store").description("manage desktop shared keys; private JSON request on stdin");
  for (const action of OWNER_STORE_ACTIONS) {
    const command = ownerStore.command(action)
      .description(`${action} shared keys; reads {userDataDir, ...request} JSON on stdin`)
      .option("--json", "print one JSON reply (the only format)");
    command.action(async () => {
      await runOwnerStoreCommand({ action });
    });
  }
}
