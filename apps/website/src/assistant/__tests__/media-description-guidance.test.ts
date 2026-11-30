import assert from "node:assert/strict";
import test from "node:test";

import { buildBaseSystemOverlay } from "#src/server/inbound/assistant/assistant-system-overlay";
import { SYSTEM_PREAMBLE } from "#src/server/runtime/composition/modules/assistant-byok-preflight";

// Exercise the prompts actually given to both execution modes, including the CLI grant variants.
const prompts = [
  { name: "BYOK", text: SYSTEM_PREAMBLE },
  ...[false, true].flatMap(nativeToolAccess => [false, true].map(bashProhibitionEnabled => ({
    name: `CLI native=${nativeToolAccess} prohibition=${bashProhibitionEnabled}`,
    text: buildBaseSystemOverlay({ bashProhibitionEnabled }, { nativeToolAccess }),
  }))),
];

for (const { name, text } of prompts) {
  test(`${name}: image creation includes inspection and saving a searchable description`, () => {
    assert.match(text, /each image you create, upload, import or promote into Media/);
    assert.match(text, /inspect the returned image preview/);
    assert.match(text, /if no image is visible, call media_view_image with the saved media id/);
    assert.match(text, /If no description was supplied when saving that new image/);
    assert.match(text, /save a short factual description.*description field with media_update_metadata, using that id/);
    assert.match(text, /without waiting for a separate description request/);
  });

  test(`${name}: image descriptions use visual evidence and preserve creator identity`, () => {
    assert.match(text, /Never derive a description from a filename, generation prompt or guessed origin/);
    assert.match(text, /separate from accessibility alt text, display caption, editorial credit and authenticated createdBy/);
    assert.match(text, /leave those fields unchanged when saving a description/);
    assert.match(text, /model\/provider provenance come from recorded fields, never assistant prose or captions/);
  });

  test(`${name}: description capture respects existing text, read-only requests and unavailable evidence`, () => {
    assert.match(text, /Preserve an existing description, including an explicitly cleared empty string, unless the owner asks to revise it/);
    assert.match(text, /A view-only request remains read-only/);
    assert.match(text, /if the image cannot be inspected or metadata permission is missing, report that the description was not saved and why/);
  });
}
