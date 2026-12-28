/**
 * Core of the why-comment gate. Owner rule: refactors MOVE "why" comments with the code, never
 * delete them. A comment block deleted in a commit range is a violation unless its normalized
 * text survives somewhere: in the lines the range added, or in the current text of any tracked
 * file of this repo or the configured sibling repos. Every collaborator (git, file reads) is
 * injected so the unit tests need no real repository.
 */
import { classifyBlock, extractComments, normalizeText } from '@jini-ai/devops/host-checks';

const SOURCE_FILE = /\.(ts|tsx|mjs|js)$/;
const PREFIX_KEY = 12;
const SHINGLE_WORDS = 3;
// A comment edited in place keeps most of its words; one that lost a sentence does not.
const EDIT_CONTAINMENT = 0.75;

function startFile(files) {
  const file = { oldPath: undefined, ranges: [], added: [], inHunk: false };
  files.push(file);
  return file;
}

function readHunk(file, line) {
  const m = /^@@ -(\d+)(?:,(\d+))? \+/.exec(line);
  file.inHunk = true;
  if (m) file.ranges.push([Number(m[1]), Number(m[1]) + Number(m[2] ?? 1) - 1]);
}

/**
 * Parses `git diff -U0 --no-renames` into the old-file line ranges each hunk removed or rewrote
 * and the text each file gained. Headers only count before a file's first hunk, so an added line
 * that happens to start with `++ ` is content, not a header.
 * @returns {{files: {oldPath: string, ranges: number[][]}[], addedTexts: string[]}}
 */
export function parseDiff(diffText) {
  const parsed = [];
  let file;
  for (const line of diffText.split('\n')) {
    if (line.startsWith('diff --git ')) file = startFile(parsed);
    else if (file) applyDiffLine(file, line);
  }
  return {
    files: parsed.filter(f => f.oldPath && SOURCE_FILE.test(f.oldPath)).map(({ oldPath, ranges }) => ({ oldPath, ranges })),
    addedTexts: parsed.map(f => f.added.join('\n')).filter(Boolean),
  };
}

function applyDiffLine(file, line) {
  if (line.startsWith('@@')) readHunk(file, line);
  else if (!file.inHunk && line.startsWith('--- ')) file.oldPath = line === '--- /dev/null' ? undefined : line.slice(6);
  else if (file.inHunk && line.startsWith('+')) file.added.push(line.slice(1));
}

function touched(block, ranges) {
  return ranges.some(([from, to]) => block.endLine >= from && block.startLine <= to);
}

/** Candidate deleted blocks of one old file: blocks overlapping a removed or rewritten line. */
export function deletedBlocks({ oldPath, oldSource, ranges }) {
  const out = [];
  for (const block of extractComments(oldSource)) {
    if (!touched(block, ranges)) continue;
    const identity = classifyBlock(block.text);
    if (!identity.skip) out.push({ file: oldPath, startLine: block.startLine, endLine: block.endLine, ...identity });
  }
  return out;
}

/** Index of what still exists: every current comment block (exact) plus per-text prefix buckets (fragment). */
export function buildCorpus(texts) {
  const blocks = new Set();
  const flat = [];
  for (const { path, text } of texts) {
    if (SOURCE_FILE.test(path)) {
      for (const block of extractComments(text)) {
        const identity = classifyBlock(block.text);
        if (!identity.skip) blocks.add(identity.normalized);
      }
    }
    flat.push(normalizeText(text));
  }
  return { blocks, flat };
}

function prefixIndex(pending) {
  const index = new Map();
  for (const text of pending) {
    const key = text.slice(0, PREFIX_KEY);
    if (!index.has(key)) index.set(key, []);
    index.get(key).push(text);
  }
  return index;
}

function survivorsIn(haystack, index, survivors) {
  for (let pos = 0; pos <= haystack.length - PREFIX_KEY; pos += 1) {
    if (pos > 0 && haystack[pos - 1] !== ' ') continue;
    const candidates = index.get(haystack.slice(pos, pos + PREFIX_KEY));
    for (const text of candidates ?? []) if (haystack.startsWith(text, pos)) survivors.add(text);
  }
}

/** One pass over the corpus: returns the set of pending texts that occur as a substring somewhere. */
export function findSurvivors(pending, flat) {
  const survivors = new Set();
  const index = prefixIndex(pending);
  for (const haystack of flat) survivorsIn(haystack, index, survivors);
  return survivors;
}

function shingles(normalized) {
  const words = normalized.split(' ').filter(token => /[a-z0-9]/.test(token));
  const out = [];
  for (let i = 0; i + SHINGLE_WORDS <= words.length; i += 1) out.push(words.slice(i, i + SHINGLE_WORDS).join(' '));
  return out;
}

/** Fraction of the block's 3-word runs that a pool still contains: an edit keeps most, a deletion keeps none. */
export function containment(normalized, pool) {
  const runs = shingles(normalized);
  if (runs.length === 0) return 0;
  return runs.filter(run => pool.has(run)).length / runs.length;
}

function shinglePool(texts) {
  return new Set(texts.flatMap(text => shingles(normalizeText(text))));
}

/**
 * @param {{oldPath: string, oldSource: string, ranges: number[][]}[]} files
 * @param {string[]} addedTexts  text of lines the range added
 * @param {{path: string, text: string, own?: boolean}[]} currentTexts  current text of every file in all configured repos;
 *   `own` marks this repo's files, whose same-path text also decides whether a comment was edited in place
 */
export function findLostBlocks({ files, addedTexts, currentTexts }) {
  const candidates = files.flatMap(f => deletedBlocks(f));
  const corpus = buildCorpus([...currentTexts, ...addedTexts.map((text, i) => ({ path: `added-${i}`, text }))]);
  const unmatched = candidates.filter(c => !corpus.blocks.has(c.normalized));
  const survivors = findSurvivors(new Set(unmatched.map(c => c.normalized)), corpus.flat);
  const edited = editedInPlace({ addedTexts, currentTexts });
  return unmatched.filter(c => !survivors.has(c.normalized) && !edited(c));
}

/** Predicate: did the block's wording mostly survive in the range's added text or in its own file's current text? */
function editedInPlace({ addedTexts, currentTexts }) {
  const added = shinglePool(addedTexts);
  const own = new Map(currentTexts.filter(entry => entry.own).map(entry => [entry.path, entry.text]));
  const ownPools = new Map();
  const ownPool = file => {
    if (!ownPools.has(file)) ownPools.set(file, shinglePool([own.get(file)]));
    return ownPools.get(file);
  };
  return c => containment(c.normalized, added) >= EDIT_CONTAINMENT
    || (own.has(c.file) && containment(c.normalized, ownPool(c.file)) >= EDIT_CONTAINMENT);
}

/** Allow-list: `{ version: 1, allow: [{ id, reason }] }`. A missing reason is an error, never a silent pass. */
export function parseDebt(jsonText) {
  const parsed = JSON.parse(jsonText);
  if (!parsed || !Array.isArray(parsed.allow)) throw new Error('why-comments debt file needs an "allow" array');
  for (const entry of parsed.allow) {
    if (!entry || typeof entry.id !== 'string' || typeof entry.reason !== 'string' || entry.reason.trim() === '') {
      throw new Error(`why-comments debt entry ${JSON.stringify(entry)} needs an "id" and a non-empty "reason"`);
    }
  }
  return new Map(parsed.allow.map(entry => [entry.id, entry.reason]));
}
