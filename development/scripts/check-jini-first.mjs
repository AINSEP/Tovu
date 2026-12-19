import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const surveyPath = 'ADS-memory/.local-artifacts/tovu-to-jini-extract/SURVEY.md';
const placeholder = '<what Jini entry point I used | gap spec filed in SURVEY.md | n/a (product-specific glue)>';
const packages = {
  oauth: '@jini-ai/oauth',
  spreadsheet: '@jini-ai/integrations',
  csv: '@jini-ai/integrations',
  xlsx: '@jini-ai/integrations',
  calendar: '@jini-ai/integrations',
  scheduler: '@jini-ai/daemon/scheduler',
  cron: '@jini-ai/daemon/scheduler',
  slack: '@jini-ai/integrations',
  gmail: '@jini-ai/integrations',
  google: '@jini-ai/integrations',
  notion: '@jini-ai/integrations',
  connector: '@jini-ai/integrations',
  integration: '@jini-ai/integrations',
  voice: '@jini-ai/voice',
  'push-to-talk': '@jini-ai/voice',
  chart: '@jini-ai/ui/interactive-ui',
  'mcp-client': '@jini-ai/mcp',
  'attachment-reader': '@jini-ai/file-processor',
  'file-reader': '@jini-ai/file-processor',
  'plugin-host': '@jini-ai/agent-plugins',
};

// Read literal module specifiers from common JS/TS import and re-export forms.
// Consume comments and standalone strings so their contents do not count as imports.
const imports = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|(?:\b(?:import|require)\s*\(\s*|\bimport\s*|\b(?:import|export)\s+[\w\s{},*$]+?\bfrom\s*)(['"])([^'"\r\n]+)\1|(['"\x60])(?:\\[\s\S]|(?!\3)[^\\])*\3/g;

export function findPlacementMatches({ path, source }) {
  const specifiers = [...source.matchAll(imports)].map((match) => match[2]).filter(Boolean);
  const names = [path, ...specifiers].map((name) => name
    .replace(/([A-Z])([A-Z][a-z])/g, '$1-$2')
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .toLowerCase()
    .replaceAll('_', '-'));

  return Object.entries(packages)
    .filter(([pattern]) => {
      const token = new RegExp('(?:^|[^a-z0-9])' + pattern + 's?(?=$|[^a-z0-9])');
      return names.some((name) => token.test(name));
    })
    .map(([pattern, packageName]) => ({ pattern, packageName }));
}

function git(...args) {
  return execFileSync('git', args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
}

function checkPlacement() {
  const { pull_request: pr } = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
  const range = pr.base.sha + '...HEAD';
  const stats = git('diff', '--numstat', '-z', '--find-renames', range, '--').split('\0');
  const entries = [];
  for (let index = 0; index < stats.length - 1; index += 1) {
    const [, added, deleted, destination] = stats[index].match(/^([^\t]+)\t([^\t]+)\t([\s\S]*)$/);
    // Renames put the old and new paths in separate NUL-delimited fields.
    if (!destination) index += 2;
    entries.push({ added: Number(added), deleted: Number(deleted), path: destination || stats[index] });
  }
  const attestations = [...(pr.body ?? '').replace(/<!--[\s\S]*?-->/g, '')
    .matchAll(/^[ \t]*Jini check:[ \t]*([^\r\n]*)/gim)]
    .map((match) => match[1].trim())
    .filter((value) => value && value !== placeholder);
  const surveyChanged = entries.some(({ path }) => path === surveyPath)
    && git('ls-tree', 'HEAD', '--', surveyPath).length > 0;
  if (attestations.length === 1
    && (!/^gap spec filed\b/i.test(attestations[0]) || surveyChanged)) {
    return;
  }

  const addedPaths = new Set(git('diff', '--name-only', '-z', '--find-renames', '--diff-filter=A',
    range, '--').split('\0'));
  for (const { added, deleted, path } of entries) {
    if (!/^(?:apps|packages)\/[^/]+\/src\/.+/.test(path)) continue;
    if (!addedPaths.has(path) && !(added - deleted >= 80)) continue;

    const source = git('show', 'HEAD:' + path);
    for (const { pattern, packageName } of findPlacementMatches({ path, source })) {
      console.error('%s matches "%s" (check %s).', JSON.stringify(path), pattern, packageName);
      process.exitCode = 1;
    }
  }
  if (process.exitCode) {
    console.error([
      'Check Jini CAPABILITIES.md or the installed package README and exports.',
      'Use the Jini entry point and replace the PR template placeholder with "Jini check: <entry point>".',
      'If the capability is missing, stop the generic implementation, ask for it in Jini, and commit a one-line spec in '
        + surveyPath + ' in this PR. Use "Jini check: gap spec filed in SURVEY.md".',
      'For product-specific glue, use "Jini check: n/a (product-specific glue)".',
    ].join('\n'));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  checkPlacement();
}
