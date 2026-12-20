import { buildCustomCredentialsAgentToolCatalog } from "@jini-ai/integrations/custom-credentials/agent-tools";

import { WRITE_FILES_LIMITS } from "@jini-ai/integrations/custom-credentials/write-files-validation";

export const WRITE_FILES_TOOL_ID = "custom_credential_write_files";

/**
 * @file Custom-credential read, verification, request, username and file-write tool catalog: this
 * host's tool names, permissions and model-facing words, bound to the generic schema shapes of
 * `@jini-ai/integrations/custom-credentials/agent-tools`.
 * The schema rationale (token-free schemas, DELETE confirmation, label reuse) lives with the
 * shapes there; credential-save-tool.ts owns creation/rotation schemas and tool-registrations.ts
 * the wiring.
 */

const LABEL_FIELD_DESCRIPTION =
  "The exact display name of a saved custom credential, from the admin's Access Tokens page 'Add custom provider' section (e.g. 'registrar', 'hosting-prod'). Case-sensitive — must match exactly. If unsure of the exact label, call content_read.custom_credential rather than guessing.";

/**
 * This domain's fixed agent-tool catalog.
 *
 * @complexity O(1) — a fixed, statically-defined list.
 */
export const customCredentialsAgentToolCatalog = buildCustomCredentialsAgentToolCatalog({
  ids: {
    list: "custom_credential_list",
    verify: "custom_credential_verify",
    makeRequest: "custom_credential_make_request",
    setUsername: "custom_credential_set_username",
    writeFiles: WRITE_FILES_TOOL_ID,
  },
  permissions: { read: "custom-credentials.read", write: "custom-credentials.write" },
  writeFilesLimits: WRITE_FILES_LIMITS,
  copy: {
    labelField: LABEL_FIELD_DESCRIPTION,
    makeRequestFields: {
      method:
        "HTTP method. All five are supported. DELETE shows the human an in-chat confirmation naming the label, host, method, and path before it actually runs — this ONE call raises the dialog and waits, then completes once answered; there is no second call to make. GET/POST/PUT/PATCH run immediately with no confirmation, matching what a human can already do from the site.",
      url:
        "A FULL absolute URL (e.g. 'https://api.example.com/v1/apps/my-app'), not a bare path. Its host MUST be one of this credential's saved hosts (its base URL, or one of its saved additional hosts, e.g. a hosting credential saved with both api.example.com and machines.example.com) — a URL naming any other host is refused before any request is sent, and the error names which hosts ARE allowed for this credential if you guess wrong. If you don't already know them, call content_read.custom_credential first: each credential's baseUrl (its scheme and host) and additionalHosts there are the hosts allowed here.",
      headers:
        "Optional extra request headers (e.g. 'Accept', 'Content-Type'). Do not set 'Authorization', 'Cookie', 'Host', or 'Proxy-Authorization' — the server injects the real credential's own Authorization header itself and refuses a call that tries to set any of these.",
      body:
        "Optional request body, sent exactly as given (e.g. a JSON string for a 'Content-Type: application/json' request). Omit for a request with no body. Bounded in size — a very large body is refused.",
    },
    setUsernameFields: {
      username:
        "The account username/login to save for this credential (e.g. an email address or account handle) — an account identifier, never a secret. Pass null to explicitly clear a previously saved username. This field is REQUIRED on every call (there is no 'leave unchanged' — call this tool only when you actually mean to set or clear it). Do NOT pass a token, API key, password, or any other secret here: this tool has no field capable of accepting one, and a call naming any field other than 'label'/'username' is refused outright.",
    },
    writeFilesFields: {
      owner: "The repository owner or organization name that owns the target repository (e.g. 'example-owner').",
      repo: "The repository name, without the owner prefix (e.g. 'my-site').",
      branch:
        "The exact branch to commit onto. This branch MUST already exist — this tool never creates one. It does NOT default to the repository's default branch, so name it explicitly (ask the human, or check with custom_credential_make_request first, if unsure).",
      commitMessage: "The git commit message for this write, 1-500 characters.",
      path:
        "A repository-relative file path (e.g. 'deploy.toml', 'docs/index.md'). Never absolute, never containing a '..' segment, and never naming or nesting under the reserved '.git' directory — any of those is refused before anything is written.",
      content: `The file's exact new text content, written verbatim. Capped at ${WRITE_FILES_LIMITS.maxFileBytes} bytes per file and ${WRITE_FILES_LIMITS.maxTotalBytes} bytes across all files in one call.`,
      files: `1-${WRITE_FILES_LIMITS.maxFiles} files to write in one atomic commit. Runs immediately after validation and authorization; overwritten bytes remain recoverable in Git history.`,
    },
    tools: {
      list:
        "List every saved custom provider credential in this workspace's Access Tokens page ('Add custom provider') with its label, allowed hosts, category, username, and plugin usage metadata, without ever exposing secrets.\n" +
        "Use when: discovering saved API credentials (registrars, hosting, deployment, DNS, or third-party APIs) before calling custom_credential_verify, custom_credential_make_request, custom_credential_set_username, or custom_credential_write_files.\n" +
        "Don't use when: testing whether a saved credential still works live (use custom_credential_verify instead), making an authenticated API call (use custom_credential_make_request instead), or saving/rotating a key (use credential_save instead).\n" +
        "Arguments: Takes no arguments; pass an empty object {}.\n" +
        "Returns: List of credential summaries containing id, label (pass as label to verify/request/write tools), credentialType ('custom'), worksFor, category, baseUrl, additionalHosts, username (when set), configured (true), createdAt, updatedAt, and display-only pluginId/usedFor; empty list if none are saved.\n" +
        "Side effects: None; non-decrypting read-only repository query. Never reads secrets or sends network requests.\n" +
        "Fails when: authorization denies callers lacking custom-credentials.read (CUSTOM_CREDENTIALS_FORBIDDEN) or unexpected arguments fail validation.\n" +
        'Keywords: list API keys, saved credentials, third-party tokens. Example requests: "What API keys and custom provider credentials are saved on this site?"; "Do I have a saved registrar or hosting token?".',
      // Why: the AI read a Bearer-token 401 as "needs Basic" and set a username on a working key (046886cd26).
      verify:
        "Test whether one saved custom provider credential still authenticates against its saved base URL with a live bounded read-only GET request.\n" +
        "Use when: checking if a saved custom API key or token is still valid, expired, revoked, or reachable before using it or when asked to test a saved credential.\n" +
        "Don't use when: listing available credential labels first (use content_read.custom_credential instead), calling a specific API endpoint (use custom_credential_make_request instead), or rotating a rejected token (use credential_save instead).\n" +
        "Arguments: label — exact case-sensitive display label of a saved custom credential from content_read.custom_credential.\n" +
        "Returns: Tri-state result ('valid', 'invalid', or 'unreachable') with a human-readable message and, on 'invalid', authDiagnostic ({ schemeSent, usernameStored } — factual only; never infer Basic auth from 401/403). Never exposes the token or response body.\n" +
        "Side effects: Sends one bounded read-only authenticated GET request to the credential's saved baseUrl; writes nothing to Tovu or the provider.\n" +
        "Fails when: denies callers lacking custom-credentials.read (CUSTOM_CREDENTIALS_FORBIDDEN), or throws CUSTOM_CREDENTIALS_NOT_FOUND (unknown label), CUSTOM_CREDENTIALS_VALIDATION_FAILED, CUSTOM_CREDENTIALS_REQUEST_REJECTED, or CUSTOM_CREDENTIALS_SECRET_STORE_UNAVAILABLE.\n" +
        'Keywords: verify API key, test token, check credential. Example requests: "Check if my hosting API token still works"; "Verify whether my saved registrar credential has expired".',
      // Why: the AI read a Bearer-token 401 as "needs Basic" and set a username on a working key (046886cd26).
      makeRequest:
        "Send an authenticated, audited HTTP GET, POST, PUT, PATCH, or human-confirmed DELETE request to a third-party API using a saved custom provider credential.\n" +
        "Use when: calling a saved custom provider's API (DNS registrar, hosting, deployment, or other third-party endpoint) instead of running raw curl/wget, using the exact label from content_read.custom_credential.\n" +
        "Don't use when: only testing whether the credential is valid (use custom_credential_verify instead), committing files to a git repository (use custom_credential_write_files instead), or fetching an unauthenticated public page (use web_fetch_page instead).\n" +
        "Arguments: label — exact saved credential label; method — 'GET', 'POST', 'PUT', 'PATCH', or 'DELETE' (DELETE pauses for human confirmation); url — full absolute URL whose host matches the credential's saved baseUrl or additionalHosts; headers — optional map (cannot set Authorization/Cookie/Host/Proxy-Authorization); body — optional bounded text body.\n" +
        "Returns: { executed: true, status, headers, bodyText, authDiagnostic? } (authDiagnostic included on 401/403 as facts only; never infer Basic auth from it), or { executed: false, cancelled, reason? } if DELETE confirmation is declined.\n" +
        "Side effects: Sends an outbound HTTP request (POST/PUT/PATCH/DELETE may mutate remote third-party state; DELETE requires human confirmation first) and writes an audit entry; never exposes the secret token.\n" +
        "Fails when: denies callers lacking custom-credentials.write (CUSTOM_CREDENTIALS_FORBIDDEN), or throws CUSTOM_CREDENTIALS_NOT_FOUND, CUSTOM_CREDENTIALS_VALIDATION_FAILED, CUSTOM_CREDENTIALS_REQUEST_REJECTED (disallowed host, forbidden header, oversized body), CUSTOM_CREDENTIALS_SECRET_STORE_UNAVAILABLE, or ToolInputError if DELETE has no interactive confirmation channel.\n" +
        'Keywords: call external API, authenticated HTTP request, registrar API. Example requests: "Query my hosting provider API for active deployments using the saved token"; "Send a POST request to my registrar API with my saved credential".',
      setUsername:
        "Set or clear the plaintext account username metadata on one saved custom provider credential whose documented auth scheme explicitly requires HTTP Basic.\n" +
        "Use when: the provider's documentation explicitly requires HTTP Basic authentication and the user provided the account handle/email to store (or asked to clear it with null).\n" +
        "Don't use when: troubleshooting a 401/403 on a Bearer-token API (never guess Basic auth), rotating a token/password (use credential_save with kind 'api' instead), or listing saved credentials (use content_read.custom_credential instead).\n" +
        "Arguments: label — exact saved credential label from content_read.custom_credential; username — required non-empty string to set or null to clear (never pass a token, password, or extra keys).\n" +
        "Returns: Updated credential summary (same shape as content_read.custom_credential rows) reflecting the new username (or omitted if cleared).\n" +
        "Side effects: Updates only the plaintext username column on the saved credential row; leaves the sealed secret ciphertext completely untouched and makes no external requests.\n" +
        "Fails when: denies callers lacking custom-credentials.write (CUSTOM_CREDENTIALS_FORBIDDEN), or throws ToolInputError/CUSTOM_CREDENTIALS_VALIDATION_FAILED on missing/invalid username or unexpected fields, or CUSTOM_CREDENTIALS_NOT_FOUND if label does not exist.\n" +
        'Keywords: set credential username, basic auth login, update account handle. Example requests: "Save my account email as the username on my Basic-auth registrar credential"; "Clear the stored username on my custom API credential".',
      writeFiles:
        "Write 1 to 25 text files to an existing git repository branch in a single atomic commit using a saved custom provider credential.\n" +
        "Use when: creating or updating files directly on an existing remote repository branch through a saved custom credential found via content_read.custom_credential.\n" +
        "Don't use when: making general API calls to list branches or inspect repos (use custom_credential_make_request instead), backing up the full site to GitHub (use site_backup_push instead), or editing local site files (use fs_write_files or theme_write_file instead).\n" +
        `Arguments: label — exact saved credential label; owner — repository owner/org; repo — repository name; branch — existing branch name (never creates a branch or defaults); commitMessage — 1–500 chars; files — 1–${WRITE_FILES_LIMITS.maxFiles} items of { path, content } (repo-relative path without '..' or '.git', max ${WRITE_FILES_LIMITS.maxFileBytes} bytes/file and ${WRITE_FILES_LIMITS.maxTotalBytes} bytes total).\n` +
        "Returns: { executed: true, commitSha, commitUrl, filesWritten } on commit, or { executed: false, cancelled: false, reason: 'error', message } if the branch moved or the host rejected the commit.\n" +
        "Side effects: Commits the specified files to the remote repository branch immediately (prior content remains in git history); modifies no other files on the branch or in Tovu.\n" +
        "Fails when: denies callers lacking custom-credentials.write (CUSTOM_CREDENTIALS_FORBIDDEN), or throws CUSTOM_CREDENTIALS_NOT_FOUND, CUSTOM_CREDENTIALS_VALIDATION_FAILED, CUSTOM_CREDENTIALS_SECRET_STORE_UNAVAILABLE, or ToolInputError on invalid/duplicate/absolute/'..'/.git paths, missing branch, or file size limits exceeded.\n" +
        'Keywords: commit files to repo, push git files, update repository files. Example requests: "Commit this deploy.toml file to the main branch using my saved git credential"; "Update docs/index.md in my repository".',
    },
  },
});
