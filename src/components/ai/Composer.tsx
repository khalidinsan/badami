import { useLayoutEffect, useRef, type RefObject } from "react";
import { ArrowUp, ChevronDown, EyeOff, Settings, Square, X } from "lucide-react";
import { useTabActive } from "@/components/layout/TabActive";
import { openSettings } from "@/components/settings/openSettings";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  findProvider,
  getAiConfig,
  modelLabel,
  modelProblem,
  parseModelRef,
  type AiConfig,
} from "@/lib/aiProviders";
import { cn } from "@/lib/utils";
import { resolveModel, useAiChatStore } from "@/stores/aiChatStore";
import { useAiWidgetStore } from "@/stores/aiWidgetStore";
import { useSettingsStore } from "@/stores/settingsStore";
import { useOpenView, type OpenView } from "./openView";

/** The same chat can be on its page and in the widget at once. */
export function useComposerId(id: string) {
  const { tabId } = useTabActive();
  return `ai-composer-${tabId ?? "widget"}-${id}`;
}

/** The model of a chat, and why it can't be used if there is a reason. */
export function useChatModel(id: string) {
  const picked = useAiChatStore((s) => s.chats[id].model);
  const { getSetting } = useSettingsStore();
  const config = getAiConfig(getSetting);
  const model = resolveModel(config, picked);
  return { config, model, problem: modelProblem(config, model) };
}

/** Let a textarea grow with its text, up to `max` pixels. */
export function useAutoHeight(ref: RefObject<HTMLTextAreaElement | null>, text: string, max: number) {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, max)}px`;
  }, [ref, text, max]);
}

export function SettingsButton() {
  return (
    <Button
      size="sm"
      variant="outline"
      onClick={() => openSettings("ai")}
    >
      <Settings />
      Open AI settings
    </Button>
  );
}

export function Composer({ id, compact }: { id: string; compact?: boolean }) {
  const composerId = useComposerId(id);
  const draft = useAiChatStore((s) => s.chats[id].draft);
  const running = useAiChatStore((s) => !!s.chats[id].run);
  const stopping = useAiChatStore((s) => !!s.chats[id].run?.stopping);
  const blocked = useAiChatStore((s) => s.chats[id].load !== "ready" || s.chats[id].deleting);
  const { setDraft, send, stop } = useAiChatStore.getState();
  const { config, model, problem } = useChatModel(id);
  const canSend = !!draft.trim() && !running && !blocked && !problem;

  const view = useOpenView();
  const inputRef = useRef<HTMLTextAreaElement>(null);
  useAutoHeight(inputRef, draft, 120);

  const handleSend = () => {
    if (!canSend) return;
    void send(id);
    inputRef.current?.focus();
  };

  return (
    <div className={cn("shrink-0", compact && "p-3.5 pt-2")}>
      {problem && (
        <div className="mb-2 flex items-center justify-between gap-3 rounded-2xl bg-warning-soft px-3.5 py-2.5 text-xs text-warning-ink">
          <span>{problem}. Set it up in Settings to start chatting.</span>
          <SettingsButton />
        </div>
      )}
      <div
        className={cn(
          "transition-[border-color] duration-150",
          compact
            ? "rounded-2xl border border-input bg-card p-2 focus-within:border-ring"
            : "glass rounded-3xl p-2.5",
        )}
      >
        <textarea
          ref={inputRef}
          id={composerId}
          data-ai-composer
          value={draft}
          onChange={(e) => setDraft(id, e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              handleSend();
            }
          }}
          placeholder={
            running
              ? "Write your next message"
              : view?.shared
                ? "Ask about this page"
                : "Ask, or say what to do"
          }
          aria-label="Message"
          className="block w-full resize-none bg-transparent px-2 py-1.5 text-sm outline-none placeholder:text-muted-foreground"
          rows={1}
          autoFocus
        />
        <div className="mt-1 flex items-center gap-2">
          {view && <ViewChip view={view} />}
          {model && <ModelPicker id={id} config={config} model={model} />}
          {!compact && (
            <span className="ml-auto hidden truncate text-xs text-muted-foreground lg:block">
              Enter to send, Shift+Enter for a new line
            </span>
          )}
          <Button
            size="icon"
            className={cn("shrink-0", compact ? "ml-auto" : "max-lg:ml-auto")}
            onClick={running ? () => stop(id) : handleSend}
            disabled={running ? stopping : !canSend}
            aria-label={running ? (stopping ? "Stopping" : "Stop generating") : "Send message"}
            title={running ? (stopping ? "Stopping" : "Stop") : "Send"}
          >
            {!running ? <ArrowUp /> : stopping ? <Spinner /> : <Square className="size-3.5" />}
          </Button>
        </div>
      </div>
    </div>
  );
}

/** Shows what the assistant is told about the screen, and turns it off. */
function ViewChip({ view: { shared, name, icon: Icon } }: { view: OpenView }) {
  return (
    <button
      type="button"
      aria-pressed={shared}
      aria-label={shared ? `Sharing ${name}` : "Share what you have open"}
      onClick={() => useAiWidgetStore.getState().setShareView(!shared)}
      title={
        shared
          ? `The assistant knows that you have ${name} open. Click to stop sharing it.`
          : "The assistant doesn't know what you have open. Click to share it."
      }
      className={cn(
        "flex h-7 max-w-[50%] min-w-0 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium transition-[color,background-color,transform] duration-150 active:scale-[0.97]",
        shared
          ? "bg-blue-soft text-blue-ink"
          : "bg-track text-muted-foreground hover:text-foreground",
      )}
    >
      {shared ? (
        <Icon className="size-3.5 shrink-0" aria-hidden />
      ) : (
        <EyeOff className="size-3.5 shrink-0" aria-hidden />
      )}
      <span className="truncate">{shared ? name : "Not shared"}</span>
      {shared && <X className="size-3 shrink-0 opacity-70" aria-hidden />}
    </button>
  );
}

function ModelPicker({ id, config, model }: { id: string; config: AiConfig; model: string }) {
  const pickModel = useAiChatStore((s) => s.pickModel);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={`Model: ${modelLabel(model)}`}
        title={`${findProvider(config, model)?.name}: ${modelLabel(model)}`}
        className="flex h-7 min-w-0 items-center gap-1 rounded-full px-2 text-xs font-medium text-ink-2 transition-colors outline-none hover:bg-track hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
      >
        <span className="truncate">{modelLabel(model)}</span>
        <ChevronDown className="h-3 w-3 shrink-0" />
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" className="max-h-[320px] w-[240px]">
        <DropdownMenuRadioGroup value={model} onValueChange={(ref) => pickModel(id, ref)}>
          {config.providers.map((provider) => {
            const models = config.activeModels.filter(
              (ref) => parseModelRef(ref).providerId === provider.id,
            );
            if (models.length === 0) return null;
            return (
              <div key={provider.id}>
                <DropdownMenuLabel className="truncate py-1 text-[11px] font-semibold text-muted-foreground">
                  {provider.name}
                </DropdownMenuLabel>
                {models.map((ref) => (
                  <DropdownMenuRadioItem
                    key={ref}
                    value={ref}
                    title={parseModelRef(ref).model}
                  >
                    <span className="truncate">{modelLabel(ref)}</span>
                  </DropdownMenuRadioItem>
                ))}
              </div>
            );
          })}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
