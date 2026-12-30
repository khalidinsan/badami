import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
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
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { splitVariables } from "@/lib/apiVariables";
import { cn } from "@/lib/utils";
import type { HttpMethod } from "@/types/api";
import { HTTP_METHODS } from "@/types/api";
import { BadgeSlot, METHOD_WORDS, MethodBadge } from "./badges";

export interface VariableInfo {
  source: "environment" | "collection";
  /** Where it comes from: "from Local" */
  from: string;
  /** What to show for it, never the value of a secret. Null when it is empty. */
  value: string | null;
}

interface UrlBarProps {
  method: HttpMethod;
  url: string;
  sending: boolean;
  /** Variables the request can use. Null while they are loading. */
  variables: Map<string, VariableInfo> | null;
  environmentName: string | undefined;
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

interface VariableTip {
  kind: keyof typeof TOKEN_COLORS;
  name: string;
  from: string;
  value: string | null;
}

function describeVariable(name: string, { variables, environmentName }: Pick<UrlBarProps, "variables" | "environmentName">): VariableTip {
  if (name.startsWith("CRED:")) {
    return { kind: "credential", name: "Linked credential", from: "from Credentials", value: "Hidden" };
  }
  if (!variables) return { kind: "loading", name, from: "", value: "Loading" };
  const info = variables.get(name);
  return info
    ? { kind: info.source, name, from: info.from, value: info.value }
    : {
        kind: "unresolved",
        name,
        from: environmentName ? `not in ${environmentName}, not in the collection` : "in no environment",
        value: null,
      };
}

export function UrlBar({
  method,
  url,
  sending,
  variables,
  environmentName,
  onMethodChange,
  onUrlChange,
  onSend,
  onCancel,
}: UrlBarProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  /** The variable under the pointer, or else the one the caret is in */
  const [pointed, setPointed] = useState<number | null>(null);
  const [caret, setCaret] = useState<number | null>(null);
  const [place, setPlace] = useState({ left: 0, width: 0 });

  const tokens = useMemo(() => {
    let at = 0;
    return splitVariables(url).map(({ text, name }) => {
      const start = at;
      at += text.length;
      return { text, start, end: at, tip: name ? describeVariable(name, { variables, environmentName }) : null };
    });
  }, [url, variables, environmentName]);
  const hasTokens = tokens.some((t) => t.tip);
  const segments = useMemo(
    () =>
      hasTokens
        ? tokens.map(({ text, tip }, i) =>
            tip ? (
              <span key={i} data-token={i} className={`-mx-0.5 rounded-sm px-0.5 ${TOKEN_COLORS[tip.kind]}`}>
                {text}
              </span>
            ) : (
              <span key={i}>{text}</span>
            ),
          )
        : null,
    [tokens, hasTokens],
  );
  const shown = pointed ?? caret;
  const tip = shown === null ? null : (tokens[shown]?.tip ?? null);

  /** Keep the highlights under the text of a long URL. */
  const syncScroll = () => {
    if (overlayRef.current && inputRef.current) {
      overlayRef.current.scrollLeft = inputRef.current.scrollLeft;
    }
  };
  useLayoutEffect(syncScroll, [segments]);

  // The highlights let the mouse through, so that clicks reach the text field.
  const tokenAt = (e: React.MouseEvent) => {
    for (const token of overlayRef.current?.querySelectorAll<HTMLElement>("[data-token]") ?? []) {
      const rect = token.getBoundingClientRect();
      if (e.clientX >= rect.left && e.clientX <= rect.right) return Number(token.dataset.token);
    }
    return null;
  };
  const followCaret = () => {
    const input = inputRef.current;
    const at = document.activeElement === input ? input?.selectionStart : null;
    const inside =
      at === null || at === undefined || input?.selectionEnd !== at
        ? -1
        : tokens.findIndex((t) => t.tip && at > t.start && at < t.end);
    setCaret(inside < 0 ? null : inside);
  };
  useEffect(followCaret, [tokens]); // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    const token = overlayRef.current?.querySelector(`[data-token="${shown}"]`)?.getBoundingClientRect();
    const field = inputRef.current?.getBoundingClientRect();
    if (token && field) setPlace({ left: token.left - field.left, width: token.width });
  }, [shown, segments]);

  return (
    <div className="elev-card flex h-14 shrink-0 items-center gap-1 rounded-full bg-card px-2.5 transition-shadow focus-within:ring-2 focus-within:ring-ring/40">
      <Select value={method} onValueChange={(v) => onMethodChange(v as HttpMethod)}>
        <SelectTrigger
          className="shrink-0 gap-1 rounded-full border-transparent bg-transparent pr-2 pl-1.5 hover:bg-well dark:bg-transparent"
          aria-label="HTTP method"
        >
          <SelectValue>
            <MethodBadge method={method} />
          </SelectValue>
        </SelectTrigger>
        <SelectContent>
          {HTTP_METHODS.map((m) => (
            <SelectItem
              key={m}
              value={m}
              icon={
                <BadgeSlot>
                  <MethodBadge method={m} />
                </BadgeSlot>
              }
            >
              {METHOD_WORDS[m]}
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
          onSelect={followCaret}
          onBlur={() => setCaret(null)}
          onMouseMove={(e) => setPointed(tokenAt(e))}
          onMouseLeave={() => setPointed(null)}
          aria-describedby={caret !== null ? "url-variable" : undefined}
          placeholder="https://api.example.com/endpoint"
          aria-label="Request URL"
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          className="h-9 w-full bg-transparent px-2 font-mono text-[13px] outline-none placeholder:text-muted-foreground"
        />
        <Tooltip open={tip !== null}>
          <TooltipTrigger asChild>
            <span
              aria-hidden
              tabIndex={-1}
              className="pointer-events-none absolute inset-y-1"
              style={{ left: place.left, width: place.width }}
            />
          </TooltipTrigger>
          {tip && (
            <TooltipContent key={shown} side="bottom" align="start" className="block">
              <span id={caret !== null ? "url-variable" : undefined}>
                <span className="font-mono">{tip.name}</span>{" "}
                <span className="font-normal text-on-night-2">{tip.from}</span>
                <span
                  className={cn(
                    "mt-0.5 block font-mono font-normal [overflow-wrap:anywhere]",
                    tip.value === null && "text-[#ffc98f]",
                  )}
                >
                  {tip.value ?? "No value"}
                </span>
              </span>
            </TooltipContent>
          )}
        </Tooltip>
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
