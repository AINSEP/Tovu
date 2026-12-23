# How Tovu works

The public page `/how-tovu-works` is built from this file. If you change one, change the other.

Tovu is a content platform you run yourself. A site's content, media and themes belong to you and
sit on your own machine until you publish them.

## The four parts

- **Your site** is what visitors see: pages and posts, shown through a theme.
- **The admin** is where you run the site, at `/admin`: Pages, Posts, Media, Menus, Themes,
  Settings and the rest.
- **The assistant** is a chat inside the admin. It does the same work you can do there.
- **The desktop app** (Mac and Windows) starts a local server for each site you open and shows its
  admin in a window.

One server process serves both the site and its admin. Without the desktop app, you start that
server yourself (`npm start` from the source code).

## Where your content and files live

Each site has its own folder.

| In the folder | What it holds |
| --- | --- |
| `content.db` | Pages, posts, menus, forms and settings, in a database |
| `chat.db` | Your assistant chat history, kept apart from your content |
| `uploads/` | Your media files |
| `themes/` | This site's own copy of each theme, safe to edit |
| `plugins/`, `agent-plugins/`, `skills/` | What you have installed |
| `out/` | Export and publish output. Tovu can build it again |

Some setups keep the databases outside the folder. To copy or back up a site, use
**Import & Export** or a backup rather than copying the folder while the site is running.

Upgrading Tovu does not overwrite your site folder. Deleted items go to **Trash**, where you can
restore them.

## How a request becomes a page

1. A visitor asks for an address. Your redirects are checked.
2. Tovu finds what belongs there:
   - `/` shows your page saved at `/`. Without one, it shows the theme's home page.
   - Any other address can be a published page or post, or a page file that comes with the theme that you have
     published.
     If both exist, your content wins unless you chose otherwise.
3. The page or post goes into a template from the active theme: the one you picked, or the theme's
   default.
4. Tovu fills in the shared header and footer, menus, embedded widgets and media, and the search
   and social tags.
5. The visitor gets the finished page.

See [How themes work](/how-themes-work) for templates and markers.

## The assistant: what it does and when it asks

Connect it to an AI agent installed on your computer, or to a provider with your own API key. See
[Connect the assistant](/connect-the-assistant).

You ask in plain words. The assistant picks named actions, such as creating a page or uploading
media, and each one shows in the chat as it runs.

| It does this without asking | It asks you first |
| --- | --- |
| Read your content and settings | Delete something for good |
| Create and edit content | Publish, send or deploy something |
| Move things to Trash | Restore over data you already have |
| | Turn on a plugin, or change what the assistant may do or which AI service it uses |

If you want it to delete some things for good without asking, you can allow that yourself. Only you
can, and it warns you first.

A separate chat for your visitors is optional. It has its own, much smaller set of actions.

## Publishing

Your work stays on your machine until you publish it. Ways to publish:

- **Static export:** build plain web files and send them to a static host such as GitHub Pages,
  Vercel, Netlify, Cloudflare Pages or S3-compatible storage. Set this up in **Deployment**.
- **Publish Content:** send pages and posts straight to another Tovu site, such as your own
  server. You see a plan and any conflicts first.

## Go further

- [How themes work](/how-themes-work) and [Create a theme](/create-a-theme)
- [How plugins work](/how-plugins-work) and the [Plugin API](/plugin-api)
