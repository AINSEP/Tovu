import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { ADMIN_SCREENS } from "../../apps/website/src/features/site-inspection/admin-screens.generated.js";
import { renderAdminFieldIndex } from "./lib/admin-field-index.js";

const repoDir = resolve(import.meta.dirname, "../..");
writeFileSync(resolve(repoDir, "apps/website/src/features/site-inspection/admin-screen-fields.generated.ts"),
  renderAdminFieldIndex({ repoDir, screens: ADMIN_SCREENS }));
