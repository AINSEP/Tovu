import { readFileSync } from "node:fs";

/**
 * The Electron entry, then the wiring modules split out of it. Every one imports "electron" at module
 * scope, so it cannot load under node --test; the wiring tests read their source text instead. The
 * entry comes first, so an order check over {@link readMainSources} still reads the entry's own order.
 */
export const MAIN_WIRING_FILES = [
  "main/index.ts",
  "main/boot/profile-storage.ts",
  "main/boot/owner-store-wiring.ts",
  "main/boot/site-transport-wiring.ts",
  "main/boot/sites-home-chat-wiring.ts",
  "main/boot/site-serving-wiring.ts",
  "main/boot/site-preview-wiring.ts",
  "main/boot/project-deps-wiring.ts",
  "main/boot/storage-sheet-wiring.ts",
  "main/boot/app-wide-ipc-wiring.ts",
  "main/boot/routine-wiring.ts",
  "main/updates/updater-wiring.ts",
  "main/updates/product-telemetry-wiring.ts",
  "main/windows/app-windows-wiring.ts",
  "main/windows/own-server-menu-wiring.ts",
] as const;

export type MainWiringFile = (typeof MAIN_WIRING_FILES)[number];

/** One composition file's source, relative to `src/`. */
export function readMainWiring(file: MainWiringFile): string {
  return readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
}

/** The entry and every wiring module, joined in {@link MAIN_WIRING_FILES} order. */
export function readMainSources(): string {
  return MAIN_WIRING_FILES.map(readMainWiring).join("\n");
}
