import { describe, expect, it } from "vitest";
import {
  explainStatements,
  isReadStatement,
  splitStatements,
  toInsertStatements,
} from "../sqlDialect";

const ENGINES = ["mysql", "mariadb", "postgresql", "sqlite"];

describe("splitStatements", () => {
  it.each(ENGINES)("ignores semicolons in quotes and comments (%s)", (engine) => {
    const first = "SELECT 'a;''b;' -- it's; here\n, 1 /* don't; */, \"x;\"\"y;\"";
    expect(splitStatements(`${first};\nSELECT 2`, engine)).toEqual([first, "SELECT 2"]);
  });

  it.each(ENGINES)("leaves out parts with only comments (%s)", (engine) => {
    expect(splitStatements(";; -- nothing\n; SELECT 1; /* done */ -- end", engine)).toEqual([
      "SELECT 1",
    ]);
  });

  it("keeps a comment with the statement after it", () => {
    expect(splitStatements("-- all users\nSELECT 1; SELECT 2", "sqlite")).toEqual([
      "-- all users\nSELECT 1",
      "SELECT 2",
    ]);
  });

  it("treats backslashes in strings per engine", () => {
    const sql = String.raw`SELECT 'C:\'; SELECT 2`;
    expect(splitStatements(sql, "postgresql")).toHaveLength(2);
    expect(splitStatements(sql, "sqlite")).toHaveLength(2);
    expect(splitStatements(sql, "mysql")).toHaveLength(1);
    expect(splitStatements(String.raw`SELECT 'it\'s; ok', "\";"; SELECT 2`, "mysql")).toHaveLength(2);
    expect(splitStatements(String.raw`SELECT E'it\'s; ok'; SELECT 2`, "postgresql")).toHaveLength(2);
    expect(splitStatements(String.raw`SELECT 1 AS one, some'\'; SELECT 2`, "postgresql")).toHaveLength(2);
  });

  it("knows the comment styles of each engine", () => {
    expect(splitStatements("SELECT 1 # it's; one\n; SELECT 2", "mysql")).toHaveLength(2);
    expect(splitStatements("SELECT 5--1; SELECT 2", "mysql")).toEqual(["SELECT 5--1", "SELECT 2"]);
    expect(splitStatements("SELECT 5--1; SELECT 2", "postgresql")).toEqual(["SELECT 5--1; SELECT 2"]);
    expect(splitStatements("SELECT a #> '{b}'; SELECT 2", "postgresql")).toHaveLength(2);
    expect(splitStatements("/* a /* b; */ c; */ SELECT 1; SELECT 2", "postgresql")).toHaveLength(2);
    expect(splitStatements("/*!40101 SET NAMES utf8 */; SELECT 1", "mysql")).toHaveLength(2);
  });

  it("handles quoted names", () => {
    expect(splitStatements("SELECT `a;``b`; SELECT 2", "mysql")).toEqual(["SELECT `a;``b`", "SELECT 2"]);
    expect(splitStatements("SELECT [a;'b]; SELECT 2", "sqlite")).toEqual(["SELECT [a;'b]", "SELECT 2"]);
    expect(splitStatements("SELECT a[1]; SELECT 2", "postgresql")).toHaveLength(2);
  });

  it("handles Postgres dollar quotes", () => {
    const fn = "CREATE FUNCTION f() RETURNS int AS $body$ BEGIN a := $$;$$; RETURN 1; END; $body$ LANGUAGE plpgsql";
    expect(splitStatements(`${fn}; SELECT 2`, "postgresql")).toEqual([fn, "SELECT 2"]);
    expect(splitStatements("SELECT $1; SELECT a$b$; SELECT 3", "postgresql")).toHaveLength(3);
    expect(splitStatements("SELECT '$$'; SELECT '$$'", "mysql")).toHaveLength(2);
  });

  it("keeps a trigger body together", () => {
    const trigger =
      "CREATE TRIGGER t AFTER INSERT ON a BEGIN UPDATE b SET n = CASE WHEN 1 THEN 2 END; DELETE FROM c; END";
    expect(splitStatements(`${trigger}; SELECT 1`, "sqlite")).toEqual([trigger, "SELECT 1"]);
  });

  it("follows the MySQL DELIMITER command", () => {
    const procedure = "CREATE PROCEDURE p() BEGIN SELECT 1; SELECT 2; END";
    expect(
      splitStatements(`DELIMITER //\n${procedure}//\nDELIMITER ;\nSELECT 3; SELECT 4`, "mysql"),
    ).toEqual([procedure, "SELECT 3", "SELECT 4"]);
  });
});

it("explains every statement without running one", () => {
  expect(explainStatements(["-- x\nSELECT 1", "DELETE FROM a", "EXPLAIN SELECT 2"], "mysql")).toEqual([
    "EXPLAIN SELECT 1",
    "EXPLAIN DELETE FROM a",
    "EXPLAIN SELECT 2",
  ]);
});

it("tells reads from writes", () => {
  expect(isReadStatement("/* a */ -- b\nselect 1")).toBe(true);
  expect(isReadStatement("WITH x AS (SELECT 1) SELECT * FROM x")).toBe(true);
  expect(isReadStatement("WITH x AS (DELETE FROM a RETURNING *) SELECT * FROM x")).toBe(false);
  expect(isReadStatement("INSERT INTO a VALUES (1) RETURNING id")).toBe(false);
  expect(isReadStatement("SELECT * INTO copy FROM a")).toBe(false);
  expect(isReadStatement("EXPLAIN SELECT 1")).toBe(true);
  expect(isReadStatement("EXPLAIN (ANALYZE) DELETE FROM a")).toBe(false);
});

it("escapes INSERT values for the engine", () => {
  const rows = [[1, "it's C:\\new", null]];
  expect(toInsertStatements("mysql", "t", ["a", "b`", "c"], rows)).toBe(
    "INSERT INTO `t` (`a`, `b```, `c`) VALUES (1, 'it''s C:\\\\new', NULL);",
  );
  expect(toInsertStatements("postgresql", "t", ["a", "b", "c"], rows)).toBe(
    `INSERT INTO "t" ("a", "b", "c") VALUES (1, 'it''s C:\\new', NULL);`,
  );
});
