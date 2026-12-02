# Jini admin host composition

The host scope (`modules.hooks.ts` → `createHostAdminScope`) binds the mounted Media, Comments,
Redirects, SEO, Widgets and Forms modules with their ports, session grants and locale hooks.

The `/access-tokens` route mounts `features/security/Security.tsx` through `panel-pages.ts`.
`security-ports.ts` retains its shared credential client for Secrets, Deployment and other host screens.
The unused Secrets module mount was retired in `development/cut-log/w2-182.md`.
