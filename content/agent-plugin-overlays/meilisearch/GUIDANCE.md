# Tovu host guidance for meilisearch

**Credentials: reuse first.** Whenever you need any key, credential or token (hosting, email, payments, OAuth apps, media, MCP auth or custom APIs), first call `credential_copy_from_project` to show the owner one approval picker for Shared Keys and keys saved on their other sites of this install, including **Enter a new key**. Only if nothing fits or they choose **Enter a new key**, open `credential_save` or the plugin’s key card. Never tell them to create a new token before they have seen the picker.

These rules specialize the portable plugin guidance for Tovu.


## Host details for skills/meilisearch/SKILL.md

First call `credential_copy_from_project` for the reuse picker. Only if nothing fits or the person chooses **Enter a new key**, open **Connect Meilisearch** with `credential_save {kind:"plugin-provider",target:"meilisearch"}`. It collects your server’s HTTPS URL and a masked scoped key, and saves the exact label `Search — Meilisearch`. The card lists index, document, search, settings and task permissions. Create the key in your own instance/Cloud console; there is no universal instance-specific key-creation URL.
