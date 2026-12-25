import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Send, Loader2 } from "lucide-react";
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
import { HTTP_METHODS, METHOD_COLORS } from "@/types/api";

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

const TOKEN_COLORS = {
  environment: "bg-green-500/20 text-green-400",
  collection: "bg-purple-500/20 text-purple-400",
  credential: "bg-blue-500/20 text-blue-400",
  unresolved: "bg-red-500/20 text-red-400",
  loading: "bg-muted text-muted-foreground",
};

function describeVariable(name: string, variables: UrlBarProps["variables"]) {
  if (name.startsWith("CRED:")) return { kind: "credential", label: "Linked credential" } as const;
  if (!variables) return { kind: "loading", label: "Loading variables..." } as const;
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
          className={`-mx-0.5 rounded px-0.5 ${TOKEN_COLORS[kind]}`}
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
    <div className="flex items-center gap-2">
      <Select value={method} onValueChange={(v) => onMethodChange(v as HttpMethod)}>
        <SelectTrigger
          className="h-9 w-[110px] shrink-0 border-white/10 bg-white/5 text-xs font-bold"
          style={{ color: METHOD_COLORS[method] }}
          aria-label="HTTP method"
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {HTTP_METHODS.map((m) => (
            <SelectItem key={m} value={m}>
              <span className="font-bold" style={{ color: METHOD_COLORS[m] }}>
                {m}
              </span>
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
            className="pointer-events-none absolute inset-x-3 inset-y-0 flex items-center overflow-hidden whitespace-pre font-mono text-sm text-transparent"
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
          className="h-9 w-full rounded-md border border-white/10 bg-white/5 px-3 font-mono text-sm outline-none focus:ring-1 focus:ring-[#007AFF]"
        />
        {tooltip &&
          createPortal(
            <span
              className="pointer-events-none fixed z-[9999] max-w-[260px] -translate-y-full truncate rounded bg-popover px-2 py-1 text-[11px] text-popover-foreground shadow-lg ring-1 ring-border/50"
              style={{ top: tooltip.top, left: tooltip.left }}
            >
              {tooltip.label}
            </span>,
            document.body,
          )}
      </div>

      {sending ? (
        <Button
          size="sm"
          variant="destructive"
          className="h-9 gap-1.5 px-4"
          onClick={onCancel}
        >
          <Loader2 className="h-4 w-4 animate-spin" />
          Cancel
        </Button>
      ) : (
        <Button
          size="sm"
          className="h-9 gap-1.5 bg-[#007AFF] px-4 text-white hover:bg-[#0066DD]"
          onClick={onSend}
        >
          <Send className="h-4 w-4" />
          Send
        </Button>
      )}
    </div>
  );
}
