import { describe, expect, it } from "vitest";
import {
  generateAddColumn,
  generateCreateTable,
  generateDropIndex,
  type ColumnDef,
  type ForeignKeyDef,
  type IndexDef,
} from "../ddlGenerator";

const column = (name: string, patch: Partial<ColumnDef> = {}): ColumnDef => ({
  name,
  dataType: "INT",
  nullable: true,
  isPrimaryKey: false,
  defaultValue: null,
  extra: null,
  ...patch,
});
const index = (columns: string[], patch: Partial<IndexDef> = {}): IndexDef => ({
  name: "",
  type: "INDEX",
  columns,
  ...patch,
});
const fk: ForeignKeyDef = {
  name: "",
  column: "user_id",
  refTable: "users",
  refColumn: "id",
  onDelete: "CASCADE",
  onUpdate: "NO ACTION",
};

describe("generateCreateTable", () => {
  it("returns normal indexes as statements of their own, with distinct names", () => {
    const statements = generateCreateTable(
      "orders",
      [column("id"), column("a"), column("b")],
      [index(["a"]), index(["b"]), index(["a", "b"], { type: "UNIQUE" })],
      [],
      "mysql",
    );
    expect(statements).toHaveLength(3);
    expect(statements[0]).toContain("CONSTRAINT `idx_orders_a_b` UNIQUE (`a`, `b`)");
    expect(statements[1]).toBe("CREATE INDEX `idx_orders_a` ON `orders` (`a`)");
    expect(statements[2]).toBe("CREATE INDEX `idx_orders_b` ON `orders` (`b`)");
    expect(statements.join()).not.toContain(";");
  });

  it("puts a single key on the column, where SQLite needs it for AUTOINCREMENT", () => {
    expect(
      generateCreateTable(
        "t",
        [column("id", { dataType: "INTEGER", isPrimaryKey: true, extra: "AUTOINCREMENT" })],
        [],
        [],
        "sqlite",
      ),
    ).toEqual(['CREATE TABLE "t" (\n  "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT\n)']);
  });

  it("lists a composite key once", () => {
    const [sql] = generateCreateTable(
      "t",
      [column("a", { isPrimaryKey: true }), column("b", { isPrimaryKey: true })],
      [],
      [fk],
      "postgresql",
    );
    expect(sql.match(/PRIMARY KEY/g)).toHaveLength(1);
    expect(sql).toContain('PRIMARY KEY ("a", "b")');
    expect(sql).toContain('CONSTRAINT "fk_t_user_id" FOREIGN KEY ("user_id")');
  });
});

describe("changes to a table", () => {
  it("honours the primary key of a new column", () => {
    expect(
      generateAddColumn("t", column("id", { isPrimaryKey: true, extra: "AUTO_INCREMENT" }), "mysql"),
    ).toBe("ALTER TABLE `t` ADD COLUMN `id` INT NOT NULL PRIMARY KEY AUTO_INCREMENT");
  });

  it("escapes quotes in names instead of dropping them", () => {
    expect(generateDropIndex("t", "a`b", "mariadb")).toBe("DROP INDEX `a``b` ON `t`");
    expect(generateDropIndex("t", 'a"b', "postgresql")).toBe('DROP INDEX "a""b"');
  });
});
