# Tovu host guidance for calendly

**Credentials: reuse first.** Whenever you need any key, credential or token (hosting, email, payments, OAuth apps, media, MCP auth or custom APIs), first call `credential_copy_from_project` to show the owner one approval picker for Shared Keys and keys saved on their other sites of this install, including **Enter a new key**. Only if nothing fits or they choose **Enter a new key**, open `credential_save` or the plugin’s key card. Never tell them to create a new token before they have seen the picker.

These rules specialize the portable plugin guidance for Tovu.

## Host details for skills/calendly/SKILL.md

Read the page with `pages_read_html`, then place this where the calendar belongs, using `pages_write_region` or `pages_write_html`:

```html
<div data-embed-config='{"type":"plugin","plugin":"jini/calendly","component":"booking-calendar","version":1,"props":{"url":"https://calendly.com/their-name/30min"}}'><a href="https://calendly.com/their-name/30min">Book a time</a></div>
```

The calendar never needs a sign-in. Only offer `agent_plugin_connect` if they want you to look up their event types or scheduled events through Calendly.
