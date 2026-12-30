import type { ParsedFile } from "./build";
import { isBitwarden, parseBitwarden } from "./bitwarden";
import { parseCsv } from "./csv";
import { parseOnePux } from "./onePux";

export type { ParsedFile } from "./build";

/** Badami's own export. The backend reads it, because it can be encrypted. */
export class BadamiExport extends Error {
  constructor(readonly text: string) {
    super("This is a Badami export.");
  }
}

/** Programs write UTF-8, UTF-16 (KeePass, Excel), or the old Windows letters. */
export function decodeText(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

/** Read an export of a browser or password manager. Throws `BadamiExport` for Badami's own. */
export async function parseImport(bytes: Uint8Array): Promise<ParsedFile> {
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) return parseOnePux(bytes);
  // The end can be part of a password
  const text = decodeText(bytes).trimStart();
  if (!text) throw new Error("The file is empty.");
  if (!text.startsWith("{") && !text.startsWith("[")) return parseCsv(text);
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    // The message of JSON.parse can quote a part of the file
    throw new Error("The file is damaged or not complete. Export it again.");
  }
  if (typeof data === "object" && data !== null && String((data as { format?: unknown }).format).startsWith("badami")) {
    throw new BadamiExport(text);
  }
  if (isBitwarden(data)) return parseBitwarden(data);
  throw new Error("Badami doesn't know this file. Use a CSV file, a Bitwarden JSON, or a 1Password 1PUX.");
}
