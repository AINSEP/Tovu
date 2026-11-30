## Theme screenshot QA

For theme-from-reference work, the screenshot loop is a release gate. Capture the actual authored
theme at 360, 390, 768, 1024, 1280 and 1440px viewport widths, including full-page views and close
views of every hero and section headline. Inspect the final saved version after fonts and images
load. A desktop and phone screenshot alone does not establish a pass at the widths between them.
Save requested site work using the site’s tools. Preview a draft by entry ID.
A public-route screenshot checks only the page served at that address.
The presets are desktop 1280px, tablet 768px and mobile 375px.
Discover `web_screenshot_page` with `search_tools`
and `describe_tool`: it offers three named presets, `desktop`, `tablet` and `mobile`, and cannot
request arbitrary widths. Capture all three supported presets. Read the returned `viewportSize`
width and height for the CSS viewport; the encoded image's `width` and `height` can differ from
the viewport because of scaling, tiling or full-page capture. Report `savedFiles`, warnings,
`truncated`, blocked requests and any capture/load failure alongside the actual target. Recheck
after fonts and images load; a successful capture alone does not prove they loaded correctly.

The six widths above remain the desired QA gate. With only this tool, 360, 390, 1024 and 1440px
remain unverified. Use a separately discovered, authorized browser capability that actually supports
those widths, or list them as remaining checks. Never invent a numeric viewport, width or height
argument for `web_screenshot_page`. Never report PASS while a required width remains unverified.

## Choose the actual target

- For an inactive theme copy, pass its `themeId` with `sitePath` to `web_screenshot_page` until
  activation is authorized. This uses the route's current public content. A public-route screenshot
  cannot prove the appearance of a saved draft, even if the address matches the draft's slug.
- For a saved draft, call `content_post_preview` by entry ID, with no themeId or viewport argument.
  It renders through the active theme. Inspect that returned preview in an available browser flow;
  report responsive draft checks as unverified if that flow cannot set the required widths.
- `admin.capture_screenshot` shows the operator's current tab, including its unsaved UI state.
  It cannot select an arbitrary saved draft or inactive theme. Browser actions require a bound
  frontend session and may be absent in BYOK. Loading design guidance grants no browser authority.
- Do not activate a theme, publish a draft, enable a plugin or widen a grant just for QA. Preserve
  the requested draft/preview state and report unavailable tools or denied checks in plain words.

Run these route examples separately; screenshot batches lose the image evidence. Replace
`reference-copy` with the installed inactive copy's id and `/about` with the actual public route.

```json
{"toolId":"web_screenshot_page","input":{"sitePath":"/about","themeId":"reference-copy","viewport":"desktop","fullPage":true}}
```

```json
{"toolId":"web_screenshot_page","input":{"sitePath":"/about","themeId":"reference-copy","viewport":"tablet","fullPage":true}}
```

```json
{"toolId":"web_screenshot_page","input":{"sitePath":"/about","themeId":"reference-copy","viewport":"mobile","fullPage":true}}
```

For a saved draft, use its entry ID instead of the public route:

```json
{"toolId":"content_post_preview","input":{"id":"draft-page"}}
```

## Inspect every capture

- FAIL on clipped text or horizontal overflow at any checked width, including a headline clipped
  inside its own section even when the page itself has no horizontal scrollbar. Read every heading
  through its last character and check both section edges. When inspection tools expose geometry,
  compare document scrollWidth with clientWidth and check text bounds against the container bounds;
  a clean document width alone cannot prove text is visible inside an overflow-clipped ancestor.
- FAIL on large dead gaps: any unexplained blank space of 160px or more beneath a hero headline or
  between content blocks. Compare the visible text and the next meaningful element, not just the
  outer section boxes. Remove spacer blocks and inflated padding, margins, line-height or min-height
  that create empty space. Use the reference's proportions to check smaller gaps too.
- Scale display type to the available container with clamp(). For example, put
  `container-type: inline-size` on the heading's parent and use
  `font-size: clamp(2rem, 8cqi, 7rem)` on the heading. Tune all three bounds for the actual font,
  wording and container; this example does not guarantee fit. Allow wrapping and reduce the minimum
  size or adjust line breaks when needed. Check section headlines as carefully as the hero.
- Never mask a failing headline with `overflow: hidden`, `clip`, ellipsis or offscreen positioning.
  Keep every word readable and adjust type, wrapping and spacing together.
- After any failure, fix the layout and repeat the captures at the same widths before claiming
  completion. Report the checked widths and remaining failures. If screenshot or inspection tools
  are unavailable, say the layout is unverified and do not report PASS.
