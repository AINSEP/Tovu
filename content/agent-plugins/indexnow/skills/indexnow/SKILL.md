---
name: indexnow
description: Prepare an IndexNow submission after public pages are first published or updated. Verify the canonical origin, current indexability, and key setup.
---

# Prepare a search-engine notification

1. Resolve the selected page changes and the canonical HTTPS origin of the live site. Use only changed URLs present in the live sitemap. Exclude drafts, scheduled pages, previews, members-only pages, and pages marked noindex. If the live sitemap is unavailable, identify that prerequisite and stop before creating a submission.
2. Ask for the existing IndexNow public verification key. Check that the verification file at the canonical HTTPS root serves the exact key as plain text. If the key file is missing or mismatched, report what needs setting up. Do not substitute a credential from another integration.
3. Call `p_indexnow__prepare_submission` with the canonical origin, key, and matching live URLs. The tool returns the POST endpoint and payload for review. Summarize which URLs it contains and report its status as prepared. A successful ping is a discovery notification. Search engines decide when to crawl or index a URL.
