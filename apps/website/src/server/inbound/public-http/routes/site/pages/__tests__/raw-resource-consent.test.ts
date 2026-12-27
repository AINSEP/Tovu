import assert from "node:assert/strict";
import test from "node:test";
import { gateRawExternalResources } from "../raw-resource-consent.js";

test("raw external scripts and frames need explicit effective consent while the switch is on", async () => {
  const local = '<script src="/assets/site.js"></script>';
  const remote = '<script src="//remote.example/code.js"></script><iframe src="https://remote.example/frame"></iframe>';
  const html = `<!doctype html>${local}${remote}`;
  const origin = () => "https://site.example";
  const allowed = { necessary: true, functional: true, analytics: true, marketing: true } as const;
  const gate = (on: boolean, status: "pending" | "set", marketing: boolean) => gateRawExternalResources({
    html, origin, readPolicy: async () => on, readConsent: async () => ({ status, allowed: { ...allowed, marketing } }),
  });
  for (const [status, marketing] of [["pending", true], ["set", false]] as const) {
    assert.deepEqual(await gate(true, status, marketing), { html: `<!doctype html>${local}`, varies: true });
  }
  assert.deepEqual(await gate(true, "set", true), { html, varies: true });
  assert.deepEqual(await gate(false, "pending", false), { html, varies: true });
  assert.deepEqual(await gateRawExternalResources({
    html, origin: () => undefined, readPolicy: async () => true, readConsent: async () => null,
  }), { html: `<!doctype html>${local}`, varies: true });
  assert.deepEqual(await gateRawExternalResources({
    html: '<base href="//remote.example/">\n<script src="relative.js"></script>',
    origin, readPolicy: async () => true, readConsent: async () => null,
  }), { html: '<base href="//remote.example/">\n', varies: true });
});

test("SVG scripts using href or xlink:href are subject to the same consent policy", async () => {
  const local = '<script href="/assets/chart.js"></script><script type="application/ecmascript">local()</script>';
  const remote = '<script href="//remote.example/href.js"></script><script type="application/ecmascript" xlink:href="//remote.example/xlink.js"></script>';
  const result = await gateRawExternalResources({
    html: `<svg>${remote}${local}</svg>`, origin: () => "https://site.example",
    readPolicy: async () => true, readConsent: async () => null,
  });

  assert.deepEqual(result, { html: `<svg>${local}</svg>`, varies: true });
});
