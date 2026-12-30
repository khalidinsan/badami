import { invoke } from "@tauri-apps/api/core";
import { join } from "@tauri-apps/api/path";
import { detectClientPlatform } from "@/lib/platform";

/** "notes.txt" as "notes 2.txt", the way a second download is named */
export function numbered(name: string, n: number): string {
  if (n < 2) return name;
  const dot = name.lastIndexOf(".");
  return dot > 0 ? `${name.slice(0, dot)} ${n}${name.slice(dot)}` : `${name} ${n}`;
}

/** A name from the server that is safe on this computer: no other folder, and allowed on Windows. */
const localName = (name: string) =>
  detectClientPlatform() === "windows" ? name.replace(/[\\/:*?"<>|]/g, "_") : name;

/** Paths in a local folder that aren't taken yet, in the order of the names. */
export async function freeLocalPaths(folder: string, names: string[]): Promise<string[]> {
  const result: string[] = [];
  // Linux tells "a" and "A" apart, macOS and Windows don't.
  const used = new Set<string>();
  let open = names.map((_, i) => i);
  for (let n = 1; open.length > 0; n++) {
    const paths = await Promise.all(open.map((i) => join(folder, numbered(localName(names[i]), n))));
    const found = await invoke<{ exists: boolean }[]>("inspect_local_paths", { paths });
    open = open.filter((i, at) => {
      const key = paths[at].toLowerCase();
      if (found[at].exists || used.has(key)) return true;
      used.add(key);
      result[i] = paths[at];
      return false;
    });
  }
  return result;
}
