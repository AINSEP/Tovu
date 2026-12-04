/** Node's structured test stream retains file identity, skips and assertion failures. */
export default async function* boundaryTestReporter(source) {
  for await (const { type, data } of source) {
    if (type !== 'test:pass' && type !== 'test:fail') continue;
    const { file, name, skip, todo, details } = data;
    yield JSON.stringify({
      file, name, passed: type === 'test:pass', skipped: Boolean(skip || todo),
      failureType: details.error?.failureType,
      assertion: details.error?.cause?.code === 'ERR_ASSERTION',
      error: details.error?.message,
    }) + '\n';
  }
}
