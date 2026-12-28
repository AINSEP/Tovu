# Public media URLs

Which `/m/...` URL a visitor, a page or an exported site may use for a media asset, and
which one it may not. Companion to `INFO.md` (the media subsystem overview).

## The public URL of a picture

The canonical public URL for a raster image points to its **public rendition**.

```
/m/<id-or-slug>/public.v<version>/image.webp?v=<first-12-of-sha256>
```

- `<id-or-slug>` is the asset's current slug when it has a valid one, otherwise its id
  (`mediaUrlKey` in `@jini-ai/cms/media/site/public-path`). A retired slug keeps resolving.
- `public.v<version>` is the core `public` transform at its latest registered version
  (today `public.v1`, a WebP re-encode). Older versions are served only if already generated.
- The last segment (`image.webp`, or any `<name>.<ext>` an older page still carries) is
  cosmetic: the route never reads it. `?v=` is a cache-buster for replaced source bytes.
- The re-encode strips EXIF and GPS metadata. That is why this is the only public route for a
  picture.

Callers never build this string by hand. `resolveMediaPublicUrls`
(`features/media/tool-registrations.ts`) and `mediaPublicPath` produce it; the assistant tools
`media_*` return it as the asset's `url`.

## Older photo links

Older links using `/original`, `/original.<ext>` or the `original.vN` variant serve the public
rendition for a photo after the normal media access check. Static export writes recognized
photo links with the rendition’s extension so the host serves the correct media type.
The authenticated admin original endpoint remains available to operators with media access.

## Quick reference

| Asset kind | Public URL | `/original` |
|---|---|---|
| Raster image | `/m/<key>/public.v<n>/image.<ext>` | processed copy |
| Video, audio | `/m/<key>/original.<ext>` | served (Range supported) |
| SVG | `/m/<key>/original.svg` (sanitized) | served |
| Document | none (not public) | 404 |
