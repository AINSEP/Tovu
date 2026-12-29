/**
 * A package.json `exports` map, read the way Node reads it. Most entries in a package can be `*`
 * patterns, so a reader that only walks the literal keys misses most of the public surface.
 */

/** Conditions can nest (`{ import: { types, default } }`): the first string, preferring import. */
function pickTarget(entry) {
  if (typeof entry === "string") return entry;
  if (!entry || typeof entry !== "object") return null;
  return pickTarget(entry.import ?? entry.default ?? entry.node ?? entry.types ?? Object.values(entry)[0]);
}

/** A string or a bare conditions object is shorthand for the root entry. */
function subpathMap(exports) {
  if (!exports) return {};
  const keyed = typeof exports === "object" && Object.keys(exports).some((key) => key.startsWith("."));
  return keyed ? exports : { ".": exports };
}

/** The text a pattern's `*` stands for, or null when the pattern does not match. */
function patternMatch(pattern, value) {
  const [prefix, suffix] = pattern.split("*");
  if (value.length < prefix.length + suffix.length + 1) return null;
  if (!value.startsWith(prefix) || !value.endsWith(suffix)) return null;
  return value.slice(prefix.length, value.length - suffix.length);
}

const specificity = (key) => key.indexOf("*") * 10_000 + key.length;

/**
 * The file a subpath (".", "./name") points at, or null when the package does not export it.
 * The most specific key wins, and a `null` entry hides what a wider pattern would expose.
 */
export function resolveExportTarget({ exports, subpath }, _optional = {}) {
  const map = subpathMap(exports);
  if (Object.hasOwn(map, subpath) && !subpath.includes("*")) return pickTarget(map[subpath]);
  const patterns = Object.keys(map).filter((key) => key.includes("*")).sort((a, b) => specificity(b) - specificity(a));
  for (const key of patterns) {
    const match = patternMatch(key, subpath);
    if (match !== null) return pickTarget(map[key])?.replaceAll("*", match) ?? null;
  }
  return null;
}

/** Where the build writes a source file, as an exports target names it. */
const builtPath = (file) => file.replace(/^\.\/src\//, "./dist/").replace(/\.([mc]?)[jt]sx?$/, ".$1js");

/** Subpaths one pattern key could expose, judged from the files that would be built. */
function patternCandidates(key, target, files) {
  if (!target?.includes("*")) return [];
  return files.flatMap((file) => {
    const match = patternMatch(target, builtPath(file));
    return match === null ? [] : [{ subpath: key.replace("*", match), built: builtPath(file) }];
  });
}

/**
 * Every exported subpath: the literal keys, plus each pattern expanded against `files`
 * (package-relative source paths such as "./src/a/b.ts").
 */
export function listExportSubpaths({ exports, files }, _optional = {}) {
  const map = subpathMap(exports);
  const found = new Set();
  for (const [key, entry] of Object.entries(map)) {
    if (!key.includes("*")) {
      if (pickTarget(entry)) found.add(key);
      continue;
    }
    for (const { subpath, built } of patternCandidates(key, pickTarget(entry), files)) {
      // A more specific key may hide or redirect what this pattern matched.
      if (resolveExportTarget({ exports, subpath }) === built) found.add(subpath);
    }
  }
  return [...found];
}
