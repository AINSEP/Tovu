import assert from 'node:assert/strict';
import { isIncidentId, UNAVAILABLE_ERROR_ID } from '@jini-ai/core/errors/reporter';

export function assertIncidentCopy({ copy, message }: { copy: string | null | undefined; message: string }, _optional = {}) {
  const id = copy?.match(/\(error (ERR-[0-9A-F-]+)\)$/)?.[1];
  assert.ok(id && isIncidentId(id), `expected an incident reference in ${copy}`);
  assert.notEqual(id, UNAVAILABLE_ERROR_ID);
  assert.equal(copy, `${message} (error ${id})`);
  return id;
}

export function assertIncidentLog({ args, message, cause }: { args: unknown[] | undefined; message: string; cause: string }, _optional = {}) {
  assert.ok(args && typeof args[0] === 'string');
  const id = assertIncidentCopy({ copy: args[0], message });
  const meta = args[1] as { errorId?: string; diagnostic?: string } | undefined;
  assert.equal(meta?.errorId, id);
  const diagnostic = meta?.diagnostic;
  assert.ok(typeof diagnostic === 'string' && diagnostic.includes(cause), `expected the local diagnostic to retain ${cause}`);
  return { id, diagnostic };
}
