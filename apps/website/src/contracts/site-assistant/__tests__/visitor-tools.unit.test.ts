import assert from "node:assert/strict";
import test from "node:test";
import fc from "fast-check";
import { EMPTY_VISITOR_TOOL_POLICY, parseVisitorToolPolicy, resolveVisitorToolChoice, VisitorToolPolicyValidationError } from "../visitor-tools.js";

test("upgrade grants only the seven reviewed tools; future ids and prototype names start Off", () => {
  for (const toolId of ["search_published_entries", "get_published_entry", "list_categories", "navigate_to_entry", "scroll_to_entry", "highlight_entry", "site_guide"]) {
    assert.equal(resolveVisitorToolChoice({ policy: EMPTY_VISITOR_TOOL_POLICY, toolId }).mode, "auto");
  }
  for (const toolId of ["new_tool", "toString", "__proto__"]) assert.equal(resolveVisitorToolChoice({ policy: EMPTY_VISITOR_TOOL_POLICY, toolId }).mode, "off");
});

test("explicit Off and Ask survive reads; limits normalize without mutating the input", () => {
  for (const mode of ["off", "ask", "auto"] as const) {
    const value = { version: 1, tools: { list_categories: { mode } } };
    const policy = parseVisitorToolPolicy({ value });
    assert.deepEqual(resolveVisitorToolChoice({ policy, toolId: "list_categories" }), { mode, limits: { perIpPerHour: 30, perSitePerDay: 1000 } });
    assert.deepEqual(value.tools.list_categories, { mode });
  }
});

const invalid: unknown[] = [null, [], false, "{}", {}, { version: 2, tools: {} }, { version: 1, tools: null },
  { version: 1, tools: {}, admin: true }, { version: 1, tools: { "../admin": { mode: "auto" } } },
  { version: 1, tools: { a: null } }, { version: 1, tools: { a: { mode: "allow" } } },
  { version: 1, tools: { a: { mode: "auto", endpoint: "secret" } } },
  { version: 1, tools: Object.fromEntries(Array.from({ length: 129 }, (_, n) => [`a${n}`, { mode: "off" }])) }];
for (const value of invalid) test(`malformed policy fails closed: ${JSON.stringify(value).slice(0, 100)}`, () => {
  assert.throws(() => parseVisitorToolPolicy({ value }), VisitorToolPolicyValidationError);
});

for (const limits of [null, [], {}, { perIpPerHour: 1 }, { perIpPerHour: 0, perSitePerDay: 1 }, { perIpPerHour: Number.MAX_SAFE_INTEGER + 1, perSitePerDay: 1 },
  { perIpPerHour: 1, perSitePerDay: Infinity }, { perIpPerHour: 1.5, perSitePerDay: 1 }, { perIpPerHour: "1", perSitePerDay: 1 },
  { perIpPerHour: 1, perSitePerDay: 1, extra: true }]) test(`invalid limits: ${JSON.stringify(limits)}`, () => {
  assert.throws(() => parseVisitorToolPolicy({ value: { version: 1, tools: { a: { mode: "auto", limits } } } }), VisitorToolPolicyValidationError);
});

test("positive safe limits including approved widening round-trip without mode loss", () => {
  fc.assert(fc.property(fc.integer({ min: 1, max: Number.MAX_SAFE_INTEGER }), fc.integer({ min: 1, max: Number.MAX_SAFE_INTEGER }), fc.constantFrom("auto", "ask", "off"), (perIpPerHour, perSitePerDay, mode) => {
    const value = { version: 1, tools: { a: { mode, limits: { perIpPerHour, perSitePerDay } } } };
    assert.deepEqual(parseVisitorToolPolicy({ value }), value);
  }));
});

test("newer stricter or equally strict navigation grants still keep both lower quotas", () => {
  for (const [legacy, current] of [["auto", "off"], ["ask", "ask"]] as const) {
    const policy = parseVisitorToolPolicy({ value: { version: 1, tools: {
      navigate_to_entry: { mode: legacy, limits: { perIpPerHour: 4, perSitePerDay: 29 } },
      "page.navigate": { mode: current, limits: { perIpPerHour: 9, perSitePerDay: 13 } },
    } } });
    const expected = { mode: current, limits: { perIpPerHour: 4, perSitePerDay: 13 } };
    assert.deepEqual(policy, { version: 1, tools: { "page.navigate": expected } });
    assert.deepEqual(resolveVisitorToolChoice({ policy, toolId: "page.navigate" }), expected);
  }
});

test("an unmigrated policy still honors a legacy grant for its renamed capability", () => {
  const choice = { mode: "off" as const, limits: { perIpPerHour: 3, perSitePerDay: 11 } };
  assert.deepEqual(resolveVisitorToolChoice({
    policy: { version: 1, tools: { scroll_to_entry: choice } }, toolId: "page.scroll_to",
  }), choice);
});

test("stricter legacy navigation choices win migration while both quota minima are preserved", () => {
  for (const [previous, current] of [["navigate_to_entry", "page.navigate"], ["scroll_to_entry", "page.scroll_to"], ["highlight_entry", "page.highlight"]] as const) {
    for (const mode of ["ask", "off"] as const) {
      const value = { version: 1, tools: {
        [previous]: { mode, limits: { perIpPerHour: 17, perSitePerDay: 8 } },
        [current]: { mode: "auto", limits: { perIpPerHour: 3, perSitePerDay: 29 } },
      } };
      const before = structuredClone(value);
      const policy = parseVisitorToolPolicy({ value });
      const expected = { mode, limits: { perIpPerHour: 3, perSitePerDay: 8 } };
      assert.deepEqual(policy, { version: 1, tools: { [current]: expected } });
      assert.deepEqual(resolveVisitorToolChoice({ policy, toolId: current }), expected);
      assert.deepEqual(value, before);
    }
  }
});

test("a lone legacy choice migrates to the current id without losing its mode or custom limits", () => {
  for (const [previous, current] of [["navigate_to_entry", "page.navigate"], ["scroll_to_entry", "page.scroll_to"], ["highlight_entry", "page.highlight"]] as const) {
    const choice = { mode: "ask", limits: { perIpPerHour: 2, perSitePerDay: 19 } };
    assert.deepEqual(parseVisitorToolPolicy({ value: { version: 1, tools: { [previous]: choice } } }), {
      version: 1, tools: { [current]: choice },
    });
  }
});
