import { readFileSync, writeFileSync } from "node:fs";
import { dump } from "js-yaml";
import { z } from "zod";
import {
  pageHtmlConversionParams,
  pageHtmlConversionResponse,
  pageHtmlConversionRoute,
} from "../../apps/website/src/server/inbound/admin-http/routes/pages/html-conversion.js";

const fragment = new URL("../../openapi/023-page-html-conversion.yaml", import.meta.url);
const { path, method } = pageHtmlConversionRoute;
const parameters = Object.entries(pageHtmlConversionParams.shape).map(([name, schema]) => ({
  name,
  in: "path",
  required: true,
  schema: z.toJSONSchema(schema),
}));

const spec = {
  openapi: "3.1.0",
  info: { title: "Page HTML conversion", version: "1" },
  components: { securitySchemes: { adminBearer: { type: "http", scheme: "bearer" } } },
  security: [{ adminBearer: [] }],
  paths: {
    [path.replace(/:([A-Za-z_][A-Za-z0-9_]*)/g, "{$1}")]: {
      [method]: {
        operationId: "read_page_html_conversion",
        summary: "Read a document page as HTML without saving it",
        parameters,
        responses: {
          200: {
            description: "Converted HTML and the page version at the time of the read.",
            content: { "application/json": { schema: z.toJSONSchema(pageHtmlConversionResponse) } },
          },
          400: { description: "Invalid route parameters." },
          401: { description: "Authentication required." },
          403: { description: "HTML editing permission required." },
          404: { description: "Workspace or page unavailable." },
          409: { description: "The page is already stored as HTML." },
          422: { description: "The document could not be converted." },
          429: { description: "Request quota exceeded." },
          500: { description: "Internal error." },
        },
      },
    },
  },
};

const content = "# Generated from the page HTML conversion route.\n" + dump(spec, { lineWidth: -1 });
// CI checks the committed artifact without writing to the checkout.
if (process.argv.includes("--check")) {
  // Compare bytes so schema and route changes cannot silently leave an outdated fragment.
  if (readFileSync(fragment, "utf8") !== content) throw new Error("Regenerate the page HTML conversion contract.");
} else {
  writeFileSync(fragment, content);
}
