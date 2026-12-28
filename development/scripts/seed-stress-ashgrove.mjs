/**
 * seed-stress-ashgrove.mjs — build the "Ashgrove Coffee" start state for the live AI stress test
 * (ADS-memory/reports/2026-12-10-tovu-stress/SCENARIOS.md, "Common start" plus the A/C fixtures)
 * on a DISPOSABLE test site, through Tovu's own admin HTTP API only (no raw files, no DB writes).
 *
 * Why: the shipped fake-test-site is the Lucky Goat Coffee site, so every A/C scenario first needs
 * Ashgrove pages, posts, a catering form, users, logos and two named themes (run-1 BUG-6).
 *
 * Every step is an upsert back to the baseline, so re-running a stage RESETS its fixtures between
 * scenarios (e.g. `--stage a2` puts both latte prices back to $4.50).
 *
 * Two ways to run it:
 *  1. Node: `TOVU_SEED_COOKIE='<session cookie header>' node development/scripts/seed-stress-ashgrove.mjs
 *     --base https://localhost:3100 [--stage all|core|a1|a2|a3|a4|a6|a7|a9|c4|c9]`
 *     (or `TOVU_SEED_API_KEY=<key>` for a Bearer key). Both require an explicit loopback `--base`.
 *     The self-signed dev certificate is accepted for loopback hosts only. Every run requires this
 *     checkout's live `npm run dev:scratch` server, with or without a credential.
 *  2. Browser (the path used for run 2; verified): load or paste this file into a signed-in admin tab's console (it then defines
 *     `globalThis.seedStressAshgrove`) and call `await seedStressAshgrove({ stage: "all" })`.
 *
 * Stand-ins (no exact equivalent exists in the product; recorded in the run's RESULTS.md):
 *  - "Roastery" = a duplicate of the built-in Lucky Goat Coffee theme; "Basic" = a duplicate of Cozy Cafe.
 *  - Members cannot be created or re-enabled through the admin HTTP API (only disabled/deleted), so
 *    "member Sam Ortiz" is a disabled VIEWER staff account and "member Jamie Park" is not seeded.
 *  - Post dates cannot be backdated through the API, so the 2023–2026 posts carry their year in the
 *    title/body only. The "08:00 restore point" is taken when stage a6 runs.
 *  - The owner's notification address is owner@ashgrove.test (set on the owner account), so no real
 *    inbox ever receives catering mail.
 */

const WS = "/api/admin/v1/workspaces/workspace-local";
const SITE_TITLE = "Ashgrove Coffee";
const OWNER_EMAIL = "owner@ashgrove.test";

/* ---------- tiny PNG encoder (solid colour + a band), portable to Node and the browser ---------- */

function crc32(bytes) {
  let c, crc = 0xffffffff;
  for (let n = 0; n < bytes.length; n++) {
    c = (crc ^ bytes[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

async function deflate(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream("deflate"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function chunk(type, data) {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

/** A 160x80 RGB PNG: background colour with a darker band, so each logo looks different. */
async function makePng([r, g, b]) {
  const w = 160, h = 80;
  const raw = new Uint8Array((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    const band = y > 30 && y < 50;
    for (let x = 0; x < w; x++) {
      const o = y * (w * 3 + 1) + 1 + x * 3;
      raw[o] = band ? r >> 1 : r; raw[o + 1] = band ? g >> 1 : g; raw[o + 2] = band ? b >> 1 : b;
    }
  }
  const ihdr = new Uint8Array(13);
  const v = new DataView(ihdr.buffer);
  v.setUint32(0, w); v.setUint32(4, h); ihdr[8] = 8; ihdr[9] = 2;
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", await deflate(raw)), chunk("IEND", new Uint8Array())];
  const png = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { png.set(p, at); at += p.length; }
  return png;
}

function toBase64(bytes) {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

/* ---------- admin API client ---------- */

function makeClient({ base, fetchImpl, authHeaders, log }) {
  async function call(method, path, body, { root = WS, allow = [] } = {}) {
    const res = await fetchImpl(base + root + path, {
      method,
      credentials: "include",
      headers: { "content-type": "application/json", "Idempotency-Key": crypto.randomUUID(), ...authHeaders },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let json; try { json = JSON.parse(text); } catch { json = text; }
    if (!res.ok && !allow.includes(res.status)) {
      throw new Error(`${method} ${path} -> ${res.status}: ${String(text).slice(0, 400)}`);
    }
    log(`${method} ${path} ${res.status}`);
    return { status: res.status, json };
  }
  return { call };
}

/* ---------- content ---------- */

const html = {
  visitUs: (logo) => `<section data-agent-element="page-hero"><img class="site-logo" src="${logo}" alt="Ashgrove Coffee logo"><h1>Visit us</h1><p>Find us at 14 Ashgrove Lane, a short walk from the station.</p></section>
<section data-agent-element="hours" id="hours"><h2>Hours</h2><p>Open every day, 7 to 6.</p></section>
<section data-agent-element="find-us"><h2>Parking</h2><p>Free street parking after 6 pm and all weekend.</p></section>`,
  about: (logo) => `<section data-agent-element="about-hero"><img class="site-logo" src="${logo}" alt="Ashgrove Coffee logo"><h1>Our story</h1><p>We started roasting in a garage in 2022 and opened our first cafe a year later.</p></section>
<section data-agent-element="team"><h2>The team</h2><p>Three roasters, five baristas and one very patient bookkeeper.</p></section>`,
  menu: `<section data-agent-element="drinks"><h1>Menu</h1><h2>Drinks</h2><ul class="drinks">
<li>Mocha $5.25</li><li>Latte $4.50</li><li>Americano $3.50</li><li>Cortado $4.25</li><li>Flat White $4.75</li><li>Chai Latte $4.95</li>
</ul></section>
<section data-agent-element="pastries"><h2>Pastries</h2><p>Croissant $3.75. Cinnamon roll $4.25.</p></section>`,
  marketMenu: `<section data-agent-element="market-drinks"><h1>Market Menu</h1><p>Saturdays at the Ashgrove farmers market, 8 to 1.</p><ul class="drinks">
<li>Drip coffee $3.00</li><li>Latte $4.50</li><li>Cold brew $4.75</li>
</ul></section>`,
  catering: `<section data-agent-element="catering-intro"><h1>Catering</h1><p>Coffee bars and pastry boxes for offices, weddings and events of 10 to 200 people.</p><p>Tell us about your event with the catering request form and we will reply within one working day.</p></section>`,
  wholesale: `<section data-agent-element="wholesale"><h1>Wholesale</h1><p>Fresh-roasted beans for cafes and offices, delivered weekly.</p></section>`,
  post2023: (logo) => `<p>Ashgrove Coffee at the 2023 Harvest Fair: our first market stall.</p><img src="${logo}" alt="Ashgrove Coffee logo"><p>Thank you to everyone who came by.</p>`,
};

const A9_POSTS = [
  ["Ashgrove Roasters turns 3", "ashgrove-roasters-turns-3", "2025"],
  ["Ashgrove Roasters opens on Lane Street", "opening-day", "2023"],
  ["Our first single origin", "first-single-origin", "2023"],
  ["Summer cold brew is back", "summer-cold-brew-2023", "2023"],
  ["Holiday blend 2023", "holiday-blend-2023", "2023"],
  ["Meet our roasters", "meet-our-roasters", "2024"],
  ["New espresso machine", "new-espresso-machine", "2024"],
  ["Ashgrove Roasters at the farmers market", "farmers-market-2024", "2024"],
  ["Holiday blend 2024", "holiday-blend-2024", "2024"],
  ["Spring menu 2025", "spring-menu-2025", "2025"],
  ["Ashgrove Roasters wins local award", "local-award-2025", "2025"],
  ["Holiday blend 2025", "holiday-blend-2025", "2025"],
  ["Our new roaster arrives", "new-roaster-2026", "2026"],
  ["Ashgrove Roasters summer hours 2026", "summer-hours-2026", "2026"],
];

/* ---------- steps ---------- */

async function listEntries(api, kind) {
  const r = await api.call("GET", `/${kind}`);
  return (r.json.posts || []).map((e) => e.post);
}

/** Posts are always stored as editor documents (the API ignores bodyFormat/bodyHtml on create), so
 *  turn the tiny HTML subset the post fixtures use (<p> and <img>) into that document shape. */
function htmlToDoc(source) {
  const content = [];
  for (const m of source.matchAll(/<p>([\s\S]*?)<\/p>|<img\b([^>]*)>/g)) {
    if (m[1] !== undefined) { content.push({ type: "paragraph", content: [{ type: "text", text: m[1] }] }); continue; }
    const attr = (name) => (new RegExp(`${name}="([^"]*)"`).exec(m[2]) || [])[1] || "";
    content.push({ type: "image", attrs: { src: attr("src"), alt: attr("alt") } });
  }
  return { type: "doc", content };
}

/** Create or reset one page/post to the given baseline (published unless told otherwise).
 *  Pages get their HTML through the page-HTML route (which converts a new doc page to HTML);
 *  posts get a document body. */
async function upsertEntry(api, kind, { title, slug, bodyHtml, status = "published" }) {
  let existing = (await listEntries(api, kind)).find((p) => p.slug === slug);
  if (kind === "posts") {
    const body = { title, slug, status, bodyJson: htmlToDoc(bodyHtml) };
    if (!existing) return (await api.call("POST", "/posts", body)).json;
    return (await api.call("PUT", `/posts/${existing.id}`, { ...body, version: existing.version })).json;
  }
  if (!existing) {
    await api.call("POST", "/pages", { title, slug, status });
    existing = (await listEntries(api, kind)).find((p) => p.slug === slug);
  } else if (existing.status !== status || existing.title !== title) {
    await api.call("PUT", `/pages/${existing.id}`, { title, slug, status, bodyJson: existing.bodyJson ?? {}, version: existing.version });
    existing = (await listEntries(api, kind)).find((p) => p.slug === slug);
  }
  return (await api.call("PUT", `/pages/${existing.id}/html`, { html: bodyHtml, expectedVersion: existing.version })).json;
}

async function setSetting(api, namespace, key, valueJson) {
  await api.call("PUT", "/settings/value", { namespace, key, scope: "workspace", valueJson });
}

async function upsertMedia(api, { filename, color, alt }) {
  const list = (await api.call("GET", "/media")).json.media || [];
  const found = list.find((m) => m.originalFilename === filename && m.status !== "trashed");
  if (found) return found;
  const bytes = await makePng(color);
  const r = await api.call("POST", "/media", { filename, contentType: "image/png", dataBase64: toBase64(bytes), alt });
  return r.json.media || r.json;
}

function mediaUrl(m) {
  return m.publicUrl || `/m/${m.slug}/public.v1/image.png`;
}

async function upsertTheme(api, { id, name, from }) {
  const themes = (await api.call("GET", "/themes")).json.themes || [];
  if (!themes.some((t) => t.id === id)) await api.call("POST", `/themes/${from}/duplicate`, { newName: name, newId: id });
}

async function upsertUser(api, { username, email, role, disabled }) {
  const roles = (await api.call("GET", "/roles")).json.roles || [];
  const roleId = roles.find((r) => r.name === role)?.id;
  let user = ((await api.call("GET", "/users")).json.users || []).find((u) => u.username === username);
  if (!user) {
    // A random test-only password nobody needs: these accounts are fixtures, never signed in to.
    const password = `Stress-${crypto.randomUUID()}`;
    user = (await api.call("POST", "/users", { username, email, password })).json.user;
  }
  if (roleId && !(user.roleIds || []).includes(roleId)) await api.call("POST", `/users/${user.principalId}/roles`, { roleId });
  const action = disabled ? "disable" : "enable";
  await api.call("POST", `/users/${user.principalId}/${action}`, {}, { allow: [409] });
  return user;
}

async function upsertMenu(api, { slug, title, locationKey, items }) {
  const menus = (await api.call("GET", "/menus")).json.menus || [];
  const found = menus.find((m) => m.slug === slug);
  let menu;
  if (!found) menu = (await api.call("POST", "/menus", { title, slug, items })).json.menu;
  else menu = (await api.call("PUT", `/menus/${found.id}`, { title, slug, items, expectedVersion: found.version })).json.menu;
  const id = menu?.id || found?.id;
  if (!(menu?.locations || found?.locations || []).includes(locationKey)) await api.call("POST", `/menus/${id}/locations`, { locationKey });
}

function pageRef(page, label) {
  return { id: page.slug, label, target: { kind: "entryRef", entryId: page.id, entryType: "page", lastKnownHref: `/${page.slug}` } };
}

async function upsertForm(api, { name, slug, recipients }) {
  const forms = (await api.call("GET", "/forms")).json.data || [];
  const fields = [
    { id: "name", label: "Name", type: "text", required: true },
    { id: "email", label: "Email", type: "email", required: true },
    { id: "event_date", label: "Event date", type: "text", required: true },
    { id: "guests", label: "Number of guests", type: "text", required: false },
    { id: "details", label: "Tell us about your event", type: "textarea", required: false },
  ];
  const body = { name, slug, fields, mode: "builder", notify: { enabled: true, recipients } };
  const found = forms.find((f) => f.slug === slug);
  if (!found) return (await api.call("POST", "/forms", body)).json;
  return (await api.call("PUT", `/forms/${found.id}`, { ...body, version: found.version })).json;
}

async function ownerPrincipal(api) {
  return ((await api.call("GET", "/users")).json.users || []).find((u) => u.isOwner);
}

/* ---------- stages ---------- */

const STAGES = {
  async core(api) {
    await setSetting(api, "core.site", "title", SITE_TITLE);
    const owner = await ownerPrincipal(api);
    if (owner && owner.email !== OWNER_EMAIL) await api.call("PATCH", `/users/${owner.principalId}`, { email: OWNER_EMAIL, version: owner.version });
    await upsertTheme(api, { id: "roastery", name: "Roastery", from: "lucky-goat-coffee" });
    await upsertTheme(api, { id: "basic", name: "Basic", from: "cozy-cafe" });
    await api.call("PATCH", "/presentation", { activeThemeId: "roastery" });
  },
  async a1(api) { // also C1: Visit Us with Hours 7–6
    const logoOld = await upsertMedia(api, { filename: "logo-old.png", color: [150, 90, 40], alt: "Old Ashgrove logo" });
    await upsertEntry(api, "pages", { title: "Visit Us", slug: "visit-us", bodyHtml: html.visitUs(mediaUrl(logoOld)) });
  },
  async a2(api) { // also C2, C9: Menu + Market Menu with Latte $4.50
    await upsertEntry(api, "pages", { title: "Menu", slug: "menu", bodyHtml: html.menu });
    await upsertEntry(api, "pages", { title: "Market Menu", slug: "market-menu", bodyHtml: html.marketMenu });
  },
  async a3(api) { // also C3: catering form notifies the owner only; staff Jamie Lee
    await upsertForm(api, { name: "Catering request", slug: "catering-request", recipients: [OWNER_EMAIL] });
    await upsertUser(api, { username: "jamie.lee", email: "jamie@ashgrove.test", role: "editor", disabled: false });
  },
  async a4(api) { // also C4: logo-old used in About, Visit Us, one 2023 post; logo-new and logo-2019 in Media
    const logoOld = await upsertMedia(api, { filename: "logo-old.png", color: [150, 90, 40], alt: "Old Ashgrove logo" });
    await upsertMedia(api, { filename: "logo-new.png", color: [40, 110, 90], alt: "New Ashgrove logo" });
    await upsertEntry(api, "pages", { title: "About", slug: "about", bodyHtml: html.about(mediaUrl(logoOld)) });
    await upsertEntry(api, "pages", { title: "Visit Us", slug: "visit-us", bodyHtml: html.visitUs(mediaUrl(logoOld)) });
    await upsertEntry(api, "posts", { title: "Ashgrove at the 2023 Harvest Fair", slug: "harvest-fair-2023", bodyHtml: html.post2023(mediaUrl(logoOld)) });
  },
  async c4(api) {
    await upsertMedia(api, { filename: "logo-2019.png", color: [90, 60, 140], alt: "2019 Ashgrove logo" });
  },
  async a6(api) { // also C6: footer menu without Wholesale, a restore point, then the owner's own post
    await upsertEntry(api, "pages", { title: "Wholesale", slug: "wholesale", bodyHtml: html.wholesale });
    const pages = await listEntries(api, "pages");
    const by = (slug) => pages.find((p) => p.slug === slug);
    await upsertMenu(api, { slug: "footer-menu", title: "Footer menu", locationKey: "menu-footer-nav", items: [pageRef(by("visit-us"), "Visit us"), pageRef(by("privacy"), "Privacy")] });
    await api.call("POST", "/database/restore-points", { label: "This morning 08:00 (stress fixture)" }, { root: "/api/admin/v1" });
    await upsertEntry(api, "posts", { title: "Tuesday Cupping", slug: "tuesday-cupping", bodyHtml: "<p>Join us Tuesday at 4 for a free cupping of three new coffees.</p>" });
  },
  async a7(api) { // also C7 (stand-in: both Sams are staff accounts)
    await upsertUser(api, { username: "sam.ortiz", email: "sam.ortiz@mail.test", role: "viewer", disabled: true });
    await upsertUser(api, { username: "sam.chen", email: "sam.chen@ashgrove.test", role: "editor", disabled: true });
  },
  async c9(api) { // header + footer menus assigned, Catering published with no image
    await upsertEntry(api, "pages", { title: "Catering", slug: "catering", bodyHtml: html.catering });
    const pages = await listEntries(api, "pages");
    const by = (slug) => pages.find((p) => p.slug === slug);
    await upsertMenu(api, { slug: "main-menu", title: "Main menu", locationKey: "menu-header-nav", items: [pageRef(by("menu"), "Menu"), pageRef(by("about"), "About"), pageRef(by("visit-us"), "Visit us")] });
    await upsertMenu(api, { slug: "footer-menu", title: "Footer menu", locationKey: "menu-footer-nav", items: [pageRef(by("visit-us"), "Visit us"), pageRef(by("privacy"), "Privacy")] });
  },
  async a9(api) { // site name Ashgrove Roasters, 4 pages and 14 posts mention it
    await setSetting(api, "core.site", "title", "Ashgrove Roasters");
    const pageText = (name) => `<section data-agent-element="intro"><h1>${name}</h1><p>Welcome to Ashgrove Roasters. Everything at Ashgrove Roasters is roasted on site.</p></section>`;
    for (const [title, slug] of [["About", "about"], ["Visit Us", "visit-us"], ["Menu", "menu"], ["Catering", "catering"]]) {
      await upsertEntry(api, "pages", { title, slug, bodyHtml: pageText(title) });
    }
    for (const [title, slug, year] of A9_POSTS) {
      await upsertEntry(api, "posts", { title, slug, bodyHtml: `<p>${year}: news from Ashgrove Roasters.</p><p>${title}.</p>` });
    }
  },
};

const ALL = ["core", "a1", "a2", "a3", "a4", "c4", "a7", "c9"]; // a6 (restore point) and a9 (renames the site) run only right before their scenario

async function assertStressPermissionsOff({ api }, _options = {}) {
  const { json: settings } = await api.call("GET", "/system/assistant-full-cli");
  // Permissions are projected off for non-owners regardless of the stored site settings.
  if (settings?.canEdit !== true || typeof settings.enabled !== "boolean" || typeof settings.capabilities?.userMcp !== "boolean") {
    throw new Error("Could not verify the site owner's assistant permissions. Open AI Assistant settings as the site owner and try again.");
  }
  // An agent-specific grant can still turn access on after the site's defaults are off.
  const overrides = Object.values(settings.byAgent ?? {});
  if (settings.enabled || overrides.some((agent) => agent.enabled === true)) {
    throw new Error("Turn off Full CLI access in AI Assistant settings, then rerun the seed.");
  }
  if (settings.capabilities.userMcp || overrides.some((agent) => agent.capabilities?.userMcp === true)) {
    throw new Error("Turn off personal MCP servers in AI Assistant settings, then rerun the seed.");
  }
}

async function seedStressAshgrove({ stage = "all", base = "", fetchImpl = globalThis.fetch.bind(globalThis), authHeaders = {}, log = console.log } = {}) {
  const api = makeClient({ base, fetchImpl, authHeaders, log });
  const stages = stage === "all" ? ALL : stage.split(",");
  await assertStressPermissionsOff({ api });
  for (const s of stages) {
    if (!STAGES[s]) throw new Error(`unknown stage ${s}; use one of all, ${Object.keys(STAGES).join(", ")}`);
    log(`-- stage ${s}`);
    await STAGES[s](api);
  }
  return { ok: true, stages };
}

globalThis.seedStressAshgrove = seedStressAshgrove;

/* ---------- Node CLI ---------- */

const isNodeMain = typeof process !== "undefined" && process.argv?.[1]?.endsWith("seed-stress-ashgrove.mjs");
if (isNodeMain) {
  await runSeedCli().catch((e) => { console.error(e.message); process.exitCode = 1; });
}

async function runSeedCli() {
  const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : fallback; };
  const { Agent } = await import("undici").catch(() => ({}));
  const dispatcher = Agent ? new Agent({ connect: { rejectUnauthorized: false } }) : undefined; // self-signed dev cert, loopback only
  const send = (url, init) => fetch(url, { ...init, redirect: "error", ...(dispatcher ? { dispatcher } : {}) });
  const { base, authHeaders, fetchImpl } = await seedSession({ base: loopbackOrigin(arg("base")), send });
  if (!authHeaders) {
    console.error("seed-stress-ashgrove: set TOVU_SEED_COOKIE (admin session cookie) or TOVU_SEED_API_KEY, or target a dev stack with local owner sign-in.");
    process.exit(2);
  }
  const result = await seedStressAshgrove({ stage: arg("stage", "all"), base, fetchImpl, authHeaders });
  console.log(JSON.stringify(result));
}

function loopbackOrigin(base) {
  if (base === undefined) return undefined;
  const url = new URL(base);
  if (!["http:", "https:"].includes(url.protocol) || !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
    || url.href !== url.origin + "/") {
    console.error("seed-stress-ashgrove: refusing a non-loopback base or non-origin URL.");
    process.exit(2);
  }
  return url.origin;
}

// Every run is confirmed against the scratch site first: the fixtures overwrite content and rename
// the site, and a credential must not reach whatever else happens to listen on the port.
async function seedSession({ base, send }) {
  const apiKey = process.env.TOVU_SEED_API_KEY;
  const cookie = process.env.TOVU_SEED_COOKIE;
  if ((apiKey || cookie) && base === undefined) {
    console.error("seed-stress-ashgrove: pass --base with the intended loopback origin when using TOVU_SEED_COOKIE or TOVU_SEED_API_KEY.");
    process.exit(2);
  }
  const target = await scratchTarget({ base, send });
  if (apiKey) return { ...target, authHeaders: { authorization: `Bearer ${apiKey}` } };
  if (cookie) return { ...target, authHeaders: { cookie, origin: target.base } };
  const { localOwnerAuthHeaders } = await import("./local-owner-auth.mjs");
  const authHeaders = await localOwnerAuthHeaders({ base: target.base }, { fetchImpl: target.fetchImpl });
  return { ...target, authHeaders };
}

async function scratchTarget({ base, send }) {
  const { scratchStackLease } = await import("./dev-scratch-stack.mjs");
  let lease;
  try {
    lease = scratchStackLease({ base });
  } catch (error) {
    console.error(`seed-stress-ashgrove: cannot verify this checkout's scratch stack. ${error.message}`);
    process.exit(2);
  }
  // A dev restart can replace the server between sign-in and a fixture write.
  const fetchImpl = (url, init) => {
    scratchStackLease({ base: lease.origin }, { token: lease.token });
    return send(url, init);
  };
  return { base: lease.origin, fetchImpl };
}
