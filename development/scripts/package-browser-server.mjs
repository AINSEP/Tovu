import { execFileSync } from "node:child_process";
import { createWriteStream } from "node:fs";
import { link, lstat, mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { ZipFile } from "yazl";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const payloadRoot = path.join(repoRoot, "apps/desktop/staging/browser-server-payload");
const launchers = path.join(repoRoot, "development/browser-server");

async function addTree({ archive, source, entry }) {
  const stats = await lstat(source);
  // Only stage regular files and directories, so no archive entry depends on a checkout symlink.
  if (stats.isFile()) {
    archive.addFile(source, entry, { mode: stats.mode });
    return;
  }
  // Refuse special files before opening their streams.
  if (!stats.isDirectory()) throw new Error(`Unsupported archive input: ${entry}`);
  archive.addEmptyDirectory(entry);
  const names = await readdir(source);
  for (const name of names.sort()) {
    await addTree({ archive, source: path.join(source, name), entry: `${entry}/${name}` });
  }
}

function checkRuntime({ executable }) {
  const identityScript = "[process.platform, process.arch, process.versions.node].join(' ')";
  const incoming = execFileSync(executable, ["-p", identityScript], { encoding: "utf8", timeout: 5000 }).trim();
  const expected = [process.platform, process.arch, process.versions.node].join(" ");
  // Native dependencies were installed for the build host and its Node ABI.
  if (incoming !== expected) throw new Error(`Expected a Node runtime matching the packaging host (${expected}). Found ${incoming}.`);
}

async function populateArchive({ archive, runtimeRoot, payload }) {
  const binary = process.platform === "win32" ? "node.exe" : "bin/node";
  const executable = path.join(runtimeRoot, binary);
  checkRuntime({ executable });
  archive.addFile(executable, `runtime/${binary}`, { mode: 0o100755 });
  archive.addFile(path.join(runtimeRoot, "LICENSE"), "runtime/LICENSE");

  for (const entry of ["package.json", "dist", "apps", "node_modules"]) {
    await addTree({ archive, source: path.join(payload, entry), entry });
  }
  for (const name of ["start.sh", "Start.command", "Start.cmd"]) {
    await addTree({ archive, source: path.join(launchers, name), entry: name });
  }
  for (const name of ["start.mjs", "load-repo-root-env.mjs"]) {
    const entry = `development/scripts/${name}`;
    await addTree({ archive, source: path.join(repoRoot, entry), entry });
  }
}

/** Package only the checked server closure and the native Node executable and license. */
export async function packageBrowserServer({ runtimeRoot, outputDir }, { payload = payloadRoot } = {}) {
  const output = path.join(outputDir, `browser-server-${process.platform}-${process.arch}.zip`);
  await mkdir(outputDir, { recursive: true });
  const staging = await mkdtemp(path.join(outputDir, ".browser-server-"));
  const temporaryZip = path.join(staging, "bundle.zip");
  const archive = new ZipFile();
  // The ZIP writer also reports file-read errors on its own emitter.
  archive.on("error", (error) => archive.outputStream.destroy(error));
  const writing = pipeline(archive.outputStream, createWriteStream(temporaryZip));
  // Observe failures from the stream while input enumeration is still in flight.
  void writing.catch(() => {});
  try {
    await populateArchive({ archive, runtimeRoot, payload });
    archive.end();
    await writing;
    // Expose only a completed ZIP and refuse to replace an existing asset.
    await link(temporaryZip, output);
    return output;
  } finally {
    archive.outputStream.destroy();
    await writing.catch(() => {});
    await rm(staging, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [runtimeRoot, outputDir] = process.argv.slice(2);
  // A runtime and output must be deliberately selected for each target.
  if (!runtimeRoot || !outputDir) throw new Error("Usage: package-browser-server.mjs <node-distribution> <output-directory>");
  console.log(await packageBrowserServer({ runtimeRoot, outputDir }));
}
