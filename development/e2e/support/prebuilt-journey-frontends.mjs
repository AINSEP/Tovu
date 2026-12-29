import { statSync } from "node:fs";
import path from "node:path";

/** Reject incomplete builds so a journey cannot silently use the widget fallback. */
export function readPrebuiltJourneyFrontends({ repoRoot }) {
  const adminDist = path.join(repoRoot, "apps/admin/dist");
  const siteChatDist = path.join(repoRoot, "apps/site-chat/dist");
  const entries = [
    path.join(adminDist, "index.html"),
    ...["site-assistant.js", "site-assistant-loader.js", "site-assistant-vanilla.js"]
      .map(file => path.join(siteChatDist, file)),
  ];
  for (const file of entries) {
    if (!statSync(file, { throwIfNoEntry: false })?.isFile()) {
      throw new Error(`Prebuilt journey frontend is missing ${path.relative(repoRoot, file)}`);
    }
  }
  return { adminDist, siteChatDist };
}
