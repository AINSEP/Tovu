import {
  FixedSiteKeyKeyring as JiniFixedSiteKeyKeyring, UnusableSiteKeyError as JiniUnusableSiteKeyError,
  parseSiteKeyHex, fingerprintSiteKeyHex, generateFileSiteKey as generateKeyFile,
  SiteKeyFileAlreadyExistsError as JiniSiteKeyFileAlreadyExistsError,
} from "@jini-ai/platform/secrets";
import { InMemoryKeyring as PlatformInMemoryKeyring } from "@jini-ai/platform/secrets/testing";
import { bindSiteKeyrings } from "@jini-ai/platform/secrets/root-key/ordered-keyring";
import { createSiteKeyringCopy } from "@jini-ai/platform/secrets/root-key/site-keyring-copy";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { SITE_KEY_ENV_VAR_NAME, readSiteKeySourceMaterial, siteKeyFilePathFrom } from "./site-key-read-bindings.js";

// Local keys stay outside portable site folders (ADR-012). Production reads the durable
// sites/.tovu volume: the former homedir/rootfs path lost keys on restart (ddfa5e07).
// Newsletter production signing stays env-only; credentials may read an existing volume file.
// A full volume backup may therefore contain both encrypted credentials and their root key.
export const HKDF_EXTRACTION_SALT = "tovu-integrations-root-key-hkdf-v1"; // site-key-frozen: never change (every sealed row depends on these bytes)

export const {
  InMemoryKeyring, EnvOrFileKeyring, FixedSiteKeyKeyring, UnusableSiteKeyError,
  inspectSiteKeyMaterial, revealSiteKeyMaterial, SiteKeyFileAlreadyExistsError, generateFileSiteKey,
} = bindSiteKeyrings({
  hkdfSalt: HKDF_EXTRACTION_SALT, defaultKeyId: "v1", env: () => process.env,
  readSourceMaterial: readSiteKeySourceMaterial, siteKeyFilePathFrom,
  describeSource: source => source.kind === "env" ? `env var ${SITE_KEY_ENV_VAR_NAME}` : `the site key file at ${source.path}`,
  FixedSiteKeyKeyring: JiniFixedSiteKeyKeyring, InMemoryKeyring: PlatformInMemoryKeyring,
  UnusableSiteKeyError: JiniUnusableSiteKeyError, SiteKeyFileAlreadyExistsError: JiniSiteKeyFileAlreadyExistsError,
  parseSiteKeyHex, fingerprintSiteKeyHex, generateFileSiteKey: generateKeyFile,
  prepareDirectory: ({ keyFilePath }) => {
    // Jini exclusively creates the file; Tovu retains directory mode and error identity.
    // 0700 matches ensureSiteKey's writer and applies only to directories created here (§A.1).
    mkdirSync(dirname(keyFilePath), { recursive: true, mode: 0o700 });
  },
  copy: createSiteKeyringCopy({ envVarName: SITE_KEY_ENV_VAR_NAME, refusalPrefix: "Tovu refuses" }),
});

export type InMemoryKeyring = InstanceType<typeof InMemoryKeyring>;
export type EnvOrFileKeyring = InstanceType<typeof EnvOrFileKeyring>;
export type FixedSiteKeyKeyring = InstanceType<typeof FixedSiteKeyKeyring>;
export type UnusableSiteKeyError = InstanceType<typeof UnusableSiteKeyError>;
export type SiteKeyFileAlreadyExistsError = InstanceType<typeof SiteKeyFileAlreadyExistsError>;
export type SiteKeyStatus = ReturnType<typeof inspectSiteKeyMaterial>;
export type SiteKeyReveal = ReturnType<typeof revealSiteKeyMaterial>;
export type GeneratedFileSiteKey = ReturnType<typeof generateFileSiteKey>;
export type InspectSiteKeyMaterialOptions = Parameters<typeof inspectSiteKeyMaterial>[0];
