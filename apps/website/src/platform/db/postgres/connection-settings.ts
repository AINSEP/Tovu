import pg from "pg";
import { orFallback } from "@jini-ai/core/errors/idioms";

/**
 * @file Connection settings for a Postgres connection string that is being saved for the first time.
 * Never run on a string already saved: an existing site keeps connecting exactly as it did.
 */

/** Any of these in the string means its author already chose; nothing is added. */
const CHOSEN = ["ssl", "sslmode", "sslcert", "sslkey", "sslrootcert", "sslnegotiation", "uselibpqcompat"];
/** Tried first: the server's certificate chain and host name are checked, so it is kept whenever the server accepts it. */
const CHECKED = "sslmode=verify-full";
/** Tried next: `uselibpqcompat` makes `require` mean what it does in libpq: encrypt, without verifying the certificate, so a self-signed server keeps working. */
const ENCRYPTED = "uselibpqcompat=true&sslmode=require";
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

/** `connectionString` with each set of settings appended (never re-serialized), strictest first; empty when it must stay as it is. */
function withAdded({ connectionString, env }: { connectionString: string; env: NodeJS.ProcessEnv }): string[] {
  const raw = connectionString.trim();
  const url = URL.canParse(raw) ? new URL(raw) : undefined;
  if (url === undefined || !["postgres:", "postgresql:"].includes(url.protocol)) return [];
  if (env.PGSSLMODE || raw.includes("#") || CHOSEN.some((name) => url.searchParams.has(name))) return [];
  const joined = `${raw}${raw.includes("?") ? "&" : "?"}`;
  return [CHECKED, ENCRYPTED].map((settings) => `${joined}${settings}`);
}

/**
 * The form of a new connection string to save: with the strictest settings a real connection accepts,
 * otherwise exactly as given. Never throws, so it cannot block a save.
 *
 * @complexity At most one connection attempt per set of settings, each bounded by a timeout.
 */
export async function preferredConnectionString(
  { connectionString }: { connectionString: string },
  { connects = canConnect, env = process.env }: PreferredConnectionStringOptional = {}
): Promise<string> {
  // In order, never in parallel: a looser form is only worth a login when the stricter one was refused.
  for (const candidate of withAdded({ connectionString, env })) {
    if (await connects({ connectionString: candidate })) return candidate;
  }
  return connectionString;
}
