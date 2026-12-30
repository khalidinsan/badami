import { useState, type ReactNode } from "react";
import { Dialog, DialogBody, DialogContent, DialogHead } from "@/components/ui/dialog";
import { StepSlide } from "@/components/ui/motion";
import type { IconLike } from "@/components/ui/plate";
import type { ApiVariable } from "@/db/queries/api";
import type { useVariableDraft } from "@/hooks/useVariableDraft";
import { CredentialPage } from "./CredentialPicker";
import { VariableFoot } from "./VariableTable";

/** Taller than the dialog lets it be, so the body takes what is left */
const FILL = 2000;

/** The frame around variables: of a collection, or of the environments beside their names. */
export function VariableDialog({
  open,
  onClose,
  draft,
  name,
  icon,
  title,
  description,
  onEscape,
  children,
}: {
  open: boolean;
  onClose: () => void;
  draft: ReturnType<typeof useVariableDraft>;
  /** What the question before leaving calls it */
  name: string;
  icon: IconLike;
  title: string;
  description: ReactNode;
  /** True when Escape only ended something inside */
  onEscape?: () => boolean;
  /** `link` opens the credentials for a variable */
  children: (link: (variable: ApiVariable) => void) => ReactNode;
}) {
  /** The variable that gets a credential */
  const [linking, setLinking] = useState<ApiVariable | null>(null);
  const [chosenId, setChosenId] = useState<string | null>(null);
  const endLinking = () => {
    setLinking(null);
    setChosenId(null);
  };
  const leave = async () => {
    if (!(await draft.confirmLeave(name))) return;
    endLinking();
    onClose();
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !next && void leave()}>
      <DialogContent
        size="xl"
        stay
        className="h-[520px]"
        onEscapeKeyDown={(e) => {
          if (linking) {
            e.preventDefault();
            if (chosenId) setChosenId(null);
            else endLinking();
          } else if (onEscape?.()) e.preventDefault();
        }}
      >
        <StepSlide step={linking ? 1 : 0} className="flex min-h-0 flex-1 flex-col">
          {linking ? (
            <CredentialPage
              purpose={`For the value of ${linking.var_key || "this variable"}.`}
              backLabel="Back to the variables"
              height={FILL}
              chosenId={chosenId}
              onChoose={setChosenId}
              onLeave={endLinking}
              onSelect={(credential, field) => {
                draft.update(linking.id, { credential_id: credential.id, credential_field: field, plain_value: null });
                endLinking();
              }}
            />
          ) : (
            <>
              <DialogHead lead={icon} title={title} description={description} />
              <DialogBody height={FILL}>{children(setLinking)}</DialogBody>
              <VariableFoot draft={draft} onLeave={() => void leave()} onSaved={onClose} />
            </>
          )}
        </StepSlide>
      </DialogContent>
    </Dialog>
  );
}
