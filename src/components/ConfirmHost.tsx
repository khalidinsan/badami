import { useState } from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { useConfirmStore } from "@/lib/confirm";

/** Shows the questions asked through `confirmAction` and `askUnsaved`. Mount once per window. */
export function ConfirmHost() {
  const pending = useConfirmStore((s) => s.queue[0]);
  // Keep the text while the dialog animates out
  const [shown, setShown] = useState(pending);
  if (pending && pending !== shown) setShown(pending);
  if (!shown) return null;

  return (
    <AlertDialog
      open={!!pending}
      onOpenChange={(open) => {
        if (!open) pending?.resolve("cancel");
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{shown.title}</AlertDialogTitle>
          <AlertDialogDescription className="whitespace-pre-line break-words">
            {shown.description}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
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
