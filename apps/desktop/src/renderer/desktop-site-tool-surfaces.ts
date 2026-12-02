import { buildSandboxProxyDataUrl } from "@jini-ai/ui/mcp-ui";
import type { registerMcpUiSurfaceRenderer } from "@jini-ai/chat/react";
import type { RunnerInventoryBridge } from "./runner-api.js";

/** Sandbox cards answer through main; they never receive a site's session or an arbitrary URL. */
export function bindDesktopSiteToolSurfaces({ hostOrigin, getBridge, register }: {
  hostOrigin: string;
  getBridge: () => Pick<RunnerInventoryBridge, "answerSiteToolSurface"> | undefined;
  register: typeof registerMcpUiSurfaceRenderer;
}, _optional = {}): () => void {
  return register({ sandboxProxyUrl: new URL(buildSandboxProxyDataUrl({ hostOrigin })),
    onToolCall: async ({ name, arguments: params }) => {
      const answer = getBridge()?.answerSiteToolSurface;
      if (!answer) throw new Error("Desktop site approval is unavailable");
      return answer({ toolName: name, params });
    },
  });
}
