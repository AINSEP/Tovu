# Updating a website from a portable copy

Use the signed-in admin session of the **destination site**. Prefix each HTTP path below with `/api/admin/v1/workspaces/{workspaceId}`. Send the browser's same-origin header on writes. Keep the archive, link, owner password and confirmation token out of logs. Examples abbreviate generated IDs and show the relevant fields of larger responses.

## Import and choose

| Request | Example response | Next action |
| --- | --- | --- |
| POST `/site-imports/uploads` with ZIP bytes and `Content-Type: application/zip` | 201 `{"uploadId":"U"}` | Submit the upload ID once. |
| POST `/site-imports` with `{"uploadId":"U","requestId":"request-a"}` or `{"url":"https://example.org/share.zip"}` | 200 `{"importId":"I","status":"needs-owner","matches":[{"siteId":"L","name":"Studio","current":true}],"choices":["update","new"],"credentialWarnings":[]}` | Offer **Update my copy** and **Make a new site**. `current` marks the site this session serves, the only one it can update. For another match, open that site and submit the file there. Never select an update automatically. |
| GET `/site-imports` | 200 `{"imports":[{"importId":"I","status":"needs-owner"}],"nextCursor":null}` | Show recent imports. Preserve the initial match response. History and owner views do not include the match list. |
| GET `/site-imports/I/owner` | 200 `{"importId":"I","status":"needs-owner","ownerSetup":{"method":"POST","field":"adminPassword","username":"admin","sessionRequired":true}}` | Only for creating a new site. |
| POST `/site-imports/I/owner` with `{"adminPassword":"chosen-by-owner"}` | 200 `{"status":"ready","newSiteId":"L2","newSiteName":"studio","adminUrl":null}` | Open the new site, or offer **Start from Sites** if it was created offline. |

Show **Checking your file…** while verifying, **Creating your website…** for creating, **Ready to open** for ready, and the server's safe error for failed. A pending import lasts one hour. When there are no matches, the choices and matches fields are absent. Continue to owner setup. A first import preserves the shared ID. Legacy archives start a new identity. If a matching site exists, completing owner setup forks the website. Keep the existing optional saved-key screen confined to owner setup. Updates take no passwords.

For several matches, show a picker using the local site IDs to distinguish identical names. Say **Which copy do you want to update?** Open that local site first. If the current session is for a different site, submit the original file or link again there. Import IDs belong to the receiving workspace and principal. Never send a directory path or trust a shared ID as authorization.

## Desktop command

Pass one JSON line on stdin to `import-local`. Use `{"file":"<absolute ZIP path>"}` or `{"url":"https://example.org/share.zip"}`. Unmatched files retain the existing result `{"dir":"<new folder>","siteId":"L","name":"studio","warnings":[]}`. A match prints `{"status":"choose","importId":"I","matches":[{"siteId":"L","name":"Studio"}],"choices":["update","new"]}` and creates nothing. Submit `{"choice":"new","importId":"I"}` to reuse that verified stage. For update, open the chosen site and use the signed-in flow above. The desktop command cannot confirm publishing or Trash.

## Review the differences

POST `/site-imports/I/update/plan` with `{}`. A 200 preview makes no destination writes. POST `/site-imports/I/update` with `{}` after review to prepare the publishing bundle. A 201 stage repeats the preview and adds `{"bundleId":"B","expiresAt":"2027-01-02T12:00:00.000Z"}`. Staging saves the bundle and verified content-addressed media. It does not apply rows. Both routes require the existing import and publishing permissions, a browser session and the same origin.

```json
{
  "rows": [
    {"entityType":"page","entityId":"a","key":"page:a","label":"About","state":"conflict","reason":null},
    {"entityType":"post","entityId":"b","key":"post:b","label":null,"state":"removed","reason":null,
     "trash":{"tool":"trash_item","input":{"entityType":"post","entityId":"b"}}}
  ],
  "code":["plugins/gallery"],
  "lastRun":{"id":"R","phase":"failed","startedAt":"2027-01-01T11:00:00.000Z"}
}
```

| State | Wording | Behavior |
| --- | --- | --- |
| new | New in their copy | Create on approval. |
| unchanged | Already the same | No content write. |
| there | Changed in their copy | Update on approval. |
| here | Changed in my copy | Keep mine. The publishing report may call this a conflict. |
| conflict | Both copies changed or there's no shared version | Ask **Keep mine** or **Use theirs**. Include only explicit Use theirs keys in overwriteEntityKeys. |
| removed | Removed from their copy | Keep by default. Offer **Move to Trash** only when a trash action is present. |
| blocked | Can't update this item | Show the reason. Resolve and preview again. |

Use the label or fall back to the type and ID. Show the importer's edited or held-back code notices separately with **Code from this copy won't be installed**. This list is not a full comparison against installed packages. With no actionable rows, show **Your copy is up to date** and stop before staging. If a new preview differs, show the latest report before asking for confirmation.

For an explicitly selected removal, submit its exact tool and input through the existing human-confirmed tool flow. Never turn it into an overwrite key or issue a direct delete. Wait for the existing approval card. Declining leaves the item here. On approval, show **Moved to Trash** only after the delegate reports success. Some kinds have no Trash action. They remain here. There is no bulk deletion endpoint.

## Confirm, apply and recover

| Request | Example response |
| --- | --- |
| POST `/publish-content/import/plan` with `{"bundleId":"B","overwriteEntityKeys":["page:a"]}` | 200 `{"planId":"P","planHash":"H","details":{"refused":false,"rows":[{"entityType":"page","entityId":"a","outcome":"forced","writes":true}]}}` |
| POST `/publish-content/import/confirm` with `{"planId":"P","planHash":"H"}` after human confirmation | 200 `{"confirmationToken":"T"}` |
| POST `/publish-content/import/execute` with `{"bundleId":"B","overwriteEntityKeys":["page:a"],"confirmationToken":"T"}` | 200 `{"runId":"R","restorePointId":"S","changeSetIds":["C"]}` |
| GET `/publish-content/runs/R` | 200 `{"id":"R","phase":"applied","items":[],"report":{"rows":[]}}` |

Show the engine's final report. Created, applied and forced are planned writes. Unchanged, conflict and blocked are skips. Stop on a refused plan. Keep the same keys through execution. Changing choices requires a new plan. Say **Review changes**, **Apply updates**, then **Updating your copy…**. The publishing gateway rechecks permissions and the plan and captures a restore point. If a restore point is unavailable, respect the publishing refusal.

A run can be planned, applying, applied, failed or abandoned. Display the saved report and item states. Pending means waiting, content_applied means the change landed before bookkeeping finished, completed means finished, failed means check the reason. If the response is lost, preview again and check lastRun, the latest run by this operator on this copy. It is null before the first run. Verify its time and items before attributing it to a submission. Say **Some changes may already be saved. Review what's left before trying again.** Replan and confirm again. Never replay a confirmation token.

Display safe message or error text and the support ID if supplied. For busy or locked sites say **The website is busy. Try again shortly.** For a mismatch, open the correct site. For damaged archives, ask for a fresh export. For 403, ask a publisher to open the destination in a signed-in browser. For expired imports or missing bundles, submit the file again. For a stale plan, refresh the differences. For size or disk limits, reduce the archive or free space. Do not retry a failed write automatically.
