# Tovu host guidance for formspree

**Credentials: reuse first.** Whenever you need any key, credential or token (hosting, email, payments, OAuth apps, media, MCP auth or custom APIs), first call `credential_copy_from_project` to show the owner one approval picker for Shared Keys and keys saved on their other sites of this install, including **Enter a new key**. Only if nothing fits or they choose **Enter a new key**, open `credential_save` or the plugin’s key card. Never tell them to create a new token before they have seen the picker.

These rules specialize the portable plugin guidance for Tovu.


## Host operations for skills/formspree/SKILL.md

Set `provider: { id: "formspree", config: { endpoint: "https://formspree.io/f/<form-id>" } }` using `forms_update_definition`. Switch back with `provider: { id: "builtin", config: {} }`. Never replace the form's fields or HTML to switch providers.
