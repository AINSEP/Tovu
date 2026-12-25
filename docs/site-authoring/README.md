# Make site content readable from the initial HTML

Use the same public page records to generate the page, its canonical metadata, the sitemap, and the optional machine-readable index. The examples render one guide at `https://example.com/guide/`. Replace the example origin with your production origin and use one trailing-slash policy across redirects, links, canonicals, and indexes.

- [Next.js App Router](nextjs.md)
- [Vite with static HTML](vite.md)

## Content and discovery

1. Return a complete HTML document at each public URL. Put the visible title and canonical link in the initial response. Render the primary content in `main` and use one descriptive `h1` with nested `h2` and `h3` sections. Keep menus in `nav` and use ordinary anchor links from the rest of the site.
2. Start each section with the answer or the claim it supports. Link to sources where the claim is made, use descriptive link text, and give tables, figures, and images meaningful captions or alternatives. Define abbreviations on first use. Preserve section IDs if people or systems cite them.
3. Give each page a specific title and description. Point the canonical URL at the preferred public URL using an absolute URL. Use the same URL for the page's sitemap entry and structured data. Redirect alternate URLs consistently and serve an actual 404 for an unknown page.
4. Use structured data that describes the visible content. The examples use `WebPage`. If the page is an article, use accurate author and publication dates from the same record the reader sees.
5. Include only published, anonymously accessible, indexable canonical URLs in the sitemap. Apply the same filter to any optional `llms.txt` index. Membership and draft access belong in request authorization. A URL omitted from an index can still be requested directly.
6. Verify that a direct request returns the heading, prose, sources, canonical URL, and structured data before JavaScript runs. Check the sitemap and any optional index against the actual HTTP status and canonical URL for each listed page.

Other frameworks can use the static HTML example as a reference for a server-rendered route or a build-time prerenderer. Interactive enhancements can hydrate after the original HTML is available.

## Optional machine-readable index

Serve this as UTF-8 plain text at `/llms.txt` if you want a short navigation index for automated readers. Link to the same canonical pages and keep the descriptions faithful to their visible content.

```text
# Example documentation

## Guides

- [Filter water outdoors](https://example.com/guide/): Choose a treatment method for drinking water outdoors.
```

Use this index alongside ordinary links and the sitemap. The source pages hold the full text and citations.
