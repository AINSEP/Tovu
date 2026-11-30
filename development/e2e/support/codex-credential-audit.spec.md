# T07 round 3: Codex credential evidence

The existing Supabase static-token journey must select Claude or Codex and verify the actual
run agent. Its exact-byte leak audit must scan the selected CLI's home after the owned server
process tree stops, before removing any owned transcript. OAuth consent remains a live-account
acceptance task; this slice does not substitute a fake consent server for Supabase.

Reuse the existing browser/network/SQLite/archive scanner and worker finalizer. Add a Tovu-only
filesystem evidence owner for Codex `sessions` and `archived_sessions`; no product runtime or Jini
API changes. Snapshot existing files, inode identities, digests and session IDs before model use.
An owned rollout must be fresh, have `session_meta` identifying the exact disposable-site cwd,
and have a matching UUID filename. Never recursively delete shared Codex directories or modify
shared authentication, indexes or logs. Refuse linked session paths and changed cleanup targets.

Contract tests use real temporary directories and native filesystem operations. They must cover
active/archived sessions, preexisting/moved/copied/unrelated files, missing evidence, ambiguous
metadata, symbolic links, replacements, leak failure cleanup and redacted diagnostics. Inspection
must happen even when ownership discovery fails, and cleanup must still attempt every verified
owned transcript after an inspection failure. No local test/build/typecheck execution is allowed.

Protocol reference: [OpenAI SessionMeta](https://github.com/openai/codex/blob/main/codex-rs/protocol/src/protocol.rs)
defines the persisted session ID and cwd; installed CLI compatibility remains a cloud check.
