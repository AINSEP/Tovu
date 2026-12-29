# Governance, trust and provenance

Enable plugins by default and preserve an operator’s explicit on or off choice across updates. Treat enablement, package identity, package integrity and the authority to act as separate facts. An enabled plugin runs under the permissions of the current workspace and actor.

## Record the origin

- For a plugin revision, retain the installed identifier, declared version, installation source, installer and package digest where available. Attribute the display name and publisher to the manifest. Treat publisher identity as unverified unless a trusted source independently establishes it. A digest identifies the bytes that were checked.
- An update must retain the installation source and link the previous and new revisions. Treat a change of source or verified identity as a new installation decision. Preserve any earlier revision’s provenance. Show when a source or version is unknown.
- For published content, retain the actor who applied the revision and any available source bundle or revision reference. Keep the displayed author separate from the actor. Actor classes for audit records are human, assistant and automation. Imported authorship and an assistant’s use of source material require separate attribution.

## Authorize and review changes

- Check workspace and actor permissions at the write boundary. For approved operations, bind approval to the target and revision that the review describes. If either changes before execution, ask for fresh approval.
- Every assistant deletion needs a visible approval card that identifies the target and the recovery options. Keep recovery actions subject to the same workspace and actor checks as the original action.
- Keep site-specific decisions at the host binding. Reuse the shared package lifecycle, revision store and approval machinery for enforcement. Document missing evidence as unknown until the shared system can record it.

## Review criteria

An operator reviewing a plugin update should be able to identify the installed and proposed revisions and their source. An operator investigating a published change should be able to distinguish who authored the content from who applied it and which revision was applied. Use package install and update records, content revision history, approval records and publish receipts as evidence. Keep credentials and raw approval tokens out of these records.
