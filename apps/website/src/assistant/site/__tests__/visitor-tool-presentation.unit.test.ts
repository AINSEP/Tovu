import assert from "node:assert/strict";
import test from "node:test";
import { VISITOR_TOOL_PRESENTATION } from "../visitor-tool-presentation.js";

test("the visitor management catalog uses plain labels and discloses confirmation on form actions", () => {
  assert.deepEqual(VISITOR_TOOL_PRESENTATION, {
    search_published_entries: { displayTitle: "Search posts and pages", displayDescription: "Lets visitors find your posts and pages." },
    get_published_entry: { displayTitle: "Read a post or page", displayDescription: "Lets visitors read a post or page." },
    list_categories: { displayTitle: "List categories", displayDescription: "Lets visitors see your post categories." },
    "page.navigate": { displayTitle: "Open a post or page", displayDescription: "Lets visitors open a post or page." },
    "page.scroll_to": { displayTitle: "Scroll to a post or page", displayDescription: "Lets visitors scroll to a post or page." },
    "page.highlight": { displayTitle: "Highlight a post or page", displayDescription: "Lets visitors highlight a post or page." },
    "page.find_elements": { displayTitle: "Read the public screen", displayDescription: "Lets visitors read reviewed public regions and controls." },
    "page.click": { displayTitle: "Use public page controls", displayDescription: "Operates reviewed menus and disclosures. Submitting a form requires confirmation." },
    "page.fill": { displayTitle: "Fill public form fields", displayDescription: "Fills a reviewed field after visitor confirmation." },
    "page.select_option": { displayTitle: "Choose public form options", displayDescription: "Changes a reviewed selection after visitor confirmation." },
    site_guide: { displayTitle: "Site guide", displayDescription: "Shows visitors what the assistant can do." },
  });
});
