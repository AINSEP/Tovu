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
- Ask the assistant to write a page, restyle the site or make images, in plain words.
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

### Local chat messages

Run `jini-mcp mailbox install` with Claude Code and Codex on PATH, then restart both CLIs.
Send a message in a local CLI chat as the site owner. In either terminal, use `list_peers` to
find the chat, `send_message` to write to it and `check_inbox` to read the delivery notice.

Jini saves incoming messages in the conversation and passes them to the agent on your next
turn. Peer text grants no permissions. The mailbox sends a delivery notice automatically.
Only Claude's native peer channel can answer immediately with tools disabled.

**Always on** is on by default for local owner chats. To disconnect a chat, turn it off in
**Chat settings → Agent permissions**. Hosted sites lock it off. To disable it locally for
all chats, start Tovu with `TOVU_LIVE_CHATS=0` or `TOVU_WARM_CLAUDE=0`. Any process running
under the same operating system account can list and message local chats.

## License

Apache-2.0 (see [LICENSE](LICENSE)).
