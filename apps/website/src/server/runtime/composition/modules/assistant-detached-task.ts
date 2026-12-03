import type { OperationAttributes } from "@jini-ai/core/contracts/observability";
import type { ErrorReporter } from "@jini-ai/core/errors/reporter";

/** Observe every callback installed by assistant composition, including synchronous teardown. */
export async function runDetached({ work, reporter, operation }: {
  work: () => void | Promise<void>; reporter: Pick<ErrorReporter, "record">; operation: string;
}, { attributes }: { attributes?: OperationAttributes } = {}): Promise<void> {
  try {
    await work();
  } catch (error) {
    reporter.record({ error, operation, step: operation }, attributes ? { attributes } : {});
  }
}
