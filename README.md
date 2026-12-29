# Tovu

Your website in one folder you own, with a built-in AI assistant that edits it for you.

<p align="center">
  <a href="https://tovu.dev"><img src=".github/readme/tovu-hero.webp" width="960" alt="Tovu in 30 seconds: write, edit and publish pages, ask the assistant to make changes, make images with AI, publish anywhere"></a>
  <br>
  <a href="https://tovu.dev">Watch the full video with sound on tovu.dev</a>
</p>

## See what it can do

<p align="center">
  <a href="https://tovu.dev/"><img src=".github/readme/tovu-capabilities.webp" width="960" alt="Four tasks typed into the admin chat: write and publish a post, build a contact page, make images and write an article, chart sales by month"></a>
</p>

## Download the app

No terminal needed. Download, open, and you land in your site's admin.

| Your computer | Download |
| --- | --- |
| Mac with Apple chip (M1 or newer) | [Tovu-mac-arm64.dmg](https://github.com/AINSEP/Tovu/releases/latest/download/Tovu-mac-arm64.dmg) |
| Mac with Intel chip | [Tovu-mac-x64.dmg](https://github.com/AINSEP/Tovu/releases/latest/download/Tovu-mac-x64.dmg) |
| Windows (64-bit) | [Tovu-windows-x64-setup.exe](https://github.com/AINSEP/Tovu/releases/latest/download/Tovu-windows-x64-setup.exe) |

All versions: [GitHub Releases](https://github.com/AINSEP/Tovu/releases/latest).

## What it does

- Pages, posts, media, menus and forms, with themes you can switch any time.
- Use Ask AI to describe a change in plain words. The assistant calls site tools to carry it out, with approval when required. Drag and drop images into the editor to add them while you write.
- Everything lives in one folder on your computer: copy it, back it up, move it.
- Publish to a live site or export a static site.

Guides: **[tovu.dev/docs](https://tovu.dev/docs)**

## Run from source

Needs [Node.js](https://nodejs.org) 24 or newer.

```
npm install
npm start
```

It prints the address your site is running on.

## For developers

- `apps/website` — the site and admin server
- `apps/admin` — the admin screens
- `apps/desktop` — the desktop app
- `packages/sdk` — the plugin SDK
- `sites/` — your sites' data (not source code)

Built on [Jini](https://github.com/AINSEP/Jini). `npm run dev` runs in watch mode; `npm run desktop` runs the desktop app from source.

Open the dev admin at the localhost URL printed by `npm run dev`. To preview the public site from another device, run `TOVU_HOST=0.0.0.0 npm run dev` and open your computer's LAN address on the printed port. Restart with the default bind to use the admin.

`npm run dev:scratch` starts a test stack on a disposable scratch site, on its own ports (3100 API, 5373 admin, 4419 agent daemon), without reading the repo `.env`. To seed it with the Ashgrove Coffee fixtures, start it as `TOVU_DEV_OWNER_SIGNIN=1 npm run dev:scratch` and run the printed `node development/scripts/seed-stress-ashgrove.mjs --base <printed URL>` command. The script acts only on a server that the scratch site's live record confirms; an in-memory fallback has no such record.

## License

Apache-2.0 (see [LICENSE](LICENSE)).
