import { readFileSync, writeFileSync } from 'node:fs';
import { mutationKilled } from './boundary-results.mjs';
import { runNodeBoundaryTests } from './run-boundary-scenarios.mjs';

const root = new URL('../../', import.meta.url);
const server = 'apps/website/src/server';
const composition = `${server}/runtime/composition`;
const reporterFile = `${composition}/error-reporter.ts`;
const reporterTests = `${composition}/__tests__/error-reporter.unit.test.ts`;
const mutations = [
  {
    label: 'remove visitor recovery response',
    source: `${server}/inbound/shared/visitor-failure.ts`,
    before: 'res.status(500).set("Cache-Control", cacheControl).type("html").send(html);',
    after: 'res.status(404).end();',
    scenario: { file: `${server}/__tests__/integration/http-terminal-failures.integration.test.ts`,
      name: 'escaped errors on real public and private mounts use their registered response families' },
  },
  {
    label: 'drop reporter redaction',
    source: reporterFile,
    before: 'redactedTovuError({ error: report.error }, { exactSecrets: secrets })',
    after: '(report.error as Error)',
    scenario: { file: reporterTests, name: "record with exactSecrets ['canary-secret'] never reaches the provider" },
  },
  {
    label: 'redirect provider incident identity',
    source: reporterFile,
    before: '["incidentId", context.incidentId]',
    after: '["incidentId", "ERR-1111-2222-3333-4444"]',
    scenario: { file: reporterTests, name: 'one incident writes one host record and one tracker report with the same ERR- id as describe\'s requestId' },
  },
  {
    label: 'duplicate provider error delivery',
    source: `${composition}/provider-plugins.ts`,
    before: 'const result = live.apply(port, args);',
    after: 'const result = live.apply(port, args); if (name === "reportError") live.apply(port, args);',
    scenario: { file: `${composition}/__tests__/provider-plugins.unit.test.ts`,
      name: 'independent providers receive the same incident once when the first exporter succeeds' },
  },
];

function checkMutation({ mutation }, _optional = {}) {
  const { source, before, after, scenario, label } = mutation;
  const url = new URL(source, root);
  const original = readFileSync(url, 'utf8');
  if (original.split(before).length !== 2) throw new Error(`Mutation no longer matches exactly one source location: ${label}`);
  const pattern = `^${RegExp.escape(scenario.name)}$`;
  const required = { lane: 'website', files: [scenario.file] };
  const control = runNodeBoundaryTests(required, { pattern });
  if (control.status !== 0 || !control.results.some(row => row.file === scenario.file && row.name === scenario.name && row.passed && !row.skipped)) {
    throw new Error(`Unmodified control did not pass: ${label}\n${JSON.stringify(control.results)}`);
  }
  try {
    // The workflow runs this on an ephemeral checkout. Restore source even if the runner fails.
    writeFileSync(url, original.replace(before, after));
    const result = runNodeBoundaryTests(required, { pattern });
    if (!mutationKilled({ scenario, ...result })) {
      throw new Error(`Expected assertion did not detect mutation: ${label}\n${JSON.stringify(result.results)}`);
    }
    console.log(`Mutation detected: ${label}`);
  } finally {
    writeFileSync(url, original);
  }
}

for (const mutation of mutations) checkMutation({ mutation });
