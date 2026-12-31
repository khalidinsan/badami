import type { ComponentProps, ReactNode } from "react";
import { CircleAlert, Sparkles, X } from "lucide-react";
import { Collapse } from "@/components/ui/motion";
import { Segmented } from "@/components/ui/segmented";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import type { TidyState } from "./useTidy";

const StripButton = ({ className, ...props }: ComponentProps<"button">) => (
  <button
    type="button"
    {...props}
    className={cn(
      "h-7 shrink-0 rounded-full px-2.5 text-[13px] font-semibold outline-none hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring",
      className,
    )}
  />
);

const CloseStrip = ({ onClick }: { onClick: () => void }) => (
  <StripButton aria-label="Dismiss" onClick={onClick} className="-mr-1.5 grid w-7 place-items-center px-0">
    <X className="size-3.5" />
  </StripButton>
);

/** What Tidy up does right now, above the note. Nothing while there is nothing to say. */
export function TidyStrip({
  state,
  offer,
  onRun,
  onClose,
  onCompare,
  onPutBack,
}: {
  state: TidyState;
  /** Something long was pasted */
  offer: boolean;
  onRun: () => void;
  onClose: () => void;
  onCompare: (showing: "before" | "after") => void;
  onPutBack: () => void;
}) {
  let icon: ReactNode = <Sparkles />;
  let text: ReactNode = null;
  let actions: ReactNode = null;

  if (state.step === "working") {
    icon = <Spinner />;
    text = "Tidying up";
    actions = (
      // The text can't be edited now, so the keys go to the one thing that can be done
      <StripButton autoFocus onClick={onClose}>
        Stop
      </StripButton>
    );
  } else if (state.step === "failed") {
    icon = <CircleAlert />;
    text = (
      <>
        <span className="font-semibold">Couldn't tidy up.</span> {state.reason}
      </>
    );
    actions = (
      <>
        <StripButton onClick={onRun}>Try again</StripButton>
        <CloseStrip onClick={onClose} />
      </>
    );
  } else if (state.step === "done") {
    text = "Tidied up";
    actions = (
      <>
        <Segmented
          label="Version of the note"
          value={state.showing}
          onChange={onCompare}
          options={[
            { value: "before", label: "Before" },
            { value: "after", label: "After" },
          ]}
          className="h-8 bg-track shadow-none! [&_button]:h-[26px] [&_button]:px-3 [&_[aria-checked=true]>span:first-child]:bg-card"
        />
        <StripButton onClick={onPutBack} className="text-ink-2">
          Put back
        </StripButton>
      </>
    );
  } else if (offer) {
    text = "Pasted as a note. Want it neat?";
    actions = (
      <>
        <StripButton onClick={onRun}>Tidy up</StripButton>
        <CloseStrip onClick={onClose} />
      </>
    );
  }

  const isFailed = state.step === "failed";
  return (
    <Collapse open={text !== null} className="shrink-0">
      <div
        role={isFailed ? "alert" : "status"}
        className={cn(
          "flex min-h-11 items-center gap-3 px-5 py-1.5 text-[13px] leading-[18px] [&>svg]:size-4 [&>svg]:shrink-0",
          isFailed ? "bg-danger-soft text-danger-ink" : "bg-almond-soft text-almond-ink",
        )}
      >
        {icon}
        <p className="min-w-0 flex-1 [overflow-wrap:anywhere]">{text}</p>
        <div className="flex shrink-0 items-center gap-1.5">{actions}</div>
      </div>
    </Collapse>
  );
}
