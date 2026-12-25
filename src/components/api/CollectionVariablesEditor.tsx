import { Info, Variable } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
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
      <DialogContent className="gap-0 p-0 sm:max-w-2xl" aria-describedby={undefined}>
        <DialogHeader className="border-b border-border/50 px-4 py-3">
          <DialogTitle className="flex items-center gap-2 pr-6 text-sm">
            <Variable className="h-4 w-4 shrink-0" />
            <span className="truncate">Collection variables of {name}</span>
          </DialogTitle>
        </DialogHeader>
        <div className="mx-4 my-3 flex items-start gap-2 rounded-lg bg-[#007AFF]/10 px-3 py-2">
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#007AFF]" />
          <p className="text-[11px] leading-relaxed text-muted-foreground">
            Collection variables are always active and used as{" "}
            <code className="rounded bg-muted px-1">{"{{variable}}"}</code> in URLs, headers, and
            body. Environment variables override these if the same key exists.
          </p>
        </div>
        <VariableTable title="Variables" draft={draft} onClose={onClose} />
      </DialogContent>
    </Dialog>
  );
}
