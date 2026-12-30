import { useState } from "react";
import { CircleQuestionMark, Trash2, TriangleAlert } from "lucide-react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { useConfirmStore } from "@/lib/confirm";
import { cn } from "@/lib/utils";

/** Shows the questions asked through `confirmAction` and `askUnsaved`. Mount once per window. */
export function ConfirmHost() {
  const pending = useConfirmStore((s) => s.queue[0]);
  // Keep the text while the dialog animates out
  const [shown, setShown] = useState(pending);
  if (pending && pending !== shown) setShown(pending);
  if (!shown) return null;

  const Icon = !shown.destructive
    ? CircleQuestionMark
    : /^(delete|remove|clear)\b/i.test(shown.confirmLabel)
      ? Trash2
      : TriangleAlert;

  return (
    <AlertDialog
      open={!!pending}
      onOpenChange={(open) => {
        if (!open) pending?.resolve("cancel");
      }}
    >
      <AlertDialogContent className="max-h-[calc(100vh-2rem)] grid-rows-[auto_minmax(0,1fr)_auto] data-[size=default]:sm:max-w-[440px]">
        <div className="flex items-center gap-3.5">
          <span
            className={cn(
              "grid size-11 shrink-0 place-items-center rounded-2xl",
              shown.destructive ? "bg-danger-soft text-danger-ink" : "bg-blue-soft text-blue-ink",
            )}
          >
            <Icon className="size-5" />
          </span>
          <AlertDialogTitle className="min-w-0 leading-6 [overflow-wrap:anywhere]">
            {shown.title}
          </AlertDialogTitle>
        </div>
        <AlertDialogDescription className="overflow-y-auto leading-5 break-words whitespace-pre-line text-ink-2 empty:hidden">
          {shown.description}
        </AlertDialogDescription>
        <AlertDialogFooter className="flex-row flex-wrap justify-end pt-1">
          <AlertDialogCancel>{shown.cancelLabel ?? "Cancel"}</AlertDialogCancel>
          {shown.altLabel && (
            <Button variant="outline" onClick={() => pending?.resolve("alt")}>
              {shown.altLabel}
            </Button>
          )}
          <AlertDialogAction
            variant={shown.destructive ? "destructive" : "default"}
            onClick={() => pending?.resolve("confirm")}
          >
            {shown.confirmLabel}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
