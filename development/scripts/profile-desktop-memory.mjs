/** Tovu attach-run orchestration; OS sampling and process attribution stay in measureDesktop. */

/** Bound evidence size and requested waits; native sampling time is additional. */
export function checkDesktopSampling({ sampleCount, intervalMs }, _optional = {}) {
  if (!Number.isSafeInteger(sampleCount) || sampleCount < 1 || sampleCount > 360) {
    throw new Error("desktop --samples must be an integer from 1 to 360");
  }
  if (!Number.isFinite(intervalMs) || intervalMs < 1000 || intervalMs > 60_000) {
    throw new Error("desktop sample interval must be from 1 to 60 seconds");
  }
  if ((sampleCount - 1) * intervalMs > 3_600_000) {
    throw new Error("desktop profile requested waits exceed one hour; reduce samples or interval");
  }
}

function summarizeBytes({ values }, _optional = {}) {
  const baselineBytes = values[0];
  const finalBytes = values.at(-1);
  return { baselineBytes, peakBytes: Math.max(...values), finalBytes, growthBytes: finalBytes - baselineBytes };
}

/** Only called for complete, comparable samples. Family totals already deduplicate shared PIDs. */
function summarizeProfile({ samples }, _optional = {}) {
  const readings = samples.map(row => row.reading);
  const familyReadings = readings.map(row => new Map(row.budgets.families.map(item => [item.family, item.primaryBytes])));
  const families = readings[0].budgets.families.map(({ family }) => ({ family,
    ...summarizeBytes({ values: familyReadings.map(row => row.get(family)) }),
  }));
  return { total: summarizeBytes({ values: readings.map(row => row.totalPrimaryBytes) }), families };
}

/** Preserve prior readings on native failures; raw OS errors can contain process arguments. */
async function readProfileSample({ input, ports, start }, _optional = {}) {
  const startedAtMs = ports.now() - start;
  let reading = null;
  try { reading = await ports.measureDesktop(input); }
  catch { /* A missing reading invalidates the summary; later readings remain useful evidence. */ }
  return { startedAtMs, finishedAtMs: ports.now() - start, reading };
}

function profileMissing({ samples }, _optional = {}) {
  const first = samples.find(row => row.reading)?.reading;
  const familiesOf = ({ reading }, _familyOptions = {}) => JSON.stringify(reading.budgets.families.map(row => row.family).sort());
  return samples.flatMap(({ reading }, index) => {
    const prefix = `sample ${index + 1}: `;
    if (!reading) return [`${prefix}desktop process memory sampling failed; reading unavailable`];
    const reasons = reading.missing.map(reason => prefix + reason);
    if (!reading.complete && reasons.length === 0) reasons.push(`${prefix}desktop process memory reading incomplete`);
    if (reading.metric !== first.metric) reasons.push(`${prefix}primary memory metric changed`);
    if (familiesOf({ reading }) !== familiesOf({ reading: first })) reasons.push(`${prefix}process family set changed`);
    return reasons;
  });
}

/**
 * Measure one operator-prepared Tovu desktop workload without launching, stopping or GCing targets.
 * Sequential reads wait AFTER completion: slow native readers never cause overlapping samples.
 * O(sampleCount × processCount) evidence; family comparison adds O(sampleCount × families log families)
 * work. Both the series and OS reader have independent bounds.
 */
export async function profileDesktopMemory({ manifest, workload, sampleCount, intervalMs, measureDesktop }, optional = {}) {
  checkDesktopSampling({ sampleCount, intervalMs });
  if (sampleCount < 2) throw new Error("desktop profile requires at least two samples");
  const ports = { now: () => performance.now(), sleep: ({ ms }) => new Promise(resolve => setTimeout(resolve, ms)),
    ...optional, measureDesktop };
  const input = { ...manifest, workload };
  const start = ports.now();
  const samples = [];
  for (let index = 0; index < sampleCount; index++) {
    if (index > 0) await ports.sleep({ ms: intervalMs });
    samples.push(await readProfileSample({ input, ports, start }));
  }
  const missing = profileMissing({ samples });
  const complete = missing.length === 0;
  const metrics = new Set(samples.flatMap(row => row.reading ? [row.reading.metric] : []));
  const exceeded = samples.some(row => row.reading?.withinBudgets === false);
  return { mode: "desktop-profile", workload, sampleCount, intervalMs, elapsedMs: ports.now() - start,
    metric: metrics.size === 1 ? [...metrics][0] : null, complete, missing,
    withinBudgets: exceeded ? false : complete ? true : null,
    summary: complete ? summarizeProfile({ samples }) : null, samples };
}
