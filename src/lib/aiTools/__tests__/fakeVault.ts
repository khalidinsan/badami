import type { DatabaseSync } from "node:sqlite";

/** The migration that the vault commands need, after 008 */
export const VAULT_MIGRATION = "027_vault_v2";

/**
 * The commands of credentials.rs that read and throw away items, over a database without
 * a master password. Undefined for other commands.
 */
export function vaultCommand(
  sqlite: DatabaseSync,
  command: string,
  args: any,
  locked = false,
): unknown {
  const all = (sql: string, ...params: any[]) => sqlite.prepare(sql).all(...params) as any[];
  const item = (row: any) => ({
    ...row,
    urls: row.urls ? JSON.parse(row.urls) : row.url ? [{ url: row.url, match: "domain" }] : [],
    damaged: false,
  });
  const each = (ids: string[], sql: string) => ids.forEach((id) => sqlite.prepare(sql).run(id));
  if (command === "vault_init") {
    return { is_locked: locked, unreadable: 0, password_dropped: false, format: 1, damaged: 0, cleanup_pending: false };
  }
  if (command === "vault_pending_change") return null;
  const commands: Record<string, () => unknown> = {
    vault_list: () => all("SELECT * FROM credentials").map(item),
    credential_get: () => {
      const [row] = all("SELECT * FROM credentials WHERE id = ?", args.id);
      const rows = (table: string, order: string) =>
        all(`SELECT * FROM ${table} WHERE credential_id = ? ORDER BY ${order}`, args.id);
      return row
        ? {
            credential: item(row),
            fields: rows("credential_fields", "field_order").map((r) => ({ ...r, secret: r.encrypted_value })),
            env_vars: rows("credential_env_vars", "var_order").map((r) => ({ ...r, secret: r.encrypted_value })),
            totp: rows("credential_totp", "id").map((r) => ({ ...r, secret: r.encrypted_secret }))[0] ?? null,
          }
        : null;
    },
    credential_trash: () => each(args.ids, "UPDATE credentials SET deleted_at = 'now' WHERE id = ?") ?? null,
    credential_restore: () => each(args.ids, "UPDATE credentials SET deleted_at = NULL WHERE id = ?") ?? null,
    credential_purge: () =>
      each(args.ids, "DELETE FROM credentials WHERE id = ? AND deleted_at IS NOT NULL") ?? null,
  };
  if (!commands[command]) return undefined;
  if (locked) throw "VAULT_LOCKED";
  return commands[command]();
}
