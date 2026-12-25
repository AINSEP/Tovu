# Vite static HTML example

Build the public guide as an HTML entry point so it works on static hosting with JavaScript disabled. In an existing site, keep the main entry and add the guide to the build inputs. For a standalone guide, the main entry can be omitted.

## HTML entry point

`guide/index.html`

```html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Filter water outdoors</title>
    <meta name="description" content="Choose a treatment method for drinking water outdoors.">
    <link rel="canonical" href="https://example.com/guide/">
    <script type="application/ld+json">
      {
        "@context": "https://schema.org",
        "@type": "WebPage",
        "url": "https://example.com/guide/",
        "name": "Filter water outdoors",
        "description": "Choose a treatment method for drinking water outdoors."
      }
    </script>
  </head>
  <body>
    <main>
      <article>
        <header>
          <h1>Filter water outdoors</h1>
          <p>Choose a treatment method for drinking water outdoors.</p>
        </header>
        <section aria-labelledby="treatment">
          <h2 id="treatment">Choose a treatment method</h2>
          <p>Follow public health guidance for the water source and treatment equipment you use.</p>
          <p><a href="https://www.cdc.gov/drinking-water/prevention/water-treatment-hiking-camping-traveling.html">CDC guidance for treating water while hiking and camping</a></p>
        </section>
      </article>
    </main>
  </body>
</html>
```

## Build inputs

Merge the input list into your existing Vite configuration. This example uses the Vite 8 configuration name.

`vite.config.mjs`

```js
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

export default defineConfig({
  build: {
    rolldownOptions: {
      input: {
        main: fileURLToPath(new URL("./index.html", import.meta.url)),
        guide: fileURLToPath(new URL("./guide/index.html", import.meta.url)),
      },
    },
  },
});
```

## Sitemap file

`public/sitemap.xml`

```xml
<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>https://example.com/guide/</loc></url>
</urlset>
```

Run `vite build` and check that the output includes `guide/index.html` and `sitemap.xml`. Configure the static host to serve directory index files and to return a 404 for missing guide URLs. When generating many guides, use the same filtered records to write the HTML and sitemap, and escape values for their HTML, XML, or JSON contexts.
