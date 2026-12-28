import { describe, expect, it } from "vitest";
import { distinctRowNames, rowControlName } from "../distinct-row-names";

describe("distinctRowNames", () => {
  it("keeps a row's own name when no other row shares it", () => {
    const names = distinctRowNames({ rows: [{ id: "a", name: "Backup 10:00" }, { id: "b", name: "Backup 11:00" }] });
    expect([...names]).toEqual([["a", "Backup 10:00"], ["b", "Backup 11:00"]]);
  });

  it("numbers only the rows that tie, in list order, so no two rows share a name", () => {
    const names = distinctRowNames({ rows: [
      { id: "a", name: "Backup 10:00" }, { id: "b", name: "Backup 11:00" }, { id: "c", name: "Backup 10:00" }, { id: "d", name: "Backup 10:00" },
    ] });
    expect(names.get("a")).toBe("Backup 10:00 (1)");
    expect(names.get("c")).toBe("Backup 10:00 (2)");
    expect(names.get("d")).toBe("Backup 10:00 (3)");
    expect(names.get("b")).toBe("Backup 11:00");
    expect(new Set(names.values()).size, "every row ends with its own name").toBe(4);
  });

  it("names no rows when there are none", () => {
    expect(distinctRowNames({ rows: [] }).size).toBe(0);
  });
});

describe("rowControlName", () => {
  it("starts with the control's visible label, then names the row it acts on", () => {
    expect(rowControlName({ label: "Revoke", rowName: "Tovu backup 2026-11-03 10:00" })).toBe("Revoke Tovu backup 2026-11-03 10:00");
  });
});
