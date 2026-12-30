import type { AiToolCall } from "@/lib/aiClient";
import type { ToolChange } from "@/lib/aiTools/types";
import { useCredentialStore } from "@/stores/credentialStore";

// `ai_messages` is stored unencrypted and synced. With a master password, what the
// tools read from the vault must not end up there. The model has it for the current
// reply only. The backend cleans rows from before with the same texts.

const VAULT_TOOLS = new Set([
  "list_credentials",
  "get_credential",
  "save_credential",
  "delete_credential",
  "copy_credential_value",
  "get_vault_status",
  "lock_vault",
  "show_vault_unlock",
]);
/** They can show items of the vault, which only their result tells */
const MIXED_TOOLS = new Set(["search_all", "open_item", "list_notifications"]);
const VAULT_MARKS = ['"credential":{', "badami://credential/", '"type":"expiry"'];

const DONE_NOTE =
  "This was done. The details are not kept, because they came from the vault. Do not do it again.";
const READ_NOTE = "Not kept, because it came from the vault. Call the tool again if you need it.";
const FAILED_NOTE = "This did not work. The details are not kept, because they came from the vault.";

/** Unknown counts as yes, such as while the vault still opens. */
const isProtected = () => useCredentialStore.getState().vaultConfig?.has_master_password !== 0;

/** The calls as they are saved before they run. Null when they can be saved as they are. */
export function callsToStore(calls: AiToolCall[]): AiToolCall[] | null {
  const hidden = ({ function: { name } }: AiToolCall) => VAULT_TOOLS.has(name) || MIXED_TOOLS.has(name);
  if (!isProtected() || !calls.some(hidden)) return null;
  return calls.map((call) =>
    hidden(call) ? { ...call, function: { ...call.function, arguments: "{}" } } : call,
  );
}

/** Whether the arguments, the result, and the change of a call that ran must stay out of the chat. */
export function isFromVault({ function: { name, arguments: json } }: AiToolCall, result: string): boolean {
  if (!isProtected()) return false;
  if (VAULT_TOOLS.has(name)) return true;
  if (!MIXED_TOOLS.has(name)) return false;
  return (
    (name === "open_item" && json.includes("credential")) ||
    VAULT_MARKS.some((mark) => result.includes(mark))
  );
}

/** What is saved in place of a result from the vault. */
export function withoutVaultData(
  status: "done" | "failed" | "rejected",
  change: ToolChange | undefined,
): { content: string; change?: ToolChange } {
  if (status !== "done") return { content: JSON.stringify({ error: FAILED_NOTE }), change: change && USED };
  return change
    ? { content: JSON.stringify({ note: DONE_NOTE }), change: USED }
    : { content: JSON.stringify({ note: READ_NOTE }) };
}
const USED: ToolChange = { summary: "Used Credentials" };
