import { useLayoutEffect, useRef } from "react";
import { cn } from "@/lib/utils";

interface TitleFieldProps {
  value: string;
  onChange: (value: string) => void;
  onBlur: () => void;
  label: string;
  placeholder?: string;
  /** Sets the size of the text */
  className?: string;
}

/** A title on as many lines as it needs, so a long one can be read whole. */
export function TitleField({ value, onChange, onBlur, label, placeholder = label, className }: TitleFieldProps) {
  const ref = useRef<HTMLTextAreaElement>(null);

  const fit = () => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  };
  useLayoutEffect(fit, [value]);
  // The lines break somewhere else when the panel around it changes its width.
  useLayoutEffect(() => {
    let width = 0;
    const observer = new ResizeObserver(([{ contentRect }]) => {
      if (contentRect.width === width) return;
      width = contentRect.width;
      fit();
    });
    if (ref.current) observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);

  return (
    <textarea
      ref={ref}
      rows={1}
      value={value}
      onChange={(e) => onChange(e.target.value.replace(/\s*\n\s*/g, " "))}
      onBlur={onBlur}
      onKeyDown={(e) => {
        if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
        e.preventDefault();
        e.currentTarget.blur();
      }}
      placeholder={placeholder}
      aria-label={label}
      className={cn(
        "block w-full shrink-0 resize-none overflow-hidden bg-transparent font-display font-bold break-words outline-none placeholder:text-muted-foreground",
        className,
      )}
    />
  );
}
