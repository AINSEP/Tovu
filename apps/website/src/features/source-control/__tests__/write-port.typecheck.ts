/** The host adapter still satisfies the core port; reusable implementation pins live in Jini. */
import type { SourceControlWritePort } from '@jini-ai/core/contracts/credentials';
import type { bindSourceControlWritePort } from '../write-port.js';
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type Assert<T extends true> = T;
export type HostSourceControlWritePortPin = Assert<Same<ReturnType<typeof bindSourceControlWritePort>, SourceControlWritePort>>;
