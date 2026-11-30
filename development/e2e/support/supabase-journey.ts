/** Tovu's live acceptance fixture, not a vendor adapter in product core. The independent
 * witness bypasses Tovu/MCP so a configured row or invented model answer cannot satisfy it.
 * https://supabase.com/docs/reference/api/v1-read-only-query documents the 201 response.
 */
export interface SupabaseJourneyCredential { projectRef: string; accessToken: string }
export interface SupabaseSqlWitness { database_name: string; database_oid: string; database_started_at: string }
// Database names and OIDs can have guessable defaults. Server start time supplies an independent
// value the model never receives in its prompt; epoch seconds avoid role-specific time zones.
export const SUPABASE_WITNESS_SQL = "SELECT current_database() AS database_name, oid::text AS database_oid, extract(epoch from pg_postmaster_start_time())::bigint::text AS database_started_at FROM pg_catalog.pg_database WHERE datname = current_database()";

export function parseSupabaseJourneyCredential({ json }: { json: string }, _optional = {}): SupabaseJourneyCredential {
  const message = "Supabase journey needs a credential JSON object with a lowercase 20-letter projectRef and a nonblank accessToken without whitespace.";
  let value: unknown;
  try { value = JSON.parse(json); } catch { throw new Error(message); }
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error(message);
  const input = value as Record<string, unknown>;
  if (typeof input.projectRef !== "string" || !/^[a-z]{20}$/.test(input.projectRef)) throw new Error(message);
  if (typeof input.accessToken !== "string" || !input.accessToken || /\s/.test(input.accessToken)) throw new Error(message);
  return { projectRef: input.projectRef, accessToken: input.accessToken };
}

export function supabaseJourneyTarget({ credential }: { credential: SupabaseJourneyCredential }, _optional = {}): string {
  const query = new URLSearchParams({ project_ref: credential.projectRef, read_only: "true", features: "database" });
  return `https://mcp.supabase.com/mcp?${query}`;
}

function parseWitness({ value }: { value: unknown }, _optional = {}): SupabaseSqlWitness {
  const message = "Supabase independent read returned no single database identity; check the selected project and SQL response.";
  if (!Array.isArray(value) || value.length !== 1) throw new Error(message);
  const row = value[0] as Record<string, unknown> | null;
  if (typeof row !== "object" || row === null || Array.isArray(row)) throw new Error(message);
  if (typeof row.database_name !== "string" || !row.database_name) throw new Error(message);
  const oid = decimalIdentity({ value: row.database_oid }), started = decimalIdentity({ value: row.database_started_at });
  if (oid === undefined || started === undefined) throw new Error(message);
  return { database_name: row.database_name, database_oid: oid, database_started_at: started };
}

function decimalIdentity({ value }: { value: unknown }, _optional = {}): string | undefined {
  return typeof value === "string" && /^\d+$/.test(value) ? value : undefined;
}

export async function readSupabaseSqlWitness(
  { credential }: { credential: SupabaseJourneyCredential }, { request = fetch }: { request?: typeof fetch } = {},
): Promise<SupabaseSqlWitness> {
  let response: Response;
  try {
    response = await request(`https://api.supabase.com/v1/projects/${credential.projectRef}/database/query/read-only`, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(30_000),
      headers: { authorization: `Bearer ${credential.accessToken}`, "content-type": "application/json" },
      body: JSON.stringify({ query: SUPABASE_WITNESS_SQL }),
    });
  } catch {
    // Fetch errors can contain headers or token-bearing vendor diagnostics; keep no raw cause.
    throw new Error("Supabase independent read could not reach the Management API; check network access and the project credential.");
  }
  if (!response.ok) throw new Error(`Supabase independent read was refused (HTTP ${response.status}); check project access, token permissions and vendor availability.`);
  let value: unknown;
  try { value = await response.json(); }
  catch { throw new Error("Supabase independent read returned invalid JSON; inspect vendor availability without recording the credential."); }
  return parseWitness({ value });
}
