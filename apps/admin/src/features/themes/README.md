# features/themes

Site theme management and the theme file explorer. `../../panels.tsx` mounts the theme list at
`/admin/themes` with a Themes sidebar entry, and the explorer at
`/admin/themes/explore?theme=<id>`. `/admin/appearance` is a legacy alias for the list with no
sidebar entry. Both list routes accept `?tab=`; the explorer accepts `?page=` and `?file=`
(`file` takes priority). Admin interface styling belongs to the separate `/admin/admin-ui` panel.

| file | what it is |
|---|---|
| `index.ts` | Exports `Themes` and `ThemeExplore` for the panel mounts. |
| `Themes.tsx` | Theme cards, tier tabs, activation, rescan, duplication, Trash and publishing controls. |
| `ThemeExplore.tsx`, `ThemeExplore.hooks.tsx` | File explorer/editor and preview, including fullscreen dialog state. |
| `HeldBackThemes.tsx` | Import refusal notices and restore controls, with the chosen-theme warning. |
| `hooks/` | Injected controller ports, live API bindings, in-memory fakes and controller hooks. |
| `api/` | Feature HTTP calls and response types; Trash calls bind the Trash feature API. |
| `rules.ts`, `theme-card-menu.ts` | Theme grouping, status and action rules. |
| `themes-i18n.ts` | Feature translation dictionary, passed through the wired hooks. |

## Dependencies and verification

Controllers follow the `useX(dependencies)` / `useWiredX()` convention documented in
`development/docs/architecture/wired-hooks-convention.md` at the repository root. Components
accept hook props so tests can inject controllers; hook tests can use the in-memory ports in
`hooks/themes-dependencies.hooks.ts` and `hooks/theme-explore-dependencies.hooks.ts`.

`__tests__/Themes.unit.test.tsx` covers list rendering, activation, tabs, rescan and previews;
`__tests__/ThemeExplore.unit.test.tsx` covers the explorer UI. Dedicated neighboring suites cover
controller ports, duplication, deletion, held-back themes, localization and preview refresh.
These are Vitest/Testing Library tests. Native dialog, iframe and visual behavior still need a
browser check when changed; test-file presence alone is not evidence that a suite passed.
