import { describe, expect, it } from "vitest";
import type { ColumnValue } from "../dbApi";
import { applyEditsToPage, parseCellText, rowKey, setCell, sqlLiteral, type RowEdits } from "../tableEdits";

const page = {
  columns: ["order_id", "product_id", "note"].map((name) => ({ name, type_name: "TEXT" })),
  primary_key: ["order_id", "product_id"],
  rows: [
    [1, 1, "a"],
    [1, 2, "b"],
  ],
  total_rows: 2,
  duration_ms: 1,
};
const none: RowEdits = new Map();
const key: ColumnValue[] = [{ column: "id", value: 1 }];

describe("row identity", () => {
  it("edits only the row that matches the whole composite key", () => {
    const edits = setCell(none, rowKey(page, page.rows[1])!, "note", "x", "b");
    expect(applyEditsToPage(page, edits).rows).toEqual([
      [1, 1, "a"],
      [1, 2, "x"],
    ]);
  });

  it("has no key without a primary key, or with NULL in it", () => {
    expect(rowKey({ ...page, primary_key: [] }, page.rows[0])).toBeNull();
    expect(rowKey(page, [1, null, "a"])).toBeNull();
  });
});

describe("setCell", () => {
  it("removes the edit when the stored value comes back", () => {
    const edited = setCell(none, key, "n", 6, 5);
    expect(edited.size).toBe(1);
    expect(setCell(edited, key, "n", "5", 5).size).toBe(0);
  });

  it("keeps an empty string apart from NULL, both ways", () => {
    expect(setCell(none, key, "s", "", null).size).toBe(1);
    expect(setCell(none, key, "s", null, "").size).toBe(1);
  });
});

describe("parseCellText", () => {
  it("reads an empty field by column type", () => {
    expect(parseCellText("", "VARCHAR")).toBe("");
    expect(parseCellText("", "POINT")).toBe("");
    for (const type of ["BIGINT UNSIGNED", "INT4", "INTERVAL", "TIMESTAMPTZ", "DECIMAL(10,2)"]) {
      expect(parseCellText("", type)).toBeNull();
    }
  });

  it("never rounds a number", () => {
    expect(parseCellText("42", "INT")).toBe(42);
    expect(parseCellText("9007199254740993", "BIGINT")).toBe("9007199254740993");
    expect(parseCellText("1.50", "NUMERIC")).toBe("1.50");
    expect(parseCellText("007", "TEXT")).toBe("007");
    // As numbers these would reach the backend as null
    expect(parseCellText("NaN", "FLOAT8")).toBe("NaN");
    expect(parseCellText("Infinity", "FLOAT8")).toBe("Infinity");
  });
});

it("escapes backslashes only where the engine treats them as escapes", () => {
  expect(sqlLiteral("C:\\new's", "mysql")).toBe("'C:\\\\new''s'");
  expect(sqlLiteral("C:\\new's", "postgresql")).toBe("'C:\\new''s'");
});
