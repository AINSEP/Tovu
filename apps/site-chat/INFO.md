# apps/site-chat — visitor chat (React + vanilla) on the public site

Host composition for the visitor chat widget. Jini owns the widget, conversation state, lazy
loader and the generic browser helpers; this app binds Tovu's product copy, mount id
(`tovu-site-assistant-root`), routes, storage key and diagnostics names. The visitor chat only
SHOWS the answering model — it never offers a model picker (owner 11-23).

## Files (`src/`)

| File | Role |
|---|---|
| `main.tsx` | Self-mounting React entry; mount id must match the server markup. |
| `SiteAssistantWidget.tsx`, `SiteAssistantWidget.hooks.ts` | React widget composition (pending `codex/visitor-chat-tovu`). |
| `SiteAssistantActivation.hooks.ts` | Dialog lifecycle, page language, loader activation, comparison agent control. |
| `SiteAssistantHeader.tsx`, `SiteAssistantHeader.hooks.ts` | Header slot adapter (OWNER-Q-4). |
| `SiteToolConfirmation.hooks.ts`, `tool-confirmation.ts`, `vanilla-tool-confirmation.ts` | Human-only tool confirmation (BX-13, pending Jini contract). |
| `site-assistant-transport.ts`, `site-assistant-errors.ts` | Visitor transport and error copy (pending `codex/visitor-chat-tovu`). |
| `site-assistant-diagnostics.ts`, `visitor-chat-probe.ts` | Opt-in, bounded visitor-wire evidence and a one-attempt cloud probe using the real transport. No prompt, answer, raw body, header or thrown-cause retention. |
| `site-assistant-model.ts` | Optional model-ID read from `/api/site-assistant/model`; the React header refreshes on open/reopen and cancels on close. Metadata failure leaves chat usable. Vanilla metadata display still needs a Jini header seam. |
| `session-store.ts` | Visitor transcript persistence (key, 50-message / 200 KB caps, message allowlist, comparison key suffix), bound onto Jini `createBrowserSessionStore` (BX-4/5). Legacy over-cap envelopes still rehydrate; new writes stay capped. |
| `site-chat-comparison.ts` | Comparison-frame variant reader plus the product event/message names. |
| `site-chat-i18n.ts` | Visitor copy dictionary. |
| `visitor-page-control.ts`, `visitor-site-path.ts` | Visitor page actions; strict visitor path grammar. |
| `vanilla-host.ts`, `vanilla-entry.ts`, `loader-host.ts`, `loader-entry.ts` | Vanilla widget composition and lazy-loader build entries. |
| `jini-kits.ts`, `jini-surfaces.ts`, `remixicon-override.ts`, `vite-env.d.ts` | Host kit/surface composition, icon stylesheet URL, Vite types. |

Build: `vite.config.ts`, `vite.lazy.config.ts`, `vite.vanilla.config.ts`, `vite-public-guard.ts`
(keeps `apps/admin` out of the public bundle, ADR-054); `scripts/` holds bundle checks.

## Wiring

- **Embed send bridge** — `@jini-ai/chat/browser/embed-send-bridge`. `vanilla-host.ts` calls
  `installEmbedSendBridge({ root, send, enabled, requestEventName, readyMessageType }, { busyMessage })`
  and `SiteAssistantActivation.hooks.ts` passes `createEmbedSendAgentControl({ root, enabled,
  invocationId, requestEventName, readyMessageType }, { busyMessage, unmountedMessage })` to
  `ChatPane`. Tovu injects `enabled` (`isSiteChatComparisonRoot`), the names
  (`SITE_CHAT_COMPARISON_NAMES`) and copy (`SITE_CHAT_COMPARISON_COPY`); ordinary visitors get no listener.
- **Visitor paths** — `@jini-ai/core/contracts/server/verified-origin` `checkSiteRelativeTarget`
  with reserved segments `admin`/`api`, applied to the raw and fully decoded path; the strict
  no-query/fragment grammar stays in `visitor-site-path.ts`.
- **Dialog lifecycle** — `@jini-ai/chat/react/embed` `useEmbedChatDialog`; lazy loader —
  `@jini-ai/chat/browser/lazy-loader` `installLazyChatLoader`.
- **Visitor transcript** — `@jini-ai/chat/browser/session-store` `createBrowserSessionStore`.
  `session-store.ts` injects `storage` (the `sessionStorage` wrapper that adds the comparison key
  suffix), `transcriptKey`, the 50-message / 200 KB caps, `validateMessage` (message allowlist),
  `overCapReads: "read"` (keeps reading envelopes stored before reads were capped) and an
  `onFailure` that rethrows only `serialize` failures (circular data always threw here); load,
  decode, save and clear failures stay silent.
- **Live page-tool delivery** — Jini's exported AG-UI reducer allowlists `tovu.page_action` with
  a 96,000-character argument cap. `site-assistant-transport.ts` binds the decoded server envelope
  to the authorized page bridge, keeping logical-run pinning and invocation deduplication across
  approval resumes. Interrupt/EOF clears partial tool arguments; final settlement ends delivery.
  T44's `createAgUiBrowserDelivery` factory exists in Jini source but is absent from the locked
  `@jini-ai/chat@0.7.3-next.4` release. Switch to it after publication and lockfile adoption; keep
  these same transport contracts. Tovu owns approval retry, cancellation identity and authorization.

## Visitor failure capture (cloud/manual only)

From `apps/site-chat`, with the normal dependencies available:

```sh
node --import tsx scripts/probe-visitor-chat.ts https://your-site.example > visitor-evidence.json
```

This sends **one real visitor turn** using the default diagnostic prompt, "List the latest posts
on this site." Set `TOVU_CHAT_PROBE_PROMPT` to reproduce a particular question. It never retries,
attaches a browser page, reads a stored transcript or sends admin credentials. Ctrl+C aborts the
turn and writes its stopped report. Exit codes: 0 completed reply, 1 failed/empty/timed-out/stopped
turn, 2 invalid invocation or failure to start. An Ask approval is never automatically answered;
its existing deadline still applies. This Node probe does not reproduce browser cookies, layout,
page actions, proxy conditions specific to a browser, or a visitor's existing conversation.

Save the first report **before retrying**. It contains the logical run/thread/turn IDs, up to eight
request run IDs (including approval resumes), latest HTTP status, received chunk count, accepted
reply character count, total validated event count and the last 24 event kinds. `finishReason`
retains only the known visitor terminal reasons; unknown strings become `other`. `errorId`, when
present, joins the existing server incident's `errorId` in the `site_assistant.chat` reporter.
A transport/network interruption may have no server incident at all. `failure` distinguishes HTTP
refusal, network failure, stream validation/read failure, missing terminal and server RUN_ERROR;
`outcome` separately records no-reply, timeout and Stop. A protocol success with `max_tool_turns`
is recorded as such; this diagnostic does not change terminal/retry policy.

For a browser harness, inject `onDiagnostic` into `createSiteAssistantTransport` and keep each
snapshot before an explicit retry. The synchronous sink runs once before `onDone`; its exceptions
are isolated from chat. Normal widget hosts do not install a sink, expose a global collector or
persist these reports. The probe module is absent from the widget entry graph. Jini remains the
only SSE parser and validator. Raw proxy bodies, frame payloads, provider error messages, prompts,
answers, tool arguments, headers and thrown causes are deliberately absent from report JSON;
inspect sensitive raw network evidence separately in the authorized browser/server session if the
summary is insufficient to diagnose the production failure.
