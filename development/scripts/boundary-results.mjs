export function requiredScenarioFailures({ scenarios, results }, _optional = {}) {
  const byTest = new Map();
  for (const result of results) {
    const key = `${result.file}: ${result.name}`;
    const matches = byTest.get(key) ?? [];
    matches.push(result);
    byTest.set(key, matches);
  }
  return scenarios.flatMap(({ file, tests }) => tests.map(name => `${file}: ${name}`)).filter(key => {
    const matches = byTest.get(key);
    return matches?.length !== 1 || !matches[0].passed || matches[0].skipped;
  });
}

export function validateBoundarySuppressions({ today, suppressions }, _optional = {}) {
  for (const { file, rule, reason, expires } of suppressions) {
    const expiry = Date.parse(expires);
    if (!reason?.trim() || !/^\d{4}-\d{2}-\d{2}$/.test(expires) || expires <= today
      || !Number.isFinite(expiry) || new Date(expiry).toISOString().slice(0, 10) !== expires) {
      throw new Error(`Audited suppression needs a reason and expiry in the future: ${file} (${rule}).`);
    }
  }
}

export function mutationKilled({ scenario, status, results }, _optional = {}) {
  if (status !== 1) return false;
  const failures = results.filter(row => row.file === scenario.file && row.name === scenario.name);
  return failures.length === 1 && !failures[0].passed && !failures[0].skipped && failures[0].assertion
    && failures[0].failureType === 'testCodeFailure';
}
