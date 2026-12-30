import { useId, useState, type ComponentProps, type ReactNode } from "react";
import { Eye, EyeOff, Search, X } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Collapse } from "@/components/ui/motion";
import { cn } from "@/lib/utils";

/** Goes on the control of a `Field` */
export interface FieldControl {
  id: string;
  "aria-invalid": true | undefined;
  "aria-describedby": string | undefined;
}

/** Label, control, and what is wrong with it. The error takes the place of the hint. */
export function Field({
  label,
  optional,
  hint,
  error,
  aside,
  className,
  children,
}: {
  label: ReactNode;
  optional?: boolean;
  hint?: ReactNode;
  error?: ReactNode;
  /** At the right of the label, such as a link */
  aside?: ReactNode;
  className?: string;
  children: (control: FieldControl) => ReactNode;
}) {
  const id = useId();
  const [shownError, setShownError] = useState(error);
  if (error && error !== shownError) setShownError(error);
  return (
    <div className={cn("min-w-0", className)}>
      <div className="mb-1.5 flex items-center gap-1.5 text-xs leading-4">
        <label htmlFor={id} className="font-medium text-ink-2">{label}</label>
        {optional && <span className="text-muted-foreground">Optional</span>}
        {aside && <span className="ml-auto">{aside}</span>}
      </div>
      {children({
        id,
        "aria-invalid": error ? true : undefined,
        "aria-describedby": error || hint ? `${id}-note` : undefined,
      })}
      <div id={`${id}-note`} className="text-xs leading-4">
        <Collapse open={!!error}>
          <p role="alert" className="pt-1.5 text-danger-ink">{shownError}</p>
        </Collapse>
        {!error && hint && <p className="pt-1.5 text-muted-foreground">{hint}</p>}
      </div>
    </div>
  );
}

const INNER_BUTTON =
  "grid size-7 shrink-0 place-items-center rounded-lg text-muted-foreground outline-none hover:bg-track hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-4";

/** A password with an eye. `actions` stand before it, such as a generator or `CopyButton`. */
export function PasswordInput({ actions, className, ...props }: Omit<ComponentProps<"input">, "type"> & { actions?: ReactNode }) {
  const [visible, setVisible] = useState(false);
  return (
    <div className="relative">
      <Input
        autoComplete="off"
        spellCheck={false}
        {...props}
        type={visible ? "text" : "password"}
        className={cn(actions ? "pr-[76px]" : "pr-10", visible && "font-mono", className)}
      />
      <span className="absolute inset-y-0 right-1 flex items-center gap-0.5">
        {actions}
        <button
          type="button"
          aria-label={visible ? "Hide password" : "Show password"}
          aria-pressed={visible}
          onClick={() => setVisible(!visible)}
          className={INNER_BUTTON}
        >
          {visible ? <EyeOff /> : <Eye />}
        </button>
      </span>
    </div>
  );
}

/** Search in a list: Escape or the x clears it. */
export function SearchField({
  value,
  onChange,
  label,
  className,
  ...props
}: Omit<ComponentProps<"input">, "value" | "onChange"> & {
  value: string;
  onChange: (value: string) => void;
  /** For screen readers, and the placeholder when none is given */
  label: string;
}) {
  return (
    <div className={cn("relative", className)}>
      <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
      <Input
        placeholder={label}
        {...props}
        aria-label={label}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape" && value) {
            e.stopPropagation();
            e.preventDefault();
            onChange("");
          }
          props.onKeyDown?.(e);
        }}
        className="rounded-full pr-9 pl-9"
      />
      {value && (
        <button
          type="button"
          aria-label="Clear"
          onClick={(e) => {
            onChange("");
            e.currentTarget.parentElement?.querySelector("input")?.focus();
          }}
          className={cn(INNER_BUTTON, "absolute inset-y-1 right-1 rounded-full [&_svg]:size-3.5")}
        >
          <X />
        </button>
      )}
    </div>
  );
}
