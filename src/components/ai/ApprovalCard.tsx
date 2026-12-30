import { useId, useRef, useState, type ClipboardEvent } from "react";
import { ShieldQuestion, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { Approval, ApprovalInput } from "@/lib/aiTools/types";
import { cn } from "@/lib/utils";

/** A click this soon was meant for the card that was here before. */
const TOO_SOON_MS = 400;

export type ApprovalAnswer = { inputs: Record<string, string>; remember: boolean } | null;

/**
 * Asks before a tool runs. It never takes the focus, so that typing or Enter
 * in another field can't allow anything.
 */
export function ApprovalCard({
  approval,
  onAnswer,
}: {
  approval: Approval;
  onAnswer: (answer: ApprovalAnswer) => void;
}) {
  const { title, description, code, confirmLabel, destructive, inputs = [], remember } = approval;
  const [values, setValues] = useState<Record<string, string>>({});
  const [rememberIt, setRememberIt] = useState(false);
  const [shownAt] = useState(() => Date.now());
  const answered = useRef(false);
  const fieldId = useId();
  const missing = inputs.some(({ key, optional }) => !optional && !values[key]?.trim());
  const Icon = destructive ? TriangleAlert : ShieldQuestion;

  const answer = (result: ApprovalAnswer) => {
    if (answered.current) return;
    answered.current = true;
    onAnswer(result);
  };

  const allow = () => {
    if (missing || Date.now() - shownAt < TOO_SOON_MS) return;
    answer({ inputs: values, remember: !!remember && rememberIt });
  };

  return (
    <form
      aria-labelledby={`${fieldId}-title`}
      onSubmit={(e) => {
        e.preventDefault();
        if (!destructive) allow();
      }}
      className={cn(
        "space-y-3 rounded-lg border bg-card px-3.5 py-3 text-card-foreground shadow-sm",
        destructive ? "border-destructive/50" : "border-primary/40",
      )}
    >
      <div role="alert" className="flex gap-2.5">
        <Icon
          className={cn("mt-0.5 h-4 w-4 shrink-0", destructive ? "text-destructive" : "text-primary")}
          aria-hidden
        />
        <div className="min-w-0 space-y-1">
          <p id={`${fieldId}-title`} className="break-words text-sm font-medium">
            {title}
          </p>
          {description && (
            <p className="whitespace-pre-wrap break-words text-xs text-muted-foreground">
              {description}
            </p>
          )}
        </div>
      </div>

      {code && (
        <pre
          tabIndex={0}
          aria-label="What will run"
          className="max-h-64 overflow-y-auto whitespace-pre-wrap rounded-md border border-border/60 bg-muted/40 px-3 py-2 font-mono text-xs leading-relaxed [overflow-wrap:anywhere]"
        >
          {code}
        </pre>
      )}

      {inputs.map((input) => (
        <div key={input.key} className="space-y-1">
          <label htmlFor={`${fieldId}-${input.key}`} className="text-xs font-medium">
            {input.label}
            {input.optional && (
              <span className="font-normal text-muted-foreground"> (optional)</span>
            )}
          </label>
          <Field
            id={`${fieldId}-${input.key}`}
            input={input}
            value={values[input.key] ?? ""}
            onChange={(value) => setValues((v) => ({ ...v, [input.key]: value }))}
          />
        </div>
      ))}
      {inputs.some((input) => input.secret) && (
        <p className="text-[11px] text-muted-foreground">
          Badami uses this directly. The AI never sees it.
        </p>
      )}

      {remember && (
        <label className="flex items-center gap-2 text-xs">
          <Checkbox
            checked={rememberIt}
            onCheckedChange={(checked) => setRememberIt(checked === true)}
          />
          {remember.label}
        </label>
      )}

      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" size="sm" variant="outline" onClick={() => answer(null)}>
          Refuse
        </Button>
        <Button
          type={destructive ? "button" : "submit"}
          size="sm"
          variant={destructive ? "destructive" : "default"}
          onClick={destructive ? allow : undefined}
          disabled={missing}
          className="h-auto min-h-8 max-w-full whitespace-normal"
        >
          {confirmLabel}
        </Button>
      </div>
    </form>
  );
}

function Field({
  id,
  input: { secret, optional },
  value,
  onChange,
}: {
  id: string;
  input: ApprovalInput;
  value: string;
  onChange: (value: string) => void;
}) {
  const [multiline, setMultiline] = useState(false);
  const shared = {
    id,
    value,
    required: !optional,
    autoComplete: "off",
    autoCapitalize: "off",
    spellCheck: false,
  };

  // A password field drops line breaks, which would ruin a private key.
  const handlePaste = (e: ClipboardEvent<HTMLInputElement>) => {
    const text = e.clipboardData.getData("text");
    if (!text.trim().includes("\n")) return;
    e.preventDefault();
    setMultiline(true);
    onChange(text);
  };

  if (multiline) {
    return (
      <Textarea
        {...shared}
        autoFocus
        onChange={(e) => {
          onChange(e.target.value);
          if (!e.target.value) setMultiline(false);
        }}
        className={cn(
          "max-h-32 font-mono text-xs md:text-xs",
          secret && "[-webkit-text-security:disc]",
        )}
      />
    );
  }
  return (
    <Input
      {...shared}
      type={secret ? "password" : "text"}
      onChange={(e) => onChange(e.target.value)}
      onPaste={handlePaste}
      className="h-8 text-xs md:text-xs"
    />
  );
}
