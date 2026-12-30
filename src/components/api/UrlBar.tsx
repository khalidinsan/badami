import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { motion } from "framer-motion";
import { Send, Square } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { splitVariables } from "@/lib/apiVariables";
import type { HttpMethod } from "@/types/api";
import { HTTP_METHODS } from "@/types/api";
import { MethodBadge } from "./badges";

export interface VariableInfo {
  source: "environment" | "collection";
  /** What to show for it, never the value of a secret */
  label: string;
}

interface UrlBarProps {
  method: HttpMethod;
  url: string;
  sending: boolean;
  /** Variables the request can use. Null while they are loading. */
  variables: Map<string, VariableInfo> | null;
  onMethodChange: (method: HttpMethod) => void;
  onUrlChange: (url: string) => void;
  onSend: () => void;
  onCancel: () => void;
}

/** See-through, so that the text cursor below them stays visible */
const TOKEN_COLORS = {
  environment: "bg-primary/15 text-blue-ink",
  collection: "bg-foreground/10 text-foreground",
  credential: "bg-almond/25 text-almond-ink",
  unresolved: "bg-danger/15 text-danger-ink",
  loading: "bg-foreground/5 text-muted-foreground",
};

function describeVariable(name: string, variables: UrlBarProps["variables"]) {
  if (name.startsWith("CRED:")) return { kind: "credential", label: "Linked credential" } as const;
  if (!variables) return { kind: "loading", label: "Loading variables" } as const;
  const info = variables.get(name);
  return info
    ? ({ kind: info.source, label: info.label } as const)
    : ({ kind: "unresolved", label: `${name} has no value` } as const);
}

export function UrlBar({
  method,
  url,
  sending,
  variables,
  onMethodChange,
  onUrlChange,
  onSend,
  onCancel,
}: UrlBarProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const [tooltip, setTooltip] = useState<{ label: string; top: number; left: number } | null>(null);

  const segments = useMemo(() => {
    const parts = splitVariables(url);
    if (!parts.some((part) => part.name)) return null;
    return parts.map(({ text, name }, i) => {
      if (!name) return <span key={i}>{text}</span>;
      const { kind, label } = describeVariable(name, variables);
      return (
        <span
          key={i}
          data-label={label}
          className={`-mx-0.5 rounded-sm px-0.5 ${TOKEN_COLORS[kind]}`}
        >
          {text}
        </span>
      );
    });
  }, [url, variables]);

  /** Keep the highlights under the text of a long URL. */
  const syncScroll = () => {
    if (overlayRef.current && inputRef.current) {
      overlayRef.current.scrollLeft = inputRef.current.scrollLeft;
    }
  };
  useLayoutEffect(syncScroll, [segments]);

  // The highlights let the mouse through, so that clicks reach the text field.
  const showTooltip = (e: React.MouseEvent) => {
    const tokens = overlayRef.current?.querySelectorAll<HTMLElement>("[data-label]") ?? [];
    for (const token of tokens) {
      const rect = token.getBoundingClientRect();
      if (e.clientX >= rect.left && e.clientX <= rect.right) {
        const label = token.dataset.label ?? "";
        if (tooltip?.label !== label || tooltip.left !== rect.left) {
          setTooltip({ label, top: rect.top - 4, left: rect.left });
        }
        return;
      }
    }
    if (tooltip) setTooltip(null);
  };

  return (
    <div className="elev-card flex h-14 shrink-0 items-center gap-1 rounded-full bg-card px-2.5 transition-shadow focus-within:ring-2 focus-within:ring-ring/40">
      <Select value={method} onValueChange={(v) => onMethodChange(v as HttpMethod)}>
        <SelectTrigger
          className="shrink-0 gap-1 rounded-full border-transparent bg-transparent pr-2 pl-1.5 hover:bg-well dark:bg-transparent"
          aria-label="HTTP method"
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {HTTP_METHODS.map((m) => (
            <SelectItem key={m} value={m}>
              <MethodBadge method={m} />
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      {/* URL input with highlight overlay */}
      <div className="relative min-w-0 flex-1">
        {segments && (
          <div
            ref={overlayRef}
            aria-hidden
            className="pointer-events-none absolute inset-x-2 inset-y-0 flex items-center overflow-hidden font-mono text-[13px] whitespace-pre text-transparent"
          >
            <span>{segments}</span>
          </div>
        )}
        <input
          ref={inputRef}
          value={url}
          onChange={(e) => onUrlChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") onSend();
          }}
          onScroll={syncScroll}
          onKeyUp={syncScroll}
          onMouseMove={showTooltip}
          onMouseLeave={() => setTooltip(null)}
          placeholder="https://api.example.com/endpoint"
          aria-label="Request URL"
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          className="h-9 w-full bg-transparent px-2 font-mono text-[13px] outline-none placeholder:text-muted-foreground"
        />
        {tooltip &&
          createPortal(
            <span
              className="elev-pop pointer-events-none fixed z-[9999] max-w-[260px] -translate-y-full truncate rounded-lg bg-popover px-2.5 py-1 text-xs text-popover-foreground"
              style={{ top: tooltip.top, left: tooltip.left }}
            >
              {tooltip.label}
            </span>,
            document.body,
          )}
      </div>

      {sending && (
        <motion.div
          initial={{ opacity: 0, x: 8 }}
          animate={{ opacity: 1, x: 0 }}
          transition={{ duration: 0.16, ease: "easeOut" }}
        >
          <Button variant="destructive" onClick={onCancel}>
            <Square className="size-3 fill-current" />
            Stop
          </Button>
        </motion.div>
      )}
      <Button
        loading={sending}
        onClick={onSend}
        className="ml-1 min-w-[84px] disabled:opacity-100"
      >
        <Send />
        {sending ? "Sending" : "Send"}
      </Button>
    </div>
  );
}
