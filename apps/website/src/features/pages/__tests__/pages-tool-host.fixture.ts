import { createPagesToolHost, type PagesToolDeps } from "#src/features/pages/tool-host";
import { readPageTheme, type PageThemeDeps } from "#src/features/theme/index";

/** The page tools' host bound to the real theme reader, the way composition binds it. */
export const pagesToolHost = createPagesToolHost<PagesToolDeps & PageThemeDeps>({ readTheme: readPageTheme });
