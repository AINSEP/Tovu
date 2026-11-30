import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { randomBytes } from "node:crypto";
import { readPublishedMarker } from "./deployment-publish-witness.js";
import type { FullSiteProofRuntime } from "./full-site-container-proof.js";

type DockerCommand = (required: { args: string[] }) => Promise<string>;
type PageReader = Parameters<typeof readPublishedMarker>[0]["request"];
const SITE_DIR = "/workspace/Tovu/sites/deployment-proof";
const FIXTURE = "/workspace/Tovu/development/e2e/support/full-site-container-fixture.mjs";

/** Shell-free boundary. Docker can include environment/response contents in errors; retain only
 * the operation and bounded exit code, never raw stderr, stdout or command arguments. */
async function dockerCommand({ args }: { args: string[] }, _optional = {}): Promise<string> {
  try {
    const result = await promisify(execFile)("docker", args, { timeout: 120_000, maxBuffer: 1_048_576 });
    return result.stdout.trim();
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    throw new Error(`Container proof Docker ${args[0]} failed (exit ${typeof code === "number" ? code : "unavailable or timed out"}); command details withheld`);
  }
}

const pageReader: PageReader = {
  get: async (url, options) => {
    const response = await fetch(url, { signal: AbortSignal.timeout(options.timeout), redirect: "manual", headers: options.headers });
    return { status: () => response.status, headers: () => Object.fromEntries(response.headers), text: () => response.text() };
  },
};

/** Tovu Docker target instrumentation; no installed provider or owner site is consulted. */
export function createDockerFullSiteRuntime(
  { image, runId, fixturePath }: { image: string; runId: string; fixturePath: string },
  { docker = dockerCommand, request = pageReader, pause = () => new Promise<void>(resolve => setTimeout(resolve, 500)), now = Date.now }: {
    docker?: DockerCommand; request?: PageReader; pause?: () => Promise<void>; now?: () => number;
  } = {},
) {
  validateInputs({ image, runId, fixturePath });
  const prefix = `tovu-proof-${runId}`, label = `tovu-proof=${runId}`;
  const volumes = [`${prefix}-sites`, `${prefix}-stock`];
  const containers = ["seed", "fresh", "repeat", "restart"].map(phase => `${prefix}-${phase}`);
  const resources = { containers, volumes, cleanup: { containers: false, volumes: false } };
  const env = proofEnvironment({});
  const bind = `type=bind,source=${fixturePath},target=${FIXTURE},readonly`;
  let imageId = "", current = "", origin = "", freshMarker = "";
  const runtime: FullSiteProofRuntime = {
    prepare: async args => {
      freshMarker = args.freshMarker;
      imageId = await docker({ args: ["image", "inspect", "--format", "{{.Id}}", image] });
      if (!/^sha256:[a-f0-9]{64}$/.test(imageId)) throw new Error("Docker did not return a pinned image digest");
      for (const volume of volumes) await docker({ args: ["volume", "create", "--label", label, volume] });
      await docker({ args: ["run", "--rm", "--name", containers[0], "--label", label, "--user", "root", "--network", "none",
        "--mount", bind, "--mount", `type=volume,source=${volumes[1]},target=/proof/stock`,
        "--mount", `type=volume,source=${volumes[0]},target=/proof/sites`, imageId, "node", FIXTURE, "seed", freshMarker] });
    },
    start: async ({ phase }) => {
      current = `${prefix}-${phase}`;
      const containerId = await docker({ args: ["run", "--detach", "--init", "--name", current, "--label", label,
        "--publish", "127.0.0.1::3000", "--mount", bind,
        "--mount", `type=volume,source=${volumes[0]},target=/workspace/Tovu/sites`,
        "--mount", `type=volume,source=${volumes[1]},target=/proof/stock,readonly`, ...env, imageId] });
      if (!/^[a-f0-9]{64}$/.test(containerId)) throw new Error("Docker did not return a container ID");
      origin = await loopbackOrigin({ docker, current });
      return { containerId, volume: volumes[0], imageId };
    },
    observe: args => observeContainer({ docker, current, origin, request, freshMarker, ...args }, { pause, now }),
    edit: async ({ marker }) => { await docker({ args: ["exec", current, "node", FIXTURE, "edit", marker] }); },
    removeContainer: async () => {
      await docker({ args: ["stop", "--time", "20", current] });
      await docker({ args: ["rm", current] });
    },
    cleanup: () => cleanupResources({ docker, label, resources }),
  };
  return { runtime, resources };
}

function validateInputs({ image, runId, fixturePath }: { image: string; runId: string; fixturePath: string }, _optional = {}): void {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._/:@-]*$/.test(image)) throw new Error("Expected a local Docker image reference");
  if (!/^[a-z0-9][a-z0-9-]{0,50}$/.test(runId)) throw new Error("Expected a portable container proof run ID");
  if (!fixturePath.startsWith("/") || fixturePath.includes(",")) throw new Error("Expected an absolute fixture path without commas");
}

function proofEnvironment(_required: Record<string, never>, _optional = {}): string[] {
  const env = {
    TOVU_RUNTIME_MODE: "production", TOVU_DISABLE_DEV_TLS: "1", TOVU_ADMIN_ASSISTANT: "off",
    TOVU_ADMIN_USER: "admin", TOVU_ADMIN_PASSWORD: randomBytes(24).toString("hex"), TOVU_SITE_KEY: randomBytes(32).toString("hex"),
    TOVU_DB: "sqlite", TOVU_SITE: "deployment-proof", TOVU_SITE_DIR: SITE_DIR,
    TOVU_CONTENT_DB: `${SITE_DIR}/content.db`, TOVU_CHAT_DB: `${SITE_DIR}/chat.db`,
    TOVU_MEDIA_UPLOADS_DIR: `${SITE_DIR}/uploads`, TOVU_STOCK_CONTENT_SEED_DIR: "/proof/stock", PORT: "3000",
  };
  return Object.entries(env).flatMap(([key, value]) => ["--env", `${key}=${value}`]);
}

async function loopbackOrigin({ docker, current }: { docker: DockerCommand; current: string }, _optional = {}): Promise<string> {
  const port = await docker({ args: ["port", current, "3000/tcp"] });
  if (!/^127\.0\.0\.1:\d+$/.test(port)) throw new Error("Container proof requires one ephemeral loopback HTTP port");
  return `http://${port}`;
}

async function observeContainer(
  { docker, current, origin, request, marker, previousMarker, freshMarker }: {
    docker: DockerCommand; current: string; origin: string; request: PageReader; marker: string; previousMarker?: string; freshMarker: string;
  }, { pause, now }: { pause: () => Promise<void>; now: () => number },
) {
  const deadline = now() + 120_000;
  let page: Awaited<ReturnType<typeof readPublishedMarker>>;
  do {
    page = await readPublishedMarker({ request, url: `${origin}/`, marker, previousMarker });
    if (page.ready) break;
    await pause();
  } while (now() < deadline);
  if (!page.ready) return { page, databaseOk: false, seedUploadOk: false, addedUploadOk: false };
  try {
    const text = await docker({ args: ["exec", current, "node", FIXTURE, "observe", marker, freshMarker] });
    const verdicts = JSON.parse(text) as Record<string, unknown>;
    // Whitelist fields rather than attaching arbitrary process output to the evidence file.
    return { page, databaseOk: verdicts.databaseOk === true, seedUploadOk: verdicts.seedUploadOk === true, addedUploadOk: verdicts.addedUploadOk === true };
  } catch {
    return { page, databaseOk: false, seedUploadOk: false, addedUploadOk: false, dataReadFailed: true };
  }
}

async function cleanupResources({ docker, label, resources }: {
  docker: DockerCommand; label: string;
  resources: { containers: string[]; volumes: string[]; cleanup: { containers: boolean; volumes: boolean } };
}, _optional = {}): Promise<void> {
  const failures: string[] = [];
  for (const kind of ["containers", "volumes"] as const) {
    try {
      const listArgs = kind === "containers" ? ["container", "ls", "--all"] : ["volume", "ls"];
      const names = await docker({ args: [...listArgs, "--filter", `label=${label}`, "--format", kind === "containers" ? "{{.Names}}" : "{{.Name}}"] });
      const present = new Set(names.split("\n"));
      for (const name of resources[kind].filter(name => present.has(name))) {
        try { await docker({ args: kind === "containers" ? ["rm", "--force", name] : ["volume", "rm", name] }); }
        catch { failures.push(kind); }
      }
      resources.cleanup[kind] = !failures.includes(kind);
    } catch { failures.push(kind); }
  }
  if (failures.length) throw new Error(`Container proof cleanup failed for owned ${[...new Set(failures)].join(" and ")}; inspect the resource names in result.json`);
}
