import pg from "pg";
import { orFallback } from "@jini-ai/core/errors/idioms";

/**
 * @file Connection settings for a Postgres connection string that is being saved for the first time.
 * Never run on a string already saved: an existing site keeps connecting exactly as it did.
 */

/** Any of these in the string means its author already chose; nothing is added. */
const CHOSEN = ["ssl", "sslmode", "sslcert", "sslkey", "sslrootcert", "sslnegotiation", "uselibpqcompat"];
/** `uselibpqcompat` makes `require` mean what it does in libpq: encrypt, without verifying the certificate, so a self-signed server keeps working. */
const ADDED = "uselibpqcompat=true&sslmode=require";
const TRY_TIMEOUT_MS = 5000;

export interface PreferredConnectionStringOptional {
  /** Whether a real connection with `connectionString` succeeds; must not throw. */
  connects?: (required: { connectionString: string }) => Promise<boolean>;
  env?: NodeJS.ProcessEnv;
}

/** A real login, so the server's own access rules are part of the answer. */
async function canConnect({ connectionString }: { connectionString: string }): Promise<boolean> {
  return orFallback({ work: async () => {
    const client = new pg.Client({ connectionString, connectionTimeoutMillis: TRY_TIMEOUT_MS });
    // A late socket error after the answer is known must not crash the process.
    client.on("error", () => {});
    await client.connect();
    await client.end();
    return true;
  }, fallback: false, step: "Try a Postgres connection with the added settings" });
}

/** `connectionString` with the settings appended (never re-serialized), or `undefined` when it must stay as it is. */
function withAdded({ connectionString, env }: { connectionString: string; env: NodeJS.ProcessEnv }): string | undefined {
  const raw = connectionString.trim();
  const url = URL.canParse(raw) ? new URL(raw) : undefined;
  if (url === undefined || !["postgres:", "postgresql:"].includes(url.protocol)) return undefined;
  if (env.PGSSLMODE || raw.includes("#") || CHOSEN.some((name) => url.searchParams.has(name))) return undefined;
  return `${raw}${raw.includes("?") ? "&" : "?"}${ADDED}`;
}

/**
 * The form of a new connection string to save: with the settings when a connection using them works,
 * otherwise exactly as given. Never throws, so it cannot block a save.
 *
 * @complexity At most one connection attempt, bounded by a timeout.
 */
export async function preferredConnectionString(
  { connectionString }: { connectionString: string },
  { connects = canConnect, env = process.env }: PreferredConnectionStringOptional = {}
): Promise<string> {
  const candidate = withAdded({ connectionString, env });
  if (candidate === undefined) return connectionString;
  return (await connects({ connectionString: candidate })) ? candidate : connectionString;
}
