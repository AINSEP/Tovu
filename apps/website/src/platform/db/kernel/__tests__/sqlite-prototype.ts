import { openNativeSqlite, type NativeSqliteDatabase } from "../drivers/sqlite.js";

// Fault injection must observe the driver the production opener actually selected.
export const sqlitePrototype: NativeSqliteDatabase = Object.getPrototypeOf(openNativeSqlite(":memory:").close());
