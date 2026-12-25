import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  ArrowDown,
  Bot,
  ChevronDown,
  Coins,
  FileCode,
  Loader2,
  Send,
  Square,
  SquarePen,
  X,
  Zap,
} from "lucide-react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { fetchModels, findProvider, modelLabel, parseModelRef } from "@/lib/aiProviders";
import { confirmAction } from "@/lib/confirm";
import { cn } from "@/lib/utils";
import { agentModel, type AgentMessage } from "@/stores/ideAgentStore";
import { baseName } from "@/stores/ideStore";
import { useSettingsStore } from "@/stores/settingsStore";
import { ApprovalCard, EditCard } from "./AgentCards";
import { useIdeAgent, useIdeSession, useIdeStore } from "./ideSession";

function formatNum(n: number): string {
  if (n >= 1_000_000_000) return (n / 1_000_000_000).toFixed(1) + "B";
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(1) + "M";
  if (n >= 1_000) return (n / 1_000).toFixed(1) + "K";
  return String(n);
}

function formatCost(c: number): string {
  if (c >= 1) return "$" + c.toFixed(2);
  if (c >= 0.01) return "$" + c.toFixed(3);
  return "$" + c.toFixed(4);
}

const SUGGESTIONS = [
  "Explain this file",
  "Find all TODO comments",
  "Refactor this function",
  "Run tests",
];

interface Props {
  showDropZone: boolean;
  onOpenFile: (path: string) => void;
}

/** Panel for the session's agent. Closing it only hides the conversation. */
export function IdeAiSidebar({ showDropZone, onOpenFile }: Props) {
  const session = useIdeSession();
  const { toggleAiSidebar } = session.store.getState();
  const actions = session.agent.getState();
  const messages = useIdeAgent((s) => s.messages);
  const running = useIdeAgent((s) => s.running);
  const allowCommands = useIdeAgent((s) => s.allowCommands);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [atBottom, setAtBottom] = useState(true);

  const sent = messages.reduce((count, m) => count + Number(m.role === "user"), 0);
  const lastSent = useRef(sent);
  // Follow the reply, unless the user scrolled up to read. Sending always goes to the end.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || (!atBottom && sent === lastSent.current)) return;
    lastSent.current = sent;
    el.scrollTop = el.scrollHeight;
  }, [messages, running, atBottom, sent]);

  const startNewChat = async () => {
    const confirmed = await confirmAction({
      title: "Start a new chat?",
      description: running
        ? "The agent stops, and this conversation will be cleared."
        : "This conversation will be cleared.",
      confirmLabel: "New chat",
    });
    if (confirmed) await actions.newChat();
  };

  const last = messages[messages.length - 1];
  const thinking = running && !last?.streaming && last?.approval?.status !== "pending";

  return (
    <div
      data-ide-drop-zone
      className="relative flex h-full w-full flex-col border-l border-[#3c3c3c] bg-[#252526] text-[#cccccc]"
    >
      {showDropZone && (
        <div className="pointer-events-none absolute inset-0 z-50 m-2 flex items-center justify-center rounded-lg border-2 border-dashed border-[#0a84ff] bg-[#0a84ff]/10">
          <div className="flex flex-col items-center gap-1 text-[#0a84ff]">
            <FileCode className="h-6 w-6" />
            <span className="text-xs font-medium">Drop file to attach</span>
          </div>
        </div>
      )}

      <div className="flex items-center gap-1 border-b border-[#3c3c3c] px-3 py-2">
        <div className="mr-auto flex items-center gap-2 text-sm font-medium">
          <Bot className="h-4 w-4" />
          AI Agent
        </div>
        <button
          onClick={() => void startNewChat()}
          disabled={messages.length === 0}
          aria-label="New chat"
          title="New chat"
          className="rounded p-1 hover:bg-[#3c3c3c] disabled:opacity-40"
        >
          <SquarePen className="h-4 w-4" />
        </button>
        <button
          onClick={toggleAiSidebar}
          aria-label="Hide AI agent"
          title="Hide. The conversation stays."
          className="rounded p-1 hover:bg-[#3c3c3c]"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {allowCommands && (
        <div className="flex items-center gap-2 border-b border-[#3c3c3c] bg-yellow-900/30 px-3 py-1 text-[11px] text-yellow-300">
          <span className="flex-1">Commands run without asking.</span>
          <button
            onClick={() => actions.setAllowCommands(false)}
            className="shrink-0 rounded px-1.5 py-0.5 font-medium hover:bg-white/10"
          >
            Ask again
          </button>
        </div>
      )}

      <div className="relative min-h-0 flex-1">
        <div
          ref={scrollRef}
          className="h-full overflow-y-auto p-3"
          onScroll={(e) => {
            const el = e.currentTarget;
            setAtBottom(el.scrollHeight - el.scrollTop - el.clientHeight < 40);
          }}
        >
          <div className="flex flex-col gap-3">
            {messages.length === 0 && !running && (
              <div className="flex flex-col items-center justify-center py-8 text-center">
                <Bot className="mb-3 h-8 w-8 text-[#555]" />
                <p className="mb-1 text-xs font-medium text-[#ccc]">AI Agent</p>
                <p className="mb-4 px-4 text-[11px] text-[#888]">
                  I can read files, search your code, and propose edits. I ask before I run a
                  command or create a file.
                </p>
                <div className="flex w-full flex-col gap-1.5 px-2">
                  {SUGGESTIONS.map((text) => (
                    <button
                      key={text}
                      onClick={() => actions.setInput(text)}
                      className="w-full rounded-md border border-[#3c3c3c] px-3 py-1.5 text-left text-[11px] text-[#aaa] transition-colors hover:bg-[#2a2d2e] hover:text-[#ccc]"
                    >
                      {text}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {messages.map((message) =>
              message.edit ? (
                <EditCard
                  key={message.id}
                  edit={message.edit}
                  onApply={() => void actions.applyEdit(message.id)}
                  onDismiss={() => actions.dismissEdit(message.id)}
                />
              ) : message.approval ? (
                <ApprovalCard
                  key={message.id}
                  approval={message.approval}
                  onAnswer={(approved) => actions.answerApproval(message.id, approved)}
                  onAllowCommands={() => {
                    actions.setAllowCommands(true);
                    actions.answerApproval(message.id, true);
                  }}
                />
              ) : (
                <Bubble
                  key={message.id}
                  message={message}
                  onOpenFile={onOpenFile}
                  onResume={running ? undefined : actions.resume}
                />
              ),
            )}
            {thinking && (
              <div className="w-fit rounded-lg bg-[#2d2d2d] px-3 py-2 text-xs italic text-[#888]">
                Working...
              </div>
            )}
          </div>
        </div>
        {!atBottom && (
          <button
            onClick={() => setAtBottom(true)}
            className="absolute bottom-2 left-1/2 flex -translate-x-1/2 items-center gap-1 rounded-full border border-[#454545] bg-[#333] px-2.5 py-1 text-[11px] shadow-lg hover:bg-[#3c3c3c]"
          >
            <ArrowDown className="h-3 w-3" /> Jump to latest
          </button>
        )}
      </div>

      <Composer />
    </div>
  );
}

const FILE_TOOLS = ["read_file", "edit_file", "create_file"];

const Bubble = memo(function Bubble({
  message: m,
  onOpenFile,
  onResume,
}: {
  message: AgentMessage;
  onOpenFile: (path: string) => void;
  /** Absent while the agent is running */
  onResume?: () => void;
}) {
  if (m.role === "user") {
    return (
      <div className="ml-auto max-w-[90%] whitespace-pre-wrap break-words rounded-lg bg-[#264f78] px-3 py-2 text-sm text-white">
        {m.content}
      </div>
    );
  }

  return (
    <div className="max-w-[95%] space-y-1.5">
      {(m.content || m.streaming) && (
        <div className="w-fit max-w-full rounded-lg bg-[#2d2d2d] px-3 py-2 text-sm">
          {m.content ? (
            <div className="prose prose-sm prose-invert max-w-none break-words [&_code]:text-xs [&_p]:my-1 [&_pre]:rounded [&_pre]:bg-[#1e1e1e] [&_pre]:p-2 [&_table]:block [&_table]:overflow-x-auto [&_table]:text-xs">
              <ReactMarkdown remarkPlugins={[remarkGfm]}>{m.content}</ReactMarkdown>
            </div>
          ) : (
            <span className="text-xs italic text-[#888]">Thinking...</span>
          )}
          {!!m.tokens && !m.tools && (
            <div className="mt-1 flex items-center gap-2 text-[9px] text-[#777]">
              {m.model && <span>{modelLabel(m.model)}</span>}
              <span className="flex items-center gap-0.5">
                <Zap size={8} />
                {formatNum(m.tokens)}
              </span>
              {!!m.cost && (
                <span className="flex items-center gap-0.5">
                  <Coins size={8} />
                  {formatCost(m.cost)}
                </span>
              )}
            </div>
          )}
        </div>
      )}
      {m.tools && (
        <div className="w-fit max-w-full space-y-0.5 rounded-lg border border-[#3c3c3c] bg-[#1e1e1e] px-3 py-1.5 font-mono text-[11px]">
          {m.tools.map((t, i) => (
            <div key={i} className="flex items-center gap-1.5">
              <span className="shrink-0 text-[#888]">{t.name}</span>
              {t.path &&
                (FILE_TOOLS.includes(t.name) ? (
                  <button
                    onClick={() => onOpenFile(t.path!)}
                    title={t.path}
                    className="truncate text-[#4fc1ff] hover:underline"
                  >
                    {baseName(t.path)}
                  </button>
                ) : (
                  <span className="truncate text-[#aaa]" title={t.path}>
                    {baseName(t.path)}
                  </span>
                ))}
            </div>
          ))}
        </div>
      )}
      {m.stopped && <p className="text-[11px] text-[#888]">Stopped</p>}
      {(m.error || m.paused) && (
        <div
          role={m.error ? "alert" : undefined}
          className="flex items-center gap-2 rounded-lg border border-[#4c4c4c] bg-[#1e1e1e] px-3 py-2 text-xs"
        >
          <p className={cn("min-w-0 flex-1 break-words", m.error && "text-[#f48771]")}>
            {m.error
              ? `The agent couldn't finish. ${m.error}`
              : "The agent paused after many steps. Continue if it is on the right track."}
          </p>
          {onResume && (
            <button
              onClick={onResume}
              className="shrink-0 rounded bg-[#3c3c3c] px-2 py-1 hover:bg-[#4c4c4c]"
            >
              {m.error ? "Retry" : "Continue"}
            </button>
          )}
        </div>
      )}
    </div>
  );
});

function Composer() {
  const session = useIdeSession();
  const actions = session.agent.getState();
  const input = useIdeAgent((s) => s.input);
  const running = useIdeAgent((s) => s.running);
  const stopping = useIdeAgent((s) => s.stopping);
  const attachments = useIdeAgent((s) => s.attachments);
  const pickedModel = useIdeAgent((s) => s.pickedModel);
  const tokens = useIdeAgent((s) => s.tokens);
  const cost = useIdeAgent((s) => s.cost);
  const activeFile = useIdeStore((s) => s.activeFile);
  useSettingsStore((s) => s.settings); // `agentModel` reads the settings
  const { config, model, problem } = agentModel(pickedModel);
  const [pickerOpen, setPickerOpen] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  // Keep the model list around: it has the pricing and output limits
  useEffect(() => {
    const provider = findProvider(config, model);
    if (provider && !problem) fetchModels(provider).catch(() => {});
  }, [model, problem]); // eslint-disable-line react-hooks/exhaustive-deps

  useLayoutEffect(() => {
    const el = inputRef.current!;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 120)}px`;
  }, [input]);

  return (
    <div className="shrink-0 border-t border-[#3c3c3c] p-2">
      <div className="flex items-end gap-1">
        <textarea
          ref={inputRef}
          value={input}
          onChange={(e) => actions.setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
            e.preventDefault();
            actions.send();
          }}
          placeholder="Ask about code..."
          aria-label="Message to the AI agent"
          rows={1}
          className="flex-1 resize-none rounded-md border border-[#3c3c3c] bg-[#1e1e1e] px-3 py-2 text-sm text-[#cccccc] placeholder:text-[#777] focus:border-[#0e639c] focus:outline-none"
        />
        {running ? (
          <button
            onClick={actions.stop}
            disabled={stopping}
            aria-label={stopping ? "Stopping" : "Stop"}
            title={stopping ? "Stopping..." : "Stop"}
            className="rounded-md p-2 text-red-400 hover:bg-[#3c3c3c] disabled:opacity-60"
          >
            {stopping ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Square className="h-4 w-4 fill-current" />
            )}
          </button>
        ) : (
          <button
            onClick={actions.send}
            disabled={!input.trim() || !!problem}
            aria-label="Send"
            title="Send"
            className="rounded-md p-2 hover:bg-[#3c3c3c] disabled:opacity-40"
          >
            <Send className="h-4 w-4" />
          </button>
        )}
      </div>

      <div className="mt-1 flex items-center gap-2 text-[10px] text-[#888]">
        <Popover open={pickerOpen} onOpenChange={setPickerOpen}>
          <PopoverTrigger className="flex min-w-0 items-center gap-0.5 transition-colors hover:text-[#ccc]">
            <span className="truncate">{model ? modelLabel(model) : "No model"}</span>
            <ChevronDown size={9} className="shrink-0" />
          </PopoverTrigger>
          <PopoverContent
            side="top"
            align="start"
            className="max-h-[280px] w-[220px] overflow-y-auto rounded border-[#454545] bg-[#252526] p-0 py-1"
          >
            {config.activeModels.length === 0 && (
              <p className="px-2 py-1 text-[10px] text-[#888]">
                No active models. Add them in Settings.
              </p>
            )}
            {config.activeModels.map((ref) => (
              <button
                key={ref}
                onClick={() => {
                  actions.pickModel(ref);
                  setPickerOpen(false);
                }}
                title={parseModelRef(ref).model}
                className={cn(
                  "flex w-full items-center gap-2 px-2 py-1 text-left text-[10px] hover:bg-[#37373d]",
                  ref === model ? "text-[#4fc1ff]" : "text-[#ccc]",
                )}
              >
                <span className="min-w-0 flex-1 truncate">{modelLabel(ref)}</span>
                <span className="shrink-0 text-[#888]">{findProvider(config, ref)?.name}</span>
              </button>
            ))}
          </PopoverContent>
        </Popover>
        {problem && (
          <span className="text-[#f48771]">{problem}. Go to Settings, AI Assistant.</span>
        )}
        {stopping && <span role="status">Stopping...</span>}
        {tokens > 0 && (
          <span className="ml-auto inline-flex shrink-0 items-center gap-1">
            <Zap size={9} />
            {formatNum(tokens)}
            {cost > 0 && (
              <>
                <Coins size={9} />
                {formatCost(cost)}
              </>
            )}
          </span>
        )}
      </div>

      {attachments.length > 0 && (
        <div className="mt-1.5 flex flex-wrap gap-1">
          {attachments.map((f) => (
            <span
              key={f.path}
              title={f.path}
              className="inline-flex items-center gap-1 rounded bg-[#37373d] px-1.5 py-0.5 text-[10px]"
            >
              <FileCode className="h-2.5 w-2.5" />
              {f.name}
              <button
                onClick={() => actions.detach(f.path)}
                aria-label={`Remove ${f.name}`}
                className="hover:text-white"
              >
                <X className="h-2.5 w-2.5" />
              </button>
            </span>
          ))}
        </div>
      )}
      {activeFile && !attachments.some((f) => f.path === activeFile) && (
        <button
          onClick={() => actions.attach({ path: activeFile, name: baseName(activeFile) })}
          className="mt-1.5 flex w-full items-center gap-1 rounded px-2 py-0.5 text-left text-[11px] text-[#0a84ff] hover:bg-[#0a84ff]/10"
        >
          <FileCode className="h-3 w-3 shrink-0" />
          <span className="truncate">Attach {baseName(activeFile)}</span>
        </button>
      )}
    </div>
  );
}
