import { useId, useRef, useState, type ClipboardEvent } from "react";
import { Check, ShieldAlert, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { PasswordInput } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Plate } from "@/components/ui/plate";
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
  const empty = inputs.filter(({ key, optional }) => !optional && !values[key]?.trim());
  const missing = empty.length > 0;
  const missingText = `Fill in ${empty.map((input) => `“${input.label}”`).join(" and ")} first`;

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
        "elev-card space-y-3 rounded-3xl border-[1.5px] bg-card p-4 text-card-foreground",
        destructive ? "border-danger" : "border-almond",
      )}
    >
      <div role="alert" className="flex items-center gap-3">
        <Plate
          icon={destructive ? Trash2 : ShieldAlert}
          tone={destructive ? "danger" : "almond"}
          size="md"
          className="motion-mark self-start"
        />
        <div className="min-w-0 space-y-0.5">
          <p id={`${fieldId}-title`} className="text-sm font-semibold break-words">
            {title}
          </p>
          {description && (
            <p className="text-xs break-words whitespace-pre-wrap text-muted-foreground">
              {description}
            </p>
          )}
        </div>
      </div>

      {code && (
        <pre
          tabIndex={0}
          aria-label="What will run"
          className="max-h-64 overflow-y-auto whitespace-pre-wrap bg-console rounded-xl px-3.5 py-2.5 font-mono text-xs text-[#dce6ff] leading-relaxed [overflow-wrap:anywhere]"
        >
          {code}
        </pre>
      )}

      {inputs.map((input) => (
        <div key={input.key} className="space-y-1">
          <label htmlFor={`${fieldId}-${input.key}`} className="flex gap-1.5 text-xs font-medium text-ink-2">
            {input.label}
            {input.optional && <span className="font-normal text-muted-foreground">Optional</span>}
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
        <p className="text-xs text-muted-foreground">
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

      <div className="flex flex-wrap items-center gap-2">
        <Button
          type={destructive ? "button" : "submit"}
          variant={destructive ? "danger" : "default"}
          onClick={destructive ? allow : undefined}
          disabled={missing}
          className="h-auto min-h-9 max-w-full whitespace-normal"
        >
          {!destructive && <Check aria-hidden />}
          {confirmLabel}
        </Button>
        <Button type="button" variant="ghost" onClick={() => answer(null)}>
          <X aria-hidden />
          Not now
        </Button>
        {missing && (
          <p className="ml-auto text-xs text-muted-foreground">{missingText}</p>
        )}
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
  const Control = secret ? PasswordInput : Input;
  return <Control {...shared} onChange={(e) => onChange(e.target.value)} onPaste={handlePaste} />;
}
