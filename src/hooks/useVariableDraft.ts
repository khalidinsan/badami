import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { v4 as uuidv4 } from "uuid";
import { getVariables, type ApiVariable, type VariableOwner } from "@/db/queries/api";
import { askUnsaved } from "@/lib/confirm";
import { useApiStore } from "@/stores/apiStore";

const isBlank = (row: ApiVariable) =>
  !row.var_key.trim() && !row.plain_value && !row.credential_field;

const FIELDS = [
  "var_key",
  "plain_value",
  "credential_id",
  "credential_field",
  "is_secret",
  "enabled",
] as const;

/**
 * Edit the variables of an environment or collection. They are read again each
 * time the editor opens, and nothing is saved until `save`.
 */
export function useVariableDraft(owner: VariableOwner | null, open: boolean) {
  const kind = owner?.kind;
  const id = owner?.id;
  /** Null until loaded */
  const [rows, setRows] = useState<ApiVariable[] | null>(null);
  const [saved, setSaved] = useState<ApiVariable[]>([]);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [saving, setSaving] = useState(false);
  /** Why it could not be saved */
  const [saveError, setSaveError] = useState<unknown>(null);
  /** Save was pressed while a variable had no name */
  const [checked, setChecked] = useState(false);
  const savingRef = useRef(false);
  const latestLoad = useRef(0);

  const load = useCallback(async () => {
    const run = ++latestLoad.current;
    setRows(null);
    setSaved([]);
    setLoadError(null);
    setSaveError(null);
    setChecked(false);
    if (!open || !kind || !id) return;
    try {
      const loaded = await getVariables({ kind, id });
      if (run !== latestLoad.current) return;
      setSaved(loaded);
      setRows(loaded);
    } catch (err) {
      if (run === latestLoad.current) setLoadError(err);
    }
  }, [open, kind, id]);

  useEffect(() => {
    void load();
  }, [load]);

  const savedById = new Map(saved.map((row) => [row.id, row]));
  const changed = (rows ?? []).filter((row) => {
    const before = savedById.get(row.id);
    return before ? FIELDS.some((field) => before[field] !== row[field]) : !isBlank(row);
  });
  const keptIds = new Set(rows?.map((row) => row.id));
  const removedIds = rows ? saved.filter((row) => !keptIds.has(row.id)).map((row) => row.id) : [];
  const dirty = changed.length > 0 || removedIds.length > 0;

  const add = () =>
    setRows((current) => [
      ...(current ?? []),
      {
        id: uuidv4(),
        var_key: "",
        plain_value: "",
        credential_id: null,
        credential_field: null,
        is_secret: 0,
        enabled: 1,
      },
    ]);
  const update = (rowId: string, patch: Partial<ApiVariable>) =>
    setRows(
      (current) =>
        current?.map((row) => (row.id === rowId ? { ...row, ...patch } : row)) ?? current,
    );
  const remove = (rowId: string) => {
    const index = rows?.findIndex((row) => row.id === rowId) ?? -1;
    const row = rows?.[index];
    if (!row) return;
    setRows((current) => current?.filter((r) => r.id !== rowId) ?? current);
    if (isBlank(row)) return;
    const load = latestLoad.current;
    toast(row.var_key ? `“${row.var_key}” removed` : "Variable removed", {
      action: {
        label: "Undo",
        onClick: () => {
          // Another environment is open by now, or the editor is closed
          if (load !== latestLoad.current) return;
          setRows((current) => current && [...current.slice(0, index), row, ...current.slice(index)]);
        },
      },
    });
  };

  /** Resolves to false when the draft could not be saved. It stays as it is then. */
  const save = async (): Promise<boolean> => {
    if (!kind || !id || savingRef.current) return false;
    if (changed.some((row) => !row.var_key.trim())) {
      setChecked(true);
      return false;
    }
    if (!dirty) return true;
    savingRef.current = true;
    setSaving(true);
    setSaveError(null);
    try {
      await useApiStore.getState().saveVariables(
        { kind, id },
        changed.map((row) => ({ ...row, var_key: row.var_key.trim() })),
        removedIds,
      );
      setSaved((rows ?? []).filter((row) => !isBlank(row)));
      toast.success("Variables saved");
      return true;
    } catch (err) {
      console.error("Couldn't save the variables", err);
      setSaveError(err);
      return false;
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  /** Ask about unsaved changes. Resolves to whether the editor may leave them. */
  const confirmLeave = async (name: string): Promise<boolean> => {
    if (savingRef.current) return false;
    if (!dirty) return true;
    const answer = await askUnsaved(name);
    return answer === "save" ? save() : answer === "discard";
  };

  return { rows, loadError, dirty, saving, saveError, checked, reload: load, add, update, remove, save, confirmLeave };
}
