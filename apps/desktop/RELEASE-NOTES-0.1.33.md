# Tovu Desktop 0.1.33

## Improved

- The site assistant streams through the shared Jini AG-UI adapter. Open chat tabs keep working, and an empty reply still asks you to send your message again.
- The desktop chat host now comes from the shared Jini runtime. It stays off unless `TOVU_DESKTOP_EMBEDDED_CHAT=1` is set; the site assistant is unchanged.

## Fixed

- Desktop chat history is never overwritten when its file can't be read.
- Only the main window can use desktop chat, and one window can't take over another's live reply.
- A failed chat start or shutdown no longer leaves a run or its access key alive.
