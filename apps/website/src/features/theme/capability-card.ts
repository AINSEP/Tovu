/** Minimal Themes learning card, maintained beside its owning code. Live registries supply current types. */
import type { GuideTopic as CapabilityCard } from "@jini-ai/core/contracts/site/agentic-core";

export const capabilityCard = {
  "id": "themes",
  "title": "Themes",
  "summary": "Themes render content with layouts, regions and data-embed-config markers. Load ui-ux-design before building; use tovu-theme for whole-site design.",
  "explanation": "Before creating pages or themes, check the installed plugin inventory. Use the ui-ux-design skill when available. For a whole-site redesign, also use the tovu-theme plugin’s reference-design workflow. In an active assistant run, use load_agent_plugin({\"pluginId\":\"ui-ux-design\"}) for page design and load_agent_plugin({\"pluginId\":\"tovu-theme\"}) for site design before making design decisions or editing. Respect plugin settings and exclusions. For one page from an image or design, put the layout in that page's HTML; use widgets for reusable pieces. Consult the live marker types and theme layout. Duplicate a theme before editing; preview it before switching the active theme. The header and footer render the site menus through menu markers (links written inside a marker are only its fallback), not the page list: read navigation with content_read.menu and change it with menus_update_menu_tree.",
  "permissions": [
    "theme.set"
  ],
  "pointers": [
    {
      "label": "Find installed design guidance",
      "tool": "content_read.plugin",
      "permissions": ["admin.assistant.use"]
    },
    {
      "label": "Load ui-ux-design guidance for page design",
      "tool": "load_agent_plugin",
      "permissions": ["admin.assistant.use"]
    },
    {
      "label": "Load tovu-theme guidance for site design",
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
