# Cookie consent: protect site owners from tracker claims (owner-approved 2026-12-09 ~10:35 AM PT)

Goal: a known tracker never runs before the visitor agrees, and theme JavaScript never breaks.
The design comes from the 12-09 consent debate (Opus, Codex gpt-6.2-sol, Gemini 4 Neon, Sonnet); the report is in
`ADS-memory/.local-artifacts/swarm-consensus/runs/2026-12-09-1750-consensus-report.md`. The owner approved it plus the 4 protection changes below.

## Rules
- **Runtime stays option 3.**
  - Only whole items declared as optional are held, by leaving them out of the page until consent.
  - First-party theme JS is never rewritten, reordered or blocked.
- **Default: auto-arm.**
  - Consent turns on by itself when a site has at least one held item: a form, a plugin-held script, a script declared with `consent`, a YouTube placeholder, or a known tracker.
  - A clean site gets no banner and no loader.
  - An explicit owner on/off choice always wins (`resolveSiteConsentActivation` `source: 'owner'`).
  - This reverses the 2026-11-02 OFF default, with the owner's approval.
- **Known trackers are held by default** (protection change 1).
  - A curated list of about 20–30 hosts, including Google Analytics/GTM, Meta Pixel, TikTok, LinkedIn Insight, Hotjar, Microsoft Clarity, FullStory, session replay and chat widgets with recording.
  - They are held even when the theme didn't declare them.
  - The owner can choose "Keep", and the card warns in plain words about US wiretap suits and EU/UK fines.
  - Owner decisions are stored as host→category entries in the `site_consent_revisions` payload and merged in `declarationEvidence`. They are never written into theme files.
- **Existing sites** (protection change 2):
  - Known trackers are held from the first release.
  - Everything else gets one release of report-only first.
- **Cookie list** (protection change 3): the privacy page gets a generated list of the cookies and trackers in use, built from the inventory.
- **Reject parity** (protection change 4): "Reject" is never hidden or smaller than "Accept". Settings and the theme CSS can't change this, and a test pins it.
- **Detection never blocks.**
  - It runs at theme import or update, plugin enable, the assistant's write tool, publish and export.
  - Each finding shows a card with "Ask visitors first" / "Remove" / "Keep".
  - Publish and export are never held.
  - A loopback network capture runs once per theme/plugin artifact hash, and at publish when a tag manager or script loader is found.
- **Assistant write tools** reject a raw external `<script>`/`<iframe>` at validation and point to the declared-script path.
- **Decision record** (per published revision): findings, host, vendor, tier, source, decision, who decided, time in PT, and whether the banner was on and why. Never visitor data.

## Order of work
1. **Fixes needed regardless of design:**
   - Preview switcher kills the banner site-wide (open-bugs 1123/1147, one `res.locals` flag with two meanings).
   - YouTube through the managed placeholder (271).
   - Boot with no policy yet: no banner and held items inert. Align `embedConsentOff`.
   - Retire hand-written `data-consent-category`.
2. **De-risk test (read-only), which settles Codex's objection that holding a tracker can break a theme relying on its globals:**
   - Render every bundled theme, the plugin catalog and about 10 imported third-party themes with all categories denied.
   - Assert no uncaught errors and no known-tracker request before consent.
   - Count how many existing sites would arm.
   - Any theme that breaks is a finding; fix it with a declared fallback, never by letting the tracker run.
3. **Jini (`@jini-ai/cookie-consent`):**
   - Auto-arm default.
   - Known-tracker list.
   - Host→category policy layer.
   - Cookie-list generator.
   - Reject-parity guard.
4. **Tovu:**
   - Detection at each write path.
   - Import, enable and publish cards.
   - Assistant tool validation.
   - Decision record. It uses a revision payload; if a schema change is needed, use an ADR-066 migration.
   - Existing-site rollout.

Every fix starts with a failing test. Opus reviews each Codex plan and diff before merge.

## Owner decisions, 2026-12-09 ~12:10 PM PT
- **Tracking tags pasted into theme HTML** (inline GTM, Meta Pixel, Hotjar, Clarity, TikTok, raw `<script src>`): hold the whole matching `<script>` element until consent. Its JS bytes are never changed; it runs after the consent click instead of at page load. The owner accepts this delay; it does not count as "reordering theme JS". This is job J8 in the review at `C-REVIEW.md`.
- **Owner switched the banner OFF, but the site has a known tracker:** the tracker stays paused. The owner sees a card in plain words: "Tracking is paused until you choose Keep or turn the banner on."
- **Review changes adopted** (Opus plan review):
  - Write a consent revision only when the owner makes a real Keep/Ask/Remove choice. Keep each publish's findings in the publish outcome.
  - Reject is made as prominent as Accept inside the existing CSS lock, with no shadow DOM; drop the `data-consent-only="opt-in"` marker from Reject.
  - Times show in the viewer's time zone.
  - Use 2–3 synthetic fixture themes.
  - Add `bat.bing.com` to the tracker list; `s.pinimg.com` and `c.bing.com` are shared hosts.
