import { render, screen } from "@/__tests__/render-with-jini-kits";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FetchQueryProvider } from "@/__tests__/fetch-query-provider.test-helper";
import type { AdminTaxonomy } from "@jini-ai/admin/screens/taxonomy/api/taxonomy-api.types";
import { Taxonomy } from "../TaxonomyScreen";
import { useTaxonomy } from "@jini-ai/admin/screens/taxonomy/hooks/use-taxonomy.hooks";
import { createFakeTaxonomyPort } from "@jini-ai/admin/screens/taxonomy/hooks/taxonomy-dependencies.hooks";
import { taxonomyHtmlEmbed } from "@jini-ai/admin/screens/taxonomy/html-rules";

import { t as tTaxonomy } from "@/features/taxonomy/taxonomy-i18n";
import { FORMS_DICT } from "../../forms/forms-i18n";
import { createTaxonomyBlockedError, taxonomyHostKit } from "../taxonomy-host-ports";

vi.mock("@/hooks/use-admin-locale.hooks", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/use-admin-locale.hooks")>()),
  useAdminLocale: () => "en",
  useWiredAdminLocale: () => "en",
}));
afterEach(() => vi.restoreAllMocks());

const category: AdminTaxonomy = { id: "tax-1", name: "Categories", hierarchical: true, status: "active", version: 1, updatedAt: "2026-10-04" };
const tags = { ...category, id: "tax-2", name: "Tags", hierarchical: false };
const wrapper = ({ children }: { children: React.ReactNode }) => <FetchQueryProvider>{children}</FetchQueryProvider>;

describe("taxonomy Copy HTML embed", () => {
  it("copies each saved taxonomy identity via its visible button and shows success/failure", async () => {
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    const port = createFakeTaxonomyPort({ blockedError: createTaxonomyBlockedError }, { groups: [category, tags].map((taxonomy) => ({ taxonomy, terms: [] })) });
    render(<Taxonomy useTaxonomyHook={() => useTaxonomy({ port, locale: "en", t: (key) => key, kit: taxonomyHostKit })} />, { wrapper });
    const buttons = await screen.findAllByRole("button", { name: /^Copy HTML embed: / });
    expect(buttons.map(button => button.getAttribute("aria-label"))).toEqual(["Copy HTML embed: Categories", "Copy HTML embed: Tags"]);
    await user.click(buttons[0]);
    expect(writeText).toHaveBeenLastCalledWith(`<div data-embed-config='{"type":"taxonomy","id":"Categories","mode":"html"}'></div>`);
    expect(await screen.findByRole("status")).toHaveTextContent("Copied!");
    await user.click(buttons[1]);
    expect(writeText).toHaveBeenLastCalledWith(`<div data-embed-config='{"type":"taxonomy","id":"Tags","mode":"html"}'></div>`);
    writeText.mockRejectedValueOnce(new Error("denied"));
    await user.click(buttons[1]);
    expect(await screen.findByRole("status")).toHaveTextContent("Could not copy embed");
    writeText.mockRestore();
  });

  it("uses ids for ambiguous names or names shadowing another taxonomy id", () => {
    const duplicate = { ...category, id: "duplicate" };
    expect(taxonomyHtmlEmbed({ taxonomy: category, taxonomies: [category, duplicate] })).toContain('"id":"tax-1"');
    expect(taxonomyHtmlEmbed({ taxonomy: category, taxonomies: [category, { ...tags, id: category.name }] })).toContain('"id":"tax-1"');
    expect(taxonomyHtmlEmbed({ taxonomy: { ...category, name: "O'Reilly" }, taxonomies: [{ ...category, name: "O'Reilly" }] })).toContain("O&#39;Reilly");
  });

  it("translates all new strings in every supported locale", () => {
    for (const locale of Object.keys(FORMS_DICT)) {
      for (const key of ["Copy HTML embed", "Copied!", "Could not copy embed"]) expect((tTaxonomy.dictionary as Record<string, Record<string, string>>)[locale]?.[key], `${locale}:${key}`).toBeTruthy();
    }
  });
});
