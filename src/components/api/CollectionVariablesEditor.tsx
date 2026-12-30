import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useVariableDraft } from "@/hooks/useVariableDraft";
import { useApiStore } from "@/stores/apiStore";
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
    <Dialog
      open={open}
      onOpenChange={async (next) => {
        if (!next && (await draft.confirmLeave("the variables"))) onClose();
      }}
    >
      <DialogContent className="gap-0 overflow-hidden p-0 sm:max-w-2xl">
        <DialogHeader className="px-5 pt-5 pb-3">
          <DialogTitle className="truncate pr-8">Variables of {name}</DialogTitle>
          <DialogDescription className="text-[13px]">
            Every request in the collection can use them as{" "}
            <code className="rounded-md bg-track px-1 font-mono text-xs">{"{{NAME}}"}</code>. When an
            environment has a variable with the same name, that one is used.
          </DialogDescription>
        </DialogHeader>
        <VariableTable title="Variables" draft={draft} onClose={onClose} />
      </DialogContent>
    </Dialog>
  );
}
