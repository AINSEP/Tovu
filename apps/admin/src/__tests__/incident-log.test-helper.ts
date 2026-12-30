/** The admin logger writes each record to the console as one JSON line. */
export function incidentRecords({ calls }: { calls: readonly (readonly unknown[])[] }, _optional = {}): unknown[] {
  return calls.flatMap(args => {
    const [line] = args;
    if (args.length !== 1 || typeof line !== "string" || !line.startsWith("{")) return [];
    const record = JSON.parse(line) as { message?: unknown };
    return typeof record.message === "string" && record.message.startsWith("[admin] [incident] ") ? [record] : [];
  });
}
