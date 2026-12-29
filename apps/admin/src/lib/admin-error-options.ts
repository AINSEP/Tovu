/**
 * @file What every admin error notice is formatted with: secret redaction plus the versions a
 * "Copy details" block reports. Pass this, not the bare redaction options, or the notice goes out
 * without saying which build failed.
 */
import { TOVU_ERROR_REDACTION_OPTIONS } from "@tovu/contracts/secret-redaction";
import { JINI_CORE_VERSION, TOVU_ADMIN_VERSION } from "./app-version";

/** Shared clock for failure times captured by the admin's host bindings. */
export const adminFailureNow = () => new Date();

export const TOVU_ADMIN_ERROR_OPTIONS = {
  ...TOVU_ERROR_REDACTION_OPTIONS,
  appVersion: `Tovu Admin ${TOVU_ADMIN_VERSION}`,
  jiniVersion: JINI_CORE_VERSION,
};
