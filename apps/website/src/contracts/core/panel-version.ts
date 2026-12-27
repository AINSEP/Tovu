import { requireInputRecord, ToolInputError, type ToolRegistration } from "@jini-ai/core";

/** These commands already compare-and-set against their own authorized read. For a
 * panel-relative call, bind that same read to the earlier version the operator saw.
 * No shared invocation state, extra reads before permission checks or new write paths. */
export function withPanelVersion(
  { toolId, build }: {
    toolId: "menus_assign_location" | "forms_set_definition_status" | "trash_item";
    build: (check?: (version: number | null | undefined, menuId?: string) => void) => ToolRegistration[];
  }, _optional = {},
): ToolRegistration[] {
  return build().map(registration => {
    const { descriptor, handler } = registration;
    if (descriptor.id !== toolId) return registration;
    const schema = descriptor.inputSchema as { properties: Record<string, unknown> };
    const expectedVersion = { type: "integer", minimum: 0,
      description: toolId === "trash_item" ? "For menus only, pass panel.version from get_page_context." : "Pass panel.version from get_page_context for the open item." };
    return {
      ...registration,
      descriptor: { ...descriptor, inputSchema: { ...schema, properties: { ...schema.properties, expectedVersion } } },
      handler: async (ctx, options) => {
        const input = requireInputRecord({ input: ctx.input });
        const version = input.expectedVersion;
        if (version === undefined) return handler(ctx, options);
        if (toolId === "trash_item" && input.entityType !== "menu") {
          throw new ToolInputError({ message: "Only menu Trash accepts a panel version. Check the item kind before continuing." });
        }
        if (typeof version !== "number" || !Number.isSafeInteger(version) || version < 0) {
          throw new ToolInputError({ message: "Use the whole-number version from get_page_context. Nothing was changed." });
        }
        const bound = build((current, menuId) => {
          if (menuId !== undefined && menuId !== input.menuId) return;
          if (current !== version) throw new ToolInputError({
            message: "This item changed since it was opened, so nothing was changed. Open it again to see the latest version, then retry.",
          });
        }).find(item => item.descriptor.id === toolId);
        if (!bound) throw new ToolInputError({ message: "This action is no longer available. Reload the admin panel." });
        return bound.handler(ctx, options);
      },
    };
  });
}
