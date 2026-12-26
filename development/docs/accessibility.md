# Accessibility regression baseline

Use this baseline when changing the admin shell, editors, dialogs, or media controls.

| Area | Expected behavior | Existing regression check |
| --- | --- | --- |
| Admin shell | The first Tab reveals a visible Skip to content link. Enter moves focus to the main region. | `settings-locale.journey.ts`, keyboard-only checks |
| Navigation | The active control has a visible focus indicator. Navigation and opening an editor work with the keyboard. | `settings-locale.journey.ts`, keyboard-only checks |
| Dialogs | A modal keeps focus inside while open. Escape dismisses a confirmation without applying it. | `settings-locale.journey.ts`, confirmation dialog |
| Editors | Status, body and template controls have accessible names in the active language. | `PageEditor.unit.test.tsx` and the editor status journey |
| Media | The file picker and alt text field have labels that do not depend on the placeholder. | `Media.unit.test.tsx`, upload toolbar checks |
| Locale and width | The saved language sets the document language and direction. The mobile drawer opens from the reading direction's start edge. | `use-admin-document-locale.unit.test.ts` and the Arabic mobile navigation journey |

Run the browser checks against a disposable site.

```sh
npm run e2e:journeys -- settings-locale.journey.ts --project=chromium --grep 'keyboard only|Arabic mobile navigation'
```

Run the form and media checks from the admin package.

```sh
cd apps/admin
npx --no-install vitest run src/features/pages/__tests__/PageEditor.unit.test.tsx src/features/media/__tests__/Media.unit.test.tsx
```

For a changed workflow, also try it with a screen reader and keyboard. Check the reading order, announcements for errors and progress, and where focus returns after a dialog closes. Repeat with browser zoom and at phone width. Assess contrast against the actual foreground and background in each supported theme.
