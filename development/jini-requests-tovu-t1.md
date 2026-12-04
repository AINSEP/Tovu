# Jini request from Tovu T1

Expose the Git JSON baseline reader from Jini's development tooling so both repos can share the commit verification and `git show` logic. Let callers supply the zero-SHA fallback ref and require the baseline file to exist. Tovu uses its default branch as the fallback and fails when the committed baseline is missing.

T1 uses the local adapter specified in the approved plan and can ship with the current Jini packages.
