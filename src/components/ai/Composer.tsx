import { useLayoutEffect, useRef, type RefObject } from "react";
import { ChevronDown, Eye, EyeOff, Loader2, Send, Settings, StopCircle } from "lucide-react";
import { useTabActive } from "@/components/layout/TabActive";
import { openSettings } from "@/components/settings/openSettings";
import { Button } from "@/components/ui/button";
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
import { useCurrentViewLabel } from "@/lib/currentView";
import { cn } from "@/lib/utils";
import { resolveModel, useAiChatStore } from "@/stores/aiChatStore";
import { useAiWidgetStore } from "@/stores/aiWidgetStore";
import { useSettingsStore } from "@/stores/settingsStore";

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
      className="h-7 gap-1.5 text-xs"
      onClick={() => openSettings("ai")}
    >
      <Settings className="h-3 w-3" />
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

  const inputRef = useRef<HTMLTextAreaElement>(null);
  useAutoHeight(inputRef, draft, 120);

  const handleSend = () => {
    if (!canSend) return;
    void send(id);
    inputRef.current?.focus();
  };

  return (
    <div className={cn("shrink-0 border-t border-border/40", compact ? "p-3" : "px-4 py-3")}>
      <ViewChip />
      {problem && (
        <div className="mb-2 flex items-center justify-between gap-3 text-xs text-muted-foreground">
          <span>{problem}. Set it up in Settings to start chatting.</span>
          <SettingsButton />
        </div>
      )}
      <div className="flex items-end gap-2">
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
            compact ? "Ask Badami AI" : "Type a message (Enter to send, Shift+Enter for a new line)"
          }
          aria-label="Message"
          className="flex-1 resize-none rounded-lg border border-border/60 bg-background px-3 py-2 text-sm outline-none placeholder:text-muted-foreground/40 focus:border-primary/50 focus:ring-1 focus:ring-primary/20"
          rows={1}
          autoFocus
        />
        {running ? (
          <Button
            size="icon"
            variant="outline"
            className="h-9 w-9 shrink-0"
            onClick={() => stop(id)}
            disabled={stopping}
            aria-label={stopping ? "Stopping" : "Stop generating"}
          >
            {stopping ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <StopCircle className="h-4 w-4 text-destructive" />
            )}
          </Button>
        ) : (
          <Button
            size="icon"
            className="h-9 w-9 shrink-0"
            onClick={handleSend}
            disabled={!canSend}
            aria-label="Send message"
          >
            <Send className="h-4 w-4" />
          </Button>
        )}
      </div>
      {model && <ModelPicker id={id} config={config} model={model} />}
    </div>
  );
}

/** Shows what the assistant is told about the screen, and turns it off. */
function ViewChip() {
  const label = useCurrentViewLabel();
  const shared = useAiWidgetStore((s) => s.shareView);
  if (!label) return null;
  const Icon = shared ? Eye : EyeOff;
  return (
    <button
      type="button"
      aria-pressed={shared}
      onClick={() => useAiWidgetStore.getState().setShareView(!shared)}
      title={
        shared
          ? "The assistant knows that you have this open. Click to stop sharing it."
          : "The assistant doesn't know what you have open. Click to share it."
      }
      className={cn(
        "mb-2 flex max-w-full items-center gap-1.5 rounded-full border border-border/60 px-2 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-muted/40 hover:text-foreground",
        !shared && "border-dashed opacity-70",
      )}
    >
      <Icon className="h-3 w-3 shrink-0" />
      <span className="truncate">{shared ? label : "Not sharing what you have open"}</span>
    </button>
  );
}

function ModelPicker({ id, config, model }: { id: string; config: AiConfig; model: string }) {
  const pickModel = useAiChatStore((s) => s.pickModel);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={`Model: ${modelLabel(model)}`}
        className="mt-2 flex max-w-full items-center gap-1 text-[10px] text-muted-foreground/80 transition-colors hover:text-muted-foreground"
      >
        <span className="truncate">
          {findProvider(config, model)?.name}:{" "}
          <span className="font-medium text-muted-foreground">{modelLabel(model)}</span>
        </span>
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
                <DropdownMenuLabel className="truncate py-1 text-[10px] text-muted-foreground">
                  {provider.name}
                </DropdownMenuLabel>
                {models.map((ref) => (
                  <DropdownMenuRadioItem
                    key={ref}
                    value={ref}
                    title={parseModelRef(ref).model}
                    className="text-xs"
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
