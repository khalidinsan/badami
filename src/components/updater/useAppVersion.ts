import { useEffect, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";

/** The version that runs now. Empty until it is known. */
export function useAppVersion(): string {
  const [version, setVersion] = useState("");
  useEffect(() => {
    getVersion().then(setVersion, (err) => console.error("Couldn't read the app version", err));
  }, []);
  return version;
}
