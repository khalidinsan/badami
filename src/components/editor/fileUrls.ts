import { useEffect, useState } from "react";
import { rawErrorText } from "@/lib/errors";
import { parseStoredFileUrl, readStoredFile } from "@/lib/storedFiles";

// An empty picture. editor.css shows words in its place, by what is after the "#".
const STAND_IN = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

/** Makes the address of a stored file into one that a picture can load, until `release`. */
export function createFileUrls() {
  const urls = new Map<string, Promise<string>>();

  const open = async (address: string) => {
    try {
      return URL.createObjectURL(await readStoredFile(parseStoredFileUrl(address)!));
    } catch (err) {
      // It can be there the next time
      urls.delete(address);
      const isMissing = rawErrorText(err) === "FILE_MISSING";
      if (!isMissing) console.error("Couldn't read a stored file", err);
      return `${STAND_IN}#${isMissing ? "missing" : "unreadable"}`;
    }
  };

  return {
    resolve: async (address: string): Promise<string> => {
      if (!parseStoredFileUrl(address)) return address;
      const url = urls.get(address) ?? open(address);
      urls.set(address, url);
      return url;
    },
    release: () => {
      for (const url of urls.values()) void url.then(URL.revokeObjectURL);
      urls.clear();
    },
  };
}

/** `resolveFileUrl` for an editor. Its object URLs live as long as the component. */
export function useFileUrls() {
  const [files] = useState(() => ({ ...createFileUrls(), users: 0 }));
  useEffect(() => {
    files.users++;
    return () => {
      files.users--;
      // Strict mode takes it away and puts it back at once
      setTimeout(() => files.users === 0 && files.release());
    };
  }, [files]);
  return files.resolve;
}
