import { Braces, CaseSensitive, Clock, FileDigit, Hash, List, ToggleLeft } from "lucide-react";
import { isMysql } from "@/lib/ddlGenerator";
import type { DbEngine } from "@/stores/dbStore";
import type { ListGroup } from "./ListField";

const NUMBERS = { label: "Numbers", icon: Hash };
const TEXT = { label: "Text", icon: CaseSensitive };
const TIME = { label: "Date and time", icon: Clock };
const YES_NO = { label: "Yes or no", icon: ToggleLeft };
const JSON_TYPES = { label: "JSON", icon: Braces };
const FILES = { label: "Files", icon: FileDigit };
const LISTS = { label: "Lists", icon: List };

type Types = [group: { label: string; icon: typeof Hash }, types: Record<string, string>][];

const MYSQL: Types = [
  [NUMBERS, {
    INT: "Whole number",
    BIGINT: "Very large",
    SMALLINT: "Up to 32,767",
    TINYINT: "Up to 127",
    MEDIUMINT: "Up to 8 million",
    DECIMAL: "Exact, for money",
    FLOAT: "With a comma, rounded",
    DOUBLE: "The same, finer",
  }],
  [TEXT, {
    VARCHAR: "Short, with a limit",
    CHAR: "Fixed length",
    TEXT: "Long",
    TINYTEXT: "Up to 255 bytes",
    MEDIUMTEXT: "Up to 16 MB",
    LONGTEXT: "Up to 4 GB",
  }],
  [TIME, {
    DATETIME: "Date with time",
    DATE: "Only the date",
    TIMESTAMP: "Date with time, in UTC",
    TIME: "Only the time",
    YEAR: "Only the year",
  }],
  [YES_NO, { BOOLEAN: "Yes or no", BOOL: "The same" }],
  [JSON_TYPES, { JSON: "Structured" }],
  [FILES, {
    BLOB: "Up to 64 KB",
    MEDIUMBLOB: "Up to 16 MB",
    LONGBLOB: "Up to 4 GB",
    BINARY: "Fixed length",
    VARBINARY: "Short, with a limit",
  }],
  [LISTS, { ENUM: "One of a few", SET: "Some of a few" }],
];

const POSTGRES: Types = [
  [NUMBERS, {
    INTEGER: "Whole number",
    BIGINT: "Very large",
    SMALLINT: "Up to 32,767",
    SERIAL: "Counts up by itself",
    BIGSERIAL: "The same, very large",
    DECIMAL: "Exact, for money",
    NUMERIC: "The same",
    REAL: "With a comma, rounded",
    FLOAT: "The same, finer",
    "DOUBLE PRECISION": "The same, finer",
  }],
  [TEXT, {
    TEXT: "Any length",
    VARCHAR: "Short, with a limit",
    CHAR: "Fixed length",
    UUID: "Unique id",
  }],
  [TIME, {
    TIMESTAMPTZ: "Date, time, and zone",
    TIMESTAMP: "Date with time",
    DATE: "Only the date",
    TIME: "Only the time",
    TIMETZ: "Time with zone",
    INTERVAL: "A span of time",
  }],
  [YES_NO, { BOOLEAN: "Yes or no" }],
  [JSON_TYPES, { JSONB: "Structured, quick to search", JSON: "Structured, as written" }],
  [FILES, { BYTEA: "Bytes" }],
];

const SQLITE: Types = [
  [NUMBERS, { INTEGER: "Whole number", REAL: "With a comma", NUMERIC: "Any number" }],
  [TEXT, { TEXT: "Any length" }],
  [FILES, { BLOB: "Bytes" }],
];

const asGroups = (types: Types): ListGroup[] =>
  types.map(([{ label, icon }, items]) => ({
    label,
    items: Object.entries(items).map(([value, hint]) => ({ value, hint, icon })),
  }));
const GROUPS = { mysql: asGroups(MYSQL), postgresql: asGroups(POSTGRES), sqlite: asGroups(SQLITE) };

export const typeGroups = (engine: DbEngine): ListGroup[] =>
  GROUPS[isMysql(engine) ? "mysql" : engine === "sqlite" ? "sqlite" : "postgresql"];

/** Types with an argument, and the one to start with */
export const TYPE_ARGUMENTS: Record<string, string> = {
  VARCHAR: "255",
  CHAR: "1",
  VARBINARY: "255",
  BINARY: "16",
  DECIMAL: "10,2",
  NUMERIC: "10,2",
  ENUM: "'a','b'",
  SET: "'a','b'",
};

/** "varchar(255)" → { base: "VARCHAR", argument: "255" } */
export function splitDataType(raw: string): { base: string; argument: string } {
  const m = raw.trim().match(/^([A-Z _]+?)(?:\((.*)\))?$/i);
  if (!m) return { base: raw.toUpperCase(), argument: "" };
  return { base: m[1].trim().toUpperCase(), argument: m[2] ?? "" };
}

/** The type as SQL, with the argument it usually starts with. What was typed stays as it is. */
export const withArgument = (type: string, engine: DbEngine) =>
  type in TYPE_ARGUMENTS && engine !== "sqlite" ? `${type}(${TYPE_ARGUMENTS[type]})` : type;
