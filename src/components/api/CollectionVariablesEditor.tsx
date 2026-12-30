import { Braces } from "lucide-react";
import { useVariableDraft } from "@/hooks/useVariableDraft";
import { useApiStore } from "@/stores/apiStore";
import { VariableDialog } from "./VariableDialog";
import { VariableTable } from "./VariableTable";

interface CollectionVariablesEditorProps {
  open: boolean;
  onClose: () => void;
  collectionId: string;
}

export function CollectionVariablesEditor({
  open,
  onClose,
  collectionId,
}: CollectionVariablesEditorProps) {
  const name = useApiStore((s) => s.collections.find((c) => c.id === collectionId)?.name ?? "");
  const draft = useVariableDraft({ kind: "collection", id: collectionId }, open);

  return (
    <VariableDialog
      open={open}
      onClose={onClose}
      draft={draft}
      name="the variables"
      icon={Braces}
      title="Collection variables"
      description={
        <>
          {name}. Write <code className="rounded-md bg-track px-1 font-mono text-xs">{"{{name}}"}</code> to use one. An
          environment with the same name wins.
        </>
      }
    >
      {(link) => <VariableTable title="Variables" draft={draft} onLink={link} />}
    </VariableDialog>
  );
}
