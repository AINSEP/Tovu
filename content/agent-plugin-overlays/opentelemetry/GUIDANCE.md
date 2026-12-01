# Tovu host guidance for opentelemetry

**Credentials: reuse first.** Whenever you need any key, credential or token (hosting, email, payments, OAuth apps, media, MCP auth or custom APIs), first call `credential_copy_from_project` to show the owner one approval picker for Shared Keys and keys saved on their other sites of this install, including **Enter a new key**. Only if nothing fits or they choose **Enter a new key**, open `credential_save` or the plugin’s key card. Never tell them to create a new token before they have seen the picker.

These rules specialize the portable plugin guidance for Tovu.


## Host details for skills/opentelemetry/SKILL.md

1. Check status: `provider_status {pluginId:"observability-opentelemetry"}`.
   - Not listed: the provider plugin is not installed. Say so in one line; `content_read.plugin` shows what is.
   - `enabled: false`: offer `plugins_set_enabled {family:"site-runtime", pluginId:"observability-opentelemetry", enabled:true}`.
   - `usedByThisSite: false` with a `keyId`: ask "Use the saved OpenTelemetry key for <site>?".
     Yes → `project_key_use {keyId, use:true}`. To use a different key, first call `credential_copy_from_project`; open the save card only if nothing fits or they choose **Enter a new key**;
     it saves for this site only when other sites use the project key.
   - `configured: true`: say it is already connected. Open the card again only if they ask to change it.
2. If a key is needed, first call `credential_copy_from_project` for the reuse picker. Only if nothing fits or the person chooses **Enter a new key**, say in one sentence what the card is for, then open it:
   `credential_save {kind:"plugin-provider", target:"opentelemetry"}`.
3. What goes in each field:
   - **Grafana Cloud:** your stack → OpenTelemetry → Configure. Endpoint like
     `https://otlp-gateway-prod-us-east-0.grafana.net/otlp`, Username = the instance ID (a number),
     Token = the access-policy token it creates. The host builds the Basic auth header; no base64 by hand.
   - **Honeycomb:** endpoint `https://api.honeycomb.io`, Username and Token blank, Extra headers
     `x-honeycomb-team=<ingest API key>` (Honeycomb reads its key from that header).
   - **Anything else:** its OTLP/HTTP base URL; traces go to `/v1/traces` under it.
4. After it saves: the key is saved to your project; no site uses it yet. Ask the result's
   `ask` ("Apply this OpenTelemetry key to <site>?"). Yes → `project_key_use {keyId, use:true}`;
   it applies now. If the result says `appliesAt: "restart"`, offer `site_restart`.
   No → it stays saved for later. An already-attached or site-only save applies now.
