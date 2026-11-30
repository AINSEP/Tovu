/** Minimal Themes learning card, maintained beside its owning code. Live registries supply current types. */
import type { GuideTopic as CapabilityCard } from "@jini-ai/core/contracts/site/agentic-core";

export const capabilityCard = {
  "id": "themes",
  "title": "Themes",
  "summary": "Themes render content with layouts, regions and data-embed-config markers. Load ui-ux-design and tovu-theme guidance before building or redesigning themes and pages.",
  "explanation": 'For theme or page creation, redesign or import, call load_agent_plugin({"pluginId":"ui-ux-design"}) and load_agent_plugin({"pluginId":"tovu-theme"}) before making design decisions or editing. Read and apply their guidance and required references even when automatic guidance is deferred. Respect plugin mode, exclusions and loader refusals. Consult the live marker types and theme layout. Duplicate a theme before editing; preview it before switching the active theme. The header and footer render the site menus through menu markers (links written inside a marker are only its fallback), not the page list: change navigation with menus_update_menu_tree and describe it from menus_list_menus.',
  "permissions": [
    "theme.set"
  ],
  "pointers": [
    {
      "label": "Load design guidance (ui-ux-design)",
      "tool": "load_agent_plugin",
      "permissions": ["admin.assistant.use"]
    },
    {
      "label": "Load theme guidance (tovu-theme)",
      "tool": "load_agent_plugin",
      "permissions": ["admin.assistant.use"]
    },
    {
      "label": "Inspect themes",
      "tool": "content_read.theme",
      "permissions": [
        "theme.set"
      ]
    },
    {
      "label": "Themes admin",
      "href": "/admin/themes",
      "permissions": [
        "theme.set"
      ]
    }
  ],
  "workflows": []
} as const satisfies CapabilityCard;
