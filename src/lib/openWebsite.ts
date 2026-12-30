import { toastError } from "@/lib/errors";
import { openInOS } from "@/lib/osOpen";

/** An address as the browser needs it. Null when it isn't a web page, such as an app id. */
export function websiteUrl(address: string): string | null {
  const text = address.trim();
  try {
    const url = new URL(/^[a-z][\w+.-]*:\/\//i.test(text) ? text : `https://${text}`);
    return /^https?:$/.test(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

export async function openWebsite(address: string): Promise<void> {
  try {
    const url = websiteUrl(address);
    if (!url) throw new Error("The address isn't a web page. Edit the item to correct it.");
    await openInOS(url);
  } catch (err) {
    toastError("Couldn't open the website", err);
  }
}
