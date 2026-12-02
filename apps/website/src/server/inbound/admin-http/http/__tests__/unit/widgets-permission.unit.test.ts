import assert from "node:assert/strict";
import test from "node:test";
import { toAdminWidgetAreaResponse, toAdminWidgetResponse } from "@jini-ai/cms/admin-http/http/widgets";

test("widget and area DTOs retain the supplied entries under their distinct envelope keys", () => {
  const widget = { id: "widget-1", version: 3 } as Parameters<typeof toAdminWidgetResponse>[0];
  const area = { id: "area-2", version: 7 } as Parameters<typeof toAdminWidgetAreaResponse>[0];
  assert.deepEqual(toAdminWidgetResponse(widget), { widget });
  assert.strictEqual(toAdminWidgetResponse(widget).widget, widget);
  assert.deepEqual(toAdminWidgetAreaResponse(area), { area });
  assert.strictEqual(toAdminWidgetAreaResponse(area).area, area);
});
