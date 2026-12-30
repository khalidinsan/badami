import { toast } from "sonner";

/** The untouched cause, for "Copy details". Empty when there is none. */
export function rawErrorText(err: unknown): string {
  const text =
    err instanceof Error ? err.message : typeof err === "string" ? err : (JSON.stringify(err) ?? "");
  return text.replace(/^(Error: )+/, "").trim();
}

/** Readable text of anything thrown. Rust commands reject with plain strings. */
export function errorText(err: unknown): string {
  const plain = rawErrorText(err);
  if (plain === "VAULT_LOCKED") return "The vault is locked. Unlock it in Credentials, then try again.";
  if (plain === "VAULT_PENDING") {
    return "The last change of the vault isn't checked yet. Open Credentials and check it first.";
  }
  if (plain === "VAULT_DOWNGRADED" || plain === "VAULT_STALE_COPY") {
    return "The vault is closed, because its data looks older than what this computer knows. See Credentials.";
  }
  // SQLite, for Badami's own data and for a database file of the user
  if (/\bdatabase (table )?is locked\b|\bSQLITE_BUSY\b|\(code: 5\)/i.test(plain)) {
    return "Another program is using this data. It is safe. Try again in a moment.";
  }
  return plain || "Something went wrong.";
}

/**
 * Report a failed action: what failed as the title, why as the description.
 * Pass `retry` when trying again can help.
 */
export function toastError(title: string, err: unknown, retry?: () => void) {
  console.error(title, err);
  toast.error(title, {
    // Several screens can hit the same failure at once; say it once.
    id: title,
    description: errorText(err),
    action: retry && { label: "Try again", onClick: retry },
  });
}
