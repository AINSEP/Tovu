import "../../../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import { resolveStorefrontProducts } from "@jini-ai/cms/public-http/routes/site/products";
import { createCommerceSiteTestApp as createApp } from "./commerce-site-app.js";
import { registerProductRoutes, type CommerceSiteAdapterDeps } from "../products.js";
import express, { type IRouter } from "express";
import { startTestServer } from "#src/server/__tests__/helpers/http-test-server";
import { portFake } from "#src/server/__tests__/helpers/port-fake";
import type { CommerceRuntime } from "#src/server/runtime/composition/commerce";
import type { CommerceSiteTestDeps } from "./commerce-site-app.js";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import type { SiteProduct } from "@jini-ai/cms/public-http/http/site/render-context";
type Product = SiteProduct & { version?: number };
type StoreApi = { listProducts(): Promise<Product[]>; findProduct(required: { idOrSlug: string }): Promise<Product | null> };

test("product failures reference the same redacted server incident", async (t) => {
  const logs: unknown[][] = [];
  t.mock.method(console, "error", (...args: unknown[]) => { logs.push(args); });
  const handlers = new Map<string, (req: unknown, res: unknown) => Promise<void>>();
  const app = { get: (route: string, handler: (req: unknown, res: unknown) => Promise<void>) => { handlers.set(route, handler); } } as unknown as IRouter;
  const fail = async (): Promise<never> => { throw new Error("boom tovu_ak_0123456789ab.SECRETSECRETSECRETSECRET"); };
  registerProductRoutes({ app, deps: { commerceCatalog: { listProducts: fail, findProduct: fail } } as unknown as CommerceSiteAdapterDeps });
  for (const [route, operation, message] of [
    ["/products", "products:catalog", "The product catalog could not be loaded"],
    ["/products/:id", "products:detail", "This product could not be loaded"],
  ] as const) {
    let status = 0; let body = "";
    const res = { locals: {}, status(code: number) { status = code; return res; }, type() { return res; }, send(value: string) { body = value; return res; } };
    const handler = handlers.get(route); assert.ok(handler, `${route} handler must be registered`);
    await handler({ params: { id: "item" } }, res);
    assert.equal(status, 500);
    assert.match(body, new RegExp(message));
    const match = /Reference: (ERR-(?:[0-9A-F]{4}-){3}[0-9A-F]{4})/.exec(body); assert.ok(match, `${route} must return an incident reference`);
    assert.doesNotMatch(body, /boom|SECRETSECRETSECRETSECRET/);
    const entry = logs.find(args => args[0] === `[${operation}]`);
    assert.ok(entry, `${operation} must log the incident`);
    const detail = entry[1] as { errorId: string; diagnostic: string };
    assert.equal(detail.errorId, match[1]);
    assert.match(detail.diagnostic, /boom/);
    assert.match(detail.diagnostic, /products\.route\.test\.ts/);
    assert.doesNotMatch(detail.diagnostic, /SECRETSECRETSECRETSECRET/);
  }
});
import { InMemoryPresentationSettingsRepo } from "#src/features/presentation/index";
import { createRouteDeps } from "#src/server/runtime/composition/app";

/**
 * @file Route-level coverage for `registerProductRoutes` — real HTTP requests against the
 * route (via `createApp`), with a fake StoreApi rather than a real plugin database. This file
 * proves the route renders plugin products and handles an absent or empty store; persistence
 * invariants belong to the store plugin's own tests.
 *
 * Deliberately does not touch `/api/admin/v1/auth/login` or anything else `packet-one-routes
 * .test.ts` exercises — that keeps this file isolated from that suite's unrelated, independently
 * observed flakiness under this session's heavy concurrent load.
 */

function fakeStore(required: { products: Product[] }, _optional: Record<string, never> = {}): StoreApi {
  return {
    listProducts: async () => required.products,
    findProduct: async ({ idOrSlug }) => required.products.find(product => product.id === idOrSlug) ?? required.products.find(product => product.slug === idOrSlug) ?? null,
  };
}

async function startServer(overrides: Partial<CommerceSiteTestDeps>) {
  const deps = { ...createRouteDeps(), ...overrides };
  const server = createServer(createApp(deps));
  server.listen(0);
  await once(server, "listening");
  const address = server.address() as AddressInfo;
  return { server, baseUrl: `http://127.0.0.1:${address.port}` };
}

test("GET /products renders a store-plugin product with its formatted price and compare-at price", async (t) => {
  const product: Product & { compareAtPrice: number } = {
    id: "prod-1", slug: "classic-boxy-tee", title: "Classic Boxy Tee",
    price: 3500, compareAtPrice: 4500, stock: 5, version: 1,
  };

  const theme = createRouteDeps().themes.find((theme) => theme.manifest.id === "fashion-modern");
  assert.ok(theme, "the compare-at fixture must use the shipped storefront template");
  const { server, baseUrl } = await startServer({
    themes: [theme],
    commerceCatalog: fakeStore({ products: [product] }),
  });
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));

  const res = await fetch(`${baseUrl}/products`);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /Classic Boxy Tee/);
  assert.match(html, /\$35\.00/);
  const card = /<li\b[^>]*class="product-card"[^>]*>([\s\S]*?)<\/li>/.exec(html);
  assert.ok(card, "the product must render a storefront card");
  assert.match(card[1], /Classic Boxy Tee/);
  assert.match(card[1], /class="product-card__price-current">\$35\.00<\/span>/);
  assert.match(card[1], /class="product-card__price-compare">\$45\.00<\/span>/);
});

test("GET /products/:id renders the single store-plugin product's detail route", async (t) => {
  const product: Product = {
    id: "prod-1", slug: "classic-boxy-tee", title: "Classic Boxy Tee",
    price: 3500, stock: 5, version: 1,
  };

  const { server, baseUrl } = await startServer({
    commerceCatalog: fakeStore({ products: [product] }),
  });
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));

  const res = await fetch(`${baseUrl}/products/prod-1`);
  assert.equal(res.status, 200);
  assert.match(await res.text(), /Classic Boxy Tee/);
});

function storeProduct(required: { id: string; title: string; slug: string }, optional: { compareAtPrice?: number } = {}): Product & { compareAtPrice?: number } {
  return { ...required, price: 3500, stock: 5, version: 1, ...optional };
}

// Readable-slugs S7: the grid links by slug, so the detail route must resolve that slug.
test("GET /products/:slug resolves a store-plugin product by its slug", async (t) => {
  const { server, baseUrl } = await startServer({
    commerceCatalog: fakeStore({ products: [storeProduct({ id: "prod-1", title: "Classic Boxy Tee", slug: "classic-boxy-tee" })] }),
  });
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));

  const res = await fetch(`${baseUrl}/products/classic-boxy-tee`);
  assert.equal(res.status, 200);
  assert.match(await res.text(), /Classic Boxy Tee/);
});

// Id first, then slug: a product whose slug spells another product's id must not shadow it.
test("GET /products/:id prefers an id match over another product's identical slug", async (t) => {
  const { server, baseUrl } = await startServer({
    commerceCatalog: fakeStore({ products: [
      storeProduct({ id: "prod-a", title: "Id Owner", slug: "id-owner" }),
      storeProduct({ id: "prod-b", title: "Slug Squatter", slug: "prod-a" }),
    ] }),
  });
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));

  const res = await fetch(`${baseUrl}/products/prod-a`);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /Id Owner/);
  assert.doesNotMatch(html, /Slug Squatter/);
});

test("GET /products renders the sample store plugin catalog", async (t) => {
  const { server, baseUrl } = await startServer({
    commerceCatalog: {
      listProducts: async () => [{ id: "store-prod-1", slug: "store-prod-1", title: "Sample Teacup", price: 2800, stock: 5, version: 0 }],
    },
  });
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));

  const res = await fetch(`${baseUrl}/products`);
  assert.equal(res.status, 200);
  assert.match(await res.text(), /Sample Teacup/);
});

test("GET /products renders an empty grid when no store plugin is wired (deps.commerceCatalog itself undefined)", async (t) => {
  const { server, baseUrl } = await startServer({
    commerceCatalog: undefined,
  });
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));

  // Exercises `resolveStorefrontProducts`'s `deps.commerceCatalog?.listProducts() ?? []` fallback on BOTH
  // its optional-chaining short-circuit (`deps.commerceCatalog` itself undefined, not just an empty catalog)
  // and the trailing `?? []` — every other test in this file that reaches this line supplies an
  // explicit `store`, so this specific combination was otherwise untested.
  const res = await fetch(`${baseUrl}/products`);
  assert.equal(res.status, 200, await res.clone().text());
  const html = await res.text();
  assert.match(html, /No products available yet\./);
  assert.match(html, /class="entry-list entry-list--products"/);
  assert.doesNotMatch(html, /href="\/products\/[^" ]+"/);
});

test("GET /products/:id returns 404 for an id that doesn't match any product", async (t) => {
  const { server, baseUrl } = await startServer({
    commerceCatalog: { listProducts: async () => [], },
  });
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));

  const res = await fetch(`${baseUrl}/products/does-not-exist`);
  assert.equal(res.status, 404);
  assert.match(await res.text(), /404/);
});

test("GET /products 500s with 'No themes installed' when resolveActiveTheme finds none", async (t) => {
  const { server, baseUrl } = await startServer({
    commerceCatalog: { listProducts: async () => [], },
    themes: [],
  });
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));

  const res = await fetch(`${baseUrl}/products`);
  assert.equal(res.status, 500);
  assert.match(await res.text(), /No themes installed/);
});

test("GET /products/:id 500s with 'No themes installed' when resolveActiveTheme finds none", async (t) => {
  const product: Product = {
    id: "prod-1", slug: "classic-boxy-tee", title: "Classic Boxy Tee",
    price: 3500, stock: 5, version: 1,
  };
  const { server, baseUrl } = await startServer({
    commerceCatalog: fakeStore({ products: [product] }),
    themes: [],
  });
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));

  const res = await fetch(`${baseUrl}/products/prod-1`);
  assert.equal(res.status, 500);
  assert.match(await res.text(), /No themes installed/);
});

test("GET /products 500s with a specific catalog error when an unexpected exception is thrown", async (t) => {
  const { server, baseUrl } = await startServer({
    commerceCatalog: {
      listProducts: async () => { throw new Error("boom"); },
    },
  });
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));

  const res = await fetch(`${baseUrl}/products`);
  assert.equal(res.status, 500);
  assert.match(await res.text(), /The product catalog could not be loaded/);
});

test("GET /products/:id 500s with a specific product error when an unexpected exception is thrown", async (t) => {
  const { server, baseUrl } = await startServer({
    commerceCatalog: {
      listProducts: async () => { throw new Error("boom"); },
      findProduct: async () => { throw new Error("boom"); },
    },
  });
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));

  const res = await fetch(`${baseUrl}/products/anything`);
  assert.equal(res.status, 500);
  assert.match(await res.text(), /This product could not be loaded/);
});

/** `/products/:id`'s `String(req.params.id ?? "")` is unreachable through any real HTTP request --
 *  `:id` is a required route segment, so Express's own router can never dispatch to this handler
 *  with it `undefined`. Reaching into the router stack and calling the registered handler directly
 *  with a hand-built `req` genuinely executes the fallback (same technique used for the other 4
 *  route files' identical `?? ""` param guards this session). */
interface ExpressHandlerLayer {
  route?: { path: string; stack: { handle: (req: unknown, res: unknown) => unknown }[] };
}
interface ExpressAppWithRouter {
  _router: { stack: ExpressHandlerLayer[] };
}

function extractHandler(app: ReturnType<typeof createApp>, path: string): (req: unknown, res: unknown) => unknown {
  const stack = (app as unknown as ExpressAppWithRouter)._router.stack;
  const layer = stack.find((l) => l.route?.path === path);
  if (!layer?.route) throw new Error(`route '${path}' was not found in the router stack`);
  return layer.route.stack[0].handle;
}

test("GET /products/:id -- `req.params.id ?? \"\"` fallback, forced via a direct handler call with id omitted -- still 404s (no product has an empty-string id), not a crash", async () => {
  const deps = { ...createRouteDeps(), commerceCatalog: fakeStore({ products: [] }) };
  const app = createApp(deps);
  const handler = extractHandler(app, "/products/:id");
  let statusCode: number | undefined;
  let body = "";
  const res = {
    status(code: number) {
      statusCode = code;
      return res;
    },
    type() {
      return res;
    },
    send(payload: string) {
      body = payload;
      return res;
    },
  };

  await handler({ params: {} }, res);

  assert.equal(statusCode, 404);
  assert.match(body, /404/);
});

/**
 * A workspace with no `presentation_settings` row is a real, documented state —
 * `@jini-ai/cms/presentation/site/active-theme-id`'s `resolveActiveThemeId` exists specifically to
 * degrade it to `""` rather than let `PresentationSettingsNotFoundError` escape, and `pages.ts`
 * has always routed through that helper.
 *
 * `products.ts` did not: both handlers called `getPresentationSettings` RAW, so the same missing row
 * that `GET /` absorbed threw here and landed in the catch as `<h1>Site error</h1>`. Two public
 * routes, two behaviours, one missing row.
 */
test("GET /products survives a workspace with no presentation_settings row, exactly as GET / already does", async (t) => {
  const { server, baseUrl } = await startServer({
    presentationRepo: new InMemoryPresentationSettingsRepo({}, { initialRows: [] }),
  });
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));

  const [products, home] = await Promise.all([fetch(`${baseUrl}/products`), fetch(`${baseUrl}/`)]);

  assert.equal(home.status, 200, "control: GET / has always absorbed this state");
  assert.equal(products.status, 200, "GET /products must absorb it the same way, not 500");
  assert.doesNotMatch(await products.text(), /Site error/);
});

test("GET /products/:id survives a workspace with no presentation_settings row", async (t) => {
  const product: Product = {
    id: "prod-1", slug: "classic-boxy-tee", title: "Classic Boxy Tee",
    price: 3500, stock: 5, version: 1,
  };

  const { server, baseUrl } = await startServer({
    presentationRepo: new InMemoryPresentationSettingsRepo({}, { initialRows: [] }),
    commerceCatalog: fakeStore({ products: [product] }),
  });
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));

  const res = await fetch(`${baseUrl}/products/prod-1`);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.doesNotMatch(html, /Site error/);
  assert.match(html, /Classic Boxy Tee/);
});


test("the product adapter preserves store-plugin sale prices and the handler renders the unwired empty state", async () => {
  // The real HTTP test above owns the shipped sale-card markup and both formatted prices.
  // Assert adapter data here without repeating a worker render against the fixed 5s budget.
  const commerceCatalog = fakeStore({ products: [storeProduct({ id: "sale", title: "Sale Tee", slug: "sale-tee" }, { compareAtPrice: 4500 })] });
  const products = await resolveStorefrontProducts({ list: commerceCatalog.listProducts.bind(commerceCatalog) });
  // A message on every assert.ok here: without one, Node regenerates the failing expression by
  // acorn-parsing this file's tsx output (one very long line), which takes minutes and looks like a hang.
  assert.ok(products[0], "the store adapter must return the sale product");
  assert.equal(products.length, 1);
  assert.equal(products[0].title, "Sale Tee");
  assert.equal(products[0].slug, "sale-tee");
  assert.equal(products[0].price, 3500);
  assert.equal(products[0].compareAtPrice, 4500);
  const deps = {
    ...createRouteDeps(), commerceCatalog: undefined,
  };
  let html = "";
  let status = 200;
  const res = {
    locals: {},
    status(code: number) { status = code; return res; },
    set() { return res; }, type() { return res; },
    send(body: string) { html = body; return res; },
  };
  // `query`/`headers`: the shared public-page finalizer reads them, and Express always supplies both.
  await extractHandler(createApp(deps), "/products")({ header: () => undefined, hostname: "localhost", query: {}, headers: {} }, res);
  assert.equal(status, 200);
  assert.match(html, /No products available yet\./);
  assert.match(html, /class="entry-list entry-list--products"/);
  assert.doesNotMatch(html, /class="product-card"|href="\/products\/[^" ]+"/);
});

test("GET /products and /products/:id cache visitor-independent HTML for both consent modes; context and static exports stay private", async (t) => {
  const product: Product = { id: "prod-1", slug: "classic-boxy-tee", title: "Classic Boxy Tee", price: 3500, stock: 5, version: 1 };
  // Document assets use a site-wide publication; visitor consent stays in the private context.
  // Both owner choices must keep HTML identical across visitor cookies and GPC headers.
  for (const consentEnabled of [true, false]) {
    const deps = createRouteDeps();
    await deps.siteConsentReady;
    await deps.set({ deps: { repo: deps.settingsRepo, clock: deps.clock, ids: deps.idGen,
      principals: deps.principalRepo, authorize: deps.authorize }, input: { namespace: "core.consent", key: "enabled",
      value: consentEnabled, scope: "workspace", workspaceId: deps.workspaceId, callerPrincipalId: await deps.ownerPrincipalId } });
    deps.cookieConsent = { regionResolvers: async () => [] };
    const { server, baseUrl } = await startServer({ ...deps, commerceCatalog: fakeStore({ products: [product] }) });
    t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
    const visitorHeaders: Record<string, string>[] = [{ cookie: "jini_consent=private-visitor-choice" }, { "sec-gpc": "1" }];

    for (const path of ["/products", "/products/prod-1"]) {
      const plain = await fetch(`${baseUrl}${path}`);
      assert.equal(plain.status, 200, path);
      assert.equal(plain.headers.get("cache-control"), "public, max-age=60, stale-while-revalidate=300", path);
      assert.equal(plain.headers.get("set-cookie"), null, path);
      assert.doesNotMatch(plain.headers.get("vary") ?? "", /Cookie|Sec-GPC/i, path);
      const html = await plain.text();
      for (const headers of visitorHeaders) {
        const visitor = await fetch(`${baseUrl}${path}`, { headers });
        assert.equal(visitor.status, 200, path);
        assert.equal(visitor.headers.get("cache-control"), "public, max-age=60, stale-while-revalidate=300", path);
        assert.equal(visitor.headers.get("set-cookie"), null, path);
        assert.doesNotMatch(visitor.headers.get("vary") ?? "", /Cookie|Sec-GPC/i, path);
        assert.equal(await visitor.text(), html, "visitor state must not enter shared HTML");
      }
      const exported = await fetch(`${baseUrl}${path}`, { headers: { "x-tovu-static-export": "1" } });
      assert.equal(exported.status, 200, path);
      assert.equal(exported.headers.get("cache-control"), "private, no-store", path);
      await exported.text();
    }
    const context = await fetch(`${baseUrl}/_consent/context`);
    assert.equal(context.status, 200);
    assert.equal(context.headers.get("cache-control"), "private, no-store");
    assert.equal((await context.json() as { enabled: boolean }).enabled, consentEnabled);
  }
});


test("the catalog resolver ignores an injected legacy store runtime", async () => {
  const deps = Object.assign(createRouteDeps(), { store: { listProducts: async () => { throw new Error("legacy runtime must not run"); } } });
  assert.deepEqual(await resolveStorefrontProducts({ list: deps.commerceCatalog?.listProducts.bind(deps.commerceCatalog) }), []);
});

test('detail resolves a product outside the bounded grid with a point lookup', async t => {
  let lists = 0, lookups = 0;
  const product = storeProduct({ id: 'product-25', title: 'Beyond the grid', slug: 'beyond-grid' });
  const { server, baseUrl } = await startServer({ commerceCatalog: {
    listProducts: async () => { lists++; return []; },
    findProduct: async ({ idOrSlug }: { idOrSlug: string }) => { lookups++; return idOrSlug === 'beyond-grid' ? product : null; },
  } } as never);
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const response = await fetch(`${baseUrl}/products/beyond-grid`);
  assert.equal(response.status, 200); assert.match(await response.text(), /Beyond the grid/);
  assert.equal(lookups, 1); assert.equal(lists, 0);
});


test('missing product does one point lookup and no theme render or checkout decoration', async () => {
  const handlers = new Map<string, (req: unknown, res: unknown) => Promise<void>>();
  const app = { get: (route: string, handler: (req: unknown, res: unknown) => Promise<void>) => { handlers.set(route, handler); } } as unknown as IRouter;
  let lookups = 0;
  const catalog = { listProducts: async () => { throw new Error('must not list'); },
    findProduct: async function () { assert.equal(this, catalog); lookups++; return null; } };
  registerProductRoutes({ app, deps: { commerceCatalog: catalog,
    get themes() { throw new Error('must not render'); }, get commerce() { throw new Error('must not decorate checkout'); },
    resolveActiveThemeId: async () => { throw new Error('must not resolve theme'); },
  } as unknown as CommerceSiteAdapterDeps });
  let status = 0, body = '';
  const res = { locals: {}, status(code: number) { status = code; return res; }, type() { return res; }, send(html: string) { body = html; return res; } };
  await handlers.get('/products/:id')!({ params: { id: 'missing' } }, res);
  assert.equal(lookups, 1); assert.equal(status, 404); assert.match(body, /product not found/);
});

for (const [slug, expectedPath] of [["", "legacy-product"], ["readable-product", "readable-product"]] as const) {
  test(`product checkout links to the deployed shop using ${slug ? "the readable slug" : "the id when the slug is empty"}`, async t => {
    const product: Product = { id: "legacy-product", slug, title: "Hosted purchase", price: 3500, priceId: "price-hosted" };
    const lookups: unknown[][] = [];
    const commerce = portFake<CommerceRuntime>({
      status: async () => ({ active: true, ready: true, reason: null, checkoutOrigin: "https://shop.example.test" }),
    });
    const deps: CommerceSiteAdapterDeps = {
      ...createRouteDeps(), commerce,
      commerceCatalog: {
        listProducts: async () => { throw new Error("detail must use a point lookup"); },
        findProduct: async (required, optional) => {
          assert.deepEqual(required, { idOrSlug: "legacy-product" });
          lookups.push([required, optional]);
          return product;
        },
      },
    };
    const app = express();
    registerProductRoutes({ app, deps });
    const baseUrl = await startTestServer(app, t);
    const response = await fetch(`${baseUrl}/products/legacy-product`);
    const html = await response.text();
    assert.equal(response.status, 200);
    assert.deepEqual(lookups, [[{ idOrSlug: "legacy-product" }, { readiness: undefined }]]);
    assert.match(html, /Hosted purchase/);
    const shopLinks = [...html.matchAll(/<a\b[^>]*href="(https:\/\/shop\.example\.test\/products\/[^\"]*)"[^>]*>Open shop to buy<\/a>/g)].map(match => match[1]);
    assert.deepEqual(shopLinks, [`https://shop.example.test/products/${expectedPath}`]);
    assert.doesNotMatch(html, /data-commerce-checkout|src="\/commerce\/checkout\.js"/);
  });
}
