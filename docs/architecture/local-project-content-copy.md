# Copy content between local projects

An installation owner can copy selected pages and media from one running project into another. The destination opens the operation from Import & Export. The preview names both projects, lists the selected pages and standalone media, explains which assets are required by those pages, and shows conflicts before approval. The source remains intact.

## Pages and media

1. List eligible running projects from the desktop supervisor and exclude the current project by its stable identity. Resolve the selected source through the existing saved peer and handshake. A display name, arbitrary URL, or loopback address alone carries no authorization. If a project stops or changes identity, require a fresh preview.
2. Bind the local project picker to the shared Publish Content pull and staging flow. Build the export from stable item IDs and the existing reference closure. Include required media by digest and fetch only missing blobs. Show required media with its dependent page, and let owners select additional standalone media.
3. Stage in the destination and show create, unchanged, conflict, or unavailable for each item. Default to skipping conflicts. Offer the existing per-item overwrite choice. Bind approval to source identity, destination identity, selected records, and the destination versions in the preview. Recheck those values when applying.
4. Use the shared import transaction and blob verification. A missing or invalid required blob blocks its dependent page. Retry through the existing staging and import operation, reusing verified blobs. The final report identifies records applied, unchanged, skipped, and failed. Keep the staged preview available after a recoverable refusal.

Expose the action through the existing Publish Content plugin. Reuse the shared selection, peer transport, and import components. The desktop integration supplies its running-project inventory and the authenticated peer binding.

## Saved keys

Offer **Use a saved key** separately after the content operation. Reuse the installation owner's existing Shared Keys picker. It requires an interactive, principal-bound approval and returns only a credential reference. The destination may use the one approved credential. Keep credentials out of content manifests, media blobs, previews, run history, and assistant input. Retain the existing Shared Keys behavior and control of unsupported credential kinds in the shared credential service.

## Implementation and verification

- Start with two running projects on one installation. Cover empty selection, a page with shared media, standalone media, repeated copy, and identical titles in projects with distinct identities.
- Add conflict and abort cases with two authenticated sessions. Verify that a stale preview or changed peer refuses to apply, that overwrites require explicit selection, and that cancellation keeps both projects intact. Exercise interruption during blob fetch and verify retry yields one destination record per selected source record.
- Verify the credential action independently. Cover refusal for a non-owner, cancellation, an expired or unavailable source credential, and destination access to exactly one approved key. Inspect exported bundles and result payloads for credential absence.
