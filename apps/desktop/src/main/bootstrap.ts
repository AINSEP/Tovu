import { registerWebsiteSharedJiniResolution } from "../website-shared-packaging.ts";

registerWebsiteSharedJiniResolution({
  appRoot: new URL("../../", import.meta.url),
  websiteRoot: new URL("../../../website/", import.meta.url),
});

// Static imports link the entire graph before evaluating hooks; load main only after registration.
await import("./index.ts");
