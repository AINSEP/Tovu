# Duplicate and dead-code index

## Headline numbers

- **7,535 verified clone lines in 496 pairs**, including **251 lines in 24 cross-repo pairs**. These counts use inclusive line ranges and one side per pair.
- Before range verification, jscpd reported 616 candidates and 8,549 duplicated lines (378 cross-repo) using `end - start` for each pair. Both measures can count overlapping ranges more than once.
- **660 renamed-copy function groups** and **4,531 same-name groups** across 77,208 functions and methods.
- **380 duplicate exported type groups** and **1,156 same-name groups** across 15,827 exported interfaces and type aliases.

| Repository | Unused files | Unused exports | Unused exported types | Unused dependencies | Unused devDependencies |
| --- | ---: | ---: | ---: | ---: | ---: |
| Jini | 53 | 265 | 498 | 9 | 71 |
| Tovu | 93 | 636 | 893 | 121 | 16 |

Jini export and type findings reflect the Tovu import cross-check.

## Revisions and scope

| Repository | Main commit | Eligible files | Functions | Exported types |
| --- | --- | ---: | ---: | ---: |
| Jini | `5ba32bed7c39f302bd3174c8e55983b79738c92f` | 7,006 | 57,956 | 13,948 |
| Tovu | `0658e341baba54128af561546561d4e66f7b4d1e` | 2,253 | 19,252 | 1,879 |

The clone and TypeScript passes used the same inventory of tracked `.ts`, `.tsx`, `.js` and `.mjs` sources under `packages/*/src` in both repositories and `apps/*/src` in Tovu. Scope uses the literal one-directory glob. It excludes test files and directories, fixture files and directories, generated files, `dist`, `node_modules`, `packages/commerce`, migration snapshots, and declarations.

jscpd analyzed 9,037 files. It reported no statistics for 222 inventory files below its six-line source minimum. The TypeScript pass included those files.

Knip used each repository’s checked-in configuration and workspace scope. The Tovu import cross-check read tracked scripts and code throughout Tovu, including tests and re-exports. It used package entry points and the TypeScript checker to trace imports to Jini declarations. Open-ended namespace access was conservatively treated as usage of the entry point’s exports. Unresolved symbols fell back to same-package name matching. Computed import specifiers are outside the cross-check.

## Files

- `clones.json` contains the original jscpd statistics, verified pair locations sorted by inclusive line count, and omitted candidates with their original locations. Source fragments are omitted. Range verification used jscpd’s tokenizer to compare consecutive tokens from the reported start positions and enforce the thresholds. The source statistics also include embedded formats tokenized by jscpd.
- `clones.md` lists package totals and matching ranges.
- `functions.tsv` lists body-bearing implementations, including methods, accessors, constructors, assigned arrows, and anonymous callbacks. Export flags mark direct exports, local export aliases, and methods of exported owners. The compiler supplies unannotated signature types where it can infer them. Long labels, signatures, and first comment lines are shortened. LOC spans the declaration from the first token through the last.
- `fn-dupes.md` groups SHA-256 body hashes with at least two members of at least five LOC. Hashing removes trivia and replaces identifiers and string and number literals with placeholders. The same-name section counts named declarations across distinct files.
- `types.tsv` lists exported interfaces and aliases. SHA-256 shape hashes sort declared member signatures, include generic parameters and heritage, and normalize pure object intersections and branch order. Member counts use explicit member declarations; type references and union branches do not contribute members. These hashes compare declared syntax.
- `types-dupes.md` groups identical shape hashes for types with at least three members and lists same-name types across files.
- `knip-jini.json` is Knip’s JSON output after the Tovu import cross-check. `knip-tovu.json` contains Tovu’s Knip output.
- `knip.md` summarizes the five requested Knip categories by package and records import resolution gaps.

## Commands and tool versions

Node.js v24.22.1, npm 11.19.1, jscpd 4.3.0, TypeScript 5.9.3, Knip 5.88.1.

```sh
git -C /workspace/Tovu fetch origin audit/brief
git -C /workspace/Tovu show FETCH_HEAD:ADS-memory/reports/cloud-checks/2026-11-30/index.md
git -C /workspace/Jini fetch origin refs/heads/main:refs/remotes/origin/main
git -C /workspace/Jini checkout --detach origin/main
git -C /workspace/Tovu fetch origin refs/heads/main:refs/remotes/origin/main
git -C /workspace/Tovu checkout -b audit/index origin/main
source /workspace/.tovu-build/env.sh
cd /tmp/idx
export npm_config_cache=/tmp/idx/npm-cache
python3 inventory.py
npx --yes --package=jscpd@4 -c 'jscpd scan/Jini scan/Tovu --min-tokens 50 --min-lines 6 --max-lines 100000 --max-size 5mb --format typescript,tsx,javascript --reporters json --output raw-clones --no-gitignore --silent'

# Run from scratch with Knip's working directory set to each repository.
export NODE_OPTIONS=--max-old-space-size=10240
npx --yes --package=knip@5 -c 'cd /workspace/Jini && knip --reporter json --no-exit-code' > knip-jini.raw.json
npx --yes --package=knip@5 -c 'cd /workspace/Tovu && knip --reporter json --no-exit-code' > knip-tovu.raw.json
unset NODE_OPTIONS

# Temporary Compiler API and report scripts ran from /tmp/idx.
for repo in Jini Tovu; do
  npx --yes --package=typescript@5 -c 'INDEX_TYPESCRIPT="$(dirname "$(realpath "$(command -v tsc)")")/../lib/typescript.js" node --max-old-space-size=5400 ast-index.cjs '"$repo"
done
npx --yes --package=typescript@5 -c 'INDEX_TYPESCRIPT="$(dirname "$(realpath "$(command -v tsc)")")/../lib/typescript.js" node cross-check.cjs'
INDEX_JSCPD_TOKENIZER=/tmp/idx/npm-cache/_npx/107ce3791633fe64/node_modules/@jscpd/tokenizer/dist/index.js node verify-clones.cjs
python3 render.py
git -C /workspace/Tovu add -f ADS-memory/reports/over-engineering/index
git -C /workspace/Tovu commit -m "docs(audit): duplicate + dead-code index (data only)"
git -C /workspace/Tovu push origin audit/index
```

The temporary scripts built the filtered file inventory, extracted declarations using the TypeScript Compiler API, cross-checked imports, and assembled the TSV, JSON, and Markdown reports.

## Errors and truncation

- npm’s default cache was read-only. A writable cache in scratch space resolved all tool setup errors.
- Both initial Knip runs reached Node’s default heap limit. The reported results use a 10 GB heap.
- jscpd reported 616 candidates, including inverted endpoints. Token verification corrected 442 ranges and omitted 120 candidates below the contiguous match thresholds.
- Every report is below 20 MB. No size truncation was required.
