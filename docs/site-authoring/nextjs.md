# Next.js App Router example

Use these modules in an existing App Router project. Set `trailingSlash: true` in the project's Next.js config for the example URLs, or adjust all URLs to match your config. Set the document language in the existing root layout with `<html lang="en">`.

## Public page record

`app/guide-content.ts`

```ts
export const guide = {
  url: "https://example.com/guide/",
  title: "Filter water outdoors",
  description: "Choose a treatment method for drinking water outdoors.",
} as const;
```

When loading records from a CMS, apply the published and anonymous visibility rules before returning records to this renderer or sitemap.

## Server-rendered route

`app/guide/page.tsx`

```tsx
import type { Metadata } from "next";
import { guide } from "../guide-content";

export const metadata: Metadata = {
  title: guide.title,
  description: guide.description,
  alternates: { canonical: guide.url },
};

export default function GuidePage() {
  const pageData = {
    "@context": "https://schema.org",
    "@type": "WebPage",
    url: guide.url,
    name: guide.title,
    description: guide.description,
  };

  return (
    <main>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          // CMS titles and descriptions may contain characters that close a script element.
          __html: JSON.stringify(pageData).replace(/</g, "\\u003c"),
        }}
      />
      <article>
        <header>
          <h1>{guide.title}</h1>
          <p>{guide.description}</p>
        </header>
        <section aria-labelledby="treatment">
          <h2 id="treatment">Choose a treatment method</h2>
          <p>Follow public health guidance for the water source and treatment equipment you use.</p>
          <p><a href="https://www.cdc.gov/drinking-water/prevention/water-treatment-hiking-camping-traveling.html">CDC guidance for treating water while hiking and camping</a></p>
        </section>
      </article>
    </main>
  );
}
```

## Sitemap route

`app/sitemap.ts`

```ts
import type { MetadataRoute } from "next";
import { guide } from "./guide-content";

export default function sitemap(): MetadataRoute.Sitemap {
  return [{ url: guide.url }];
}
```

Next.js serves this route as `/sitemap.xml`. Build and start the site, then inspect the response body of `/guide/` before hydration and confirm the sitemap contains its canonical URL. If you use a CMS, also verify that an unpublished record is absent from the sitemap and inaccessible to an anonymous request.
