import { refuseUnexpectedKeysPort, requireString, ToolInputError } from "@jini-ai/core";
import { ApiError, authenticatedAdminRequest } from "../../lib/admin-http/request";

type KeyPrincipal = { id: string; displayName: string; status: string; kind: "api_key" };

export async function prepareApiKeyPrincipal({ input }: { input: Record<string, unknown> }, _optional = {}): Promise<KeyPrincipal> {
  refuseUnexpectedKeysPort(input, ["displayName"]);
  const displayName = requireString({ input, key: "displayName" });
  try {
    // Use the browser session so the route's credential-kind gate still runs.
    const { principal } = await authenticatedAdminRequest<{ principal: KeyPrincipal }>({
      method: "POST", path: "/api-keys/principals", body: { displayName },
    });
    return { id: principal.id, displayName: principal.displayName, kind: principal.kind, status: principal.status };
  } catch (error) {
    if (!(error instanceof ApiError) || error.status >= 500) throw error;
    throw new ToolInputError({ message: error.message }, { cause: error });
  }
}
