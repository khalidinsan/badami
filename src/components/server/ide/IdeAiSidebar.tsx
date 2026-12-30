import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpLeft,
  CirclePause,
  ChevronDown,
  Coins,
  FileCode,
  MessagesSquare,
  Paperclip,
  Settings,
  Sparkles,
  Square,
  SquarePen,
  X,
  Zap,
} from "lucide-react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Art } from "@/components/ui/art";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { CloseButton } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { EASE_OUT } from "@/components/ui/motion";
import { Notice, NoticeSlot } from "@/components/ui/notice";
import { Tip } from "@/components/ui/tooltip";
import { openSettings } from "@/components/settings/openSettings";
import { fetchModels, findProvider, modelLabel } from "@/lib/aiProviders";
import { confirmAction } from "@/lib/confirm";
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
        ? "The agent stops, and this conversation is cleared."
        : "This conversation is cleared.",
      icon: MessagesSquare,
      confirmLabel: "New chat",
      cancelLabel: "Keep this one",
    });
    if (confirmed) await actions.newChat();
  };

  const last = messages[messages.length - 1];
  const thinking = running && !last?.streaming && last?.approval?.status !== "pending";

  return (
    <div
      data-ide-drop-zone
      className="relative flex h-full w-full flex-col border-l border-border"
    >
      <AnimatePresence>
        {showDropZone && (
          <motion.div
            initial={{ opacity: 0, scale: 0.98 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, transition: { duration: 0.12 } }}
            transition={{ duration: 0.14, ease: EASE_OUT }}
            className="pointer-events-none absolute inset-2 z-50 flex flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-primary bg-blue-soft/95 text-blue-ink"
          >
            <FileCode className="size-7" />
            <span className="text-[13px] font-semibold">Drop the file to attach it</span>
          </motion.div>
        )}
      </AnimatePresence>

      <div className="flex shrink-0 items-center gap-1 pr-2 pb-2 pl-4">
        <h3 className="font-display mr-auto text-[17px] font-semibold">AI agent</h3>
        <Tip label="New chat">
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={() => void startNewChat()}
            disabled={messages.length === 0}
            aria-label="New chat"
          >
            <SquarePen />
          </Button>
        </Tip>
        <Tip label="Hide. The conversation stays.">
          <CloseButton label="Hide AI agent" onClick={toggleAiSidebar} />
        </Tip>
      </div>

      <NoticeSlot className="px-3 pb-2">
        {allowCommands && (
          <Notice
            tone="warning"
            icon={Zap}
            title="Commands run without asking"
            action={
              <Button size="xs" variant="ghost" onClick={() => actions.setAllowCommands(false)}>
                Ask again
              </Button>
            }
          />
        )}
      </NoticeSlot>

      <div className="relative min-h-0 flex-1">
        <div
          ref={scrollRef}
          className="h-full overflow-y-auto px-3 py-2"
          onScroll={(e) => {
            const el = e.currentTarget;
            setAtBottom(el.scrollHeight - el.scrollTop - el.clientHeight < 40);
          }}
        >
          <div className="flex flex-col gap-3">
            {messages.length === 0 && !running && (
              <div className="flex flex-col items-center py-4 text-center">
                <Art name="ai" className="mb-1 size-24" />
                <p className="mb-1 text-sm font-semibold">Ask about this folder</p>
                <p className="mb-4 px-3 text-xs text-ink-2">
                  I can read files, search your code, and propose edits. I ask before I run a
                  command or create a file.
                </p>
                <div className="flex w-full flex-col gap-1.5">
                  {SUGGESTIONS.map((text) => (
                    <button
                      key={text}
                      onClick={() => actions.setInput(text)}
                      className="group flex w-full items-center justify-between rounded-xl bg-well px-3 py-2 text-left text-[13px] font-medium outline-none hover:bg-blue-soft hover:text-blue-ink focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      {text}
                      <ArrowUpLeft className="size-3.5 opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100" />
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
              <div role="status" className="flex items-center gap-2 px-1 py-1 text-xs text-ink-2">
                <Spinner className="size-3.5 text-primary" />
                Working on it
              </div>
            )}
          </div>
        </div>
        <AnimatePresence>
          {!atBottom && (
            <motion.div
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 8 }}
              transition={{ duration: 0.16, ease: EASE_OUT }}
              className="pointer-events-none absolute inset-x-0 bottom-2 flex justify-center"
            >
              <Button
                size="sm"
                variant="outline"
                className="elev-raised pointer-events-auto"
                onClick={() => setAtBottom(true)}
              >
                <ArrowDown /> Jump to latest
              </Button>
            </motion.div>
          )}
        </AnimatePresence>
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
      <div className="ml-auto max-w-[90%] rounded-2xl rounded-br-md bg-blue-soft px-3 py-2 text-sm break-words whitespace-pre-wrap">
        {m.content}
      </div>
    );
  }

  return (
    <div className="max-w-[95%] space-y-1.5">
      {(m.content || m.streaming) && (
        <div className="max-w-full px-1 text-sm">
          {m.content ? (
            <div className="prose prose-sm max-w-none break-words text-foreground dark:prose-invert [&_code]:text-xs [&_p]:my-1 [&_pre]:rounded-xl [&_pre]:bg-console [&_pre]:p-2.5 [&_pre]:text-[#dce6ff] [&_table]:block [&_table]:overflow-x-auto [&_table]:text-xs">
              <ReactMarkdown remarkPlugins={[remarkGfm]}>{m.content}</ReactMarkdown>
            </div>
          ) : (
            <span role="status" className="flex items-center gap-2 py-1 text-xs text-ink-2">
              <Spinner className="size-3.5 text-primary" />
              Thinking
            </span>
          )}
          {!!m.tokens && !m.tools && (
            <div className="mt-1 flex items-center gap-2 text-[11px] text-muted-foreground">
              {m.model && <span>{modelLabel(m.model)}</span>}
              <span className="flex items-center gap-0.5">
                <Zap className="size-3" />
                {formatNum(m.tokens)}
              </span>
              {!!m.cost && (
                <span className="flex items-center gap-0.5">
                  <Coins className="size-3" />
                  {formatCost(m.cost)}
                </span>
              )}
            </div>
          )}
        </div>
      )}
      {m.tools && (
        <div className="w-fit max-w-full space-y-0.5 rounded-xl bg-well px-3 py-2 font-mono text-[11px]">
          {m.tools.map((t, i) => (
            <div key={i} className="flex items-center gap-1.5">
              <span className="shrink-0 text-muted-foreground">{t.name}</span>
              {t.path &&
                (FILE_TOOLS.includes(t.name) ? (
                  <button
                    onClick={() => onOpenFile(t.path!)}
                    title={t.path}
                    className="truncate font-semibold text-blue-ink hover:underline"
                  >
                    {baseName(t.path)}
                  </button>
                ) : (
                  <span className="truncate text-ink-2" title={t.path}>
                    {baseName(t.path)}
                  </span>
                ))}
            </div>
          ))}
        </div>
      )}
      {m.stopped && <p className="px-1 text-xs text-muted-foreground">Stopped</p>}
      {(m.error || m.paused) && (
        <Notice
          tone={m.error ? "danger" : "warning"}
          icon={m.error ? undefined : CirclePause}
          title={m.error ? "The agent couldn't finish" : "The agent paused after many steps"}
          action={
            onResume && (
              <Button size="xs" variant="ghost" onClick={onResume}>
                {m.error ? "Try again" : "Continue"}
              </Button>
            )
          }
        >
          {m.error ?? "Continue if it is on the right track."}
        </Notice>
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
    <div className="shrink-0 p-3 pt-2">
      <NoticeSlot className="pb-2">
        {problem && (
          <Notice
            title={problem}
            action={
              <Button size="xs" variant="ghost" className="text-blue-ink" onClick={() => openSettings("ai")}>
                Settings
              </Button>
            }
          >
            Choose a model in Settings, AI assistant.
          </Notice>
        )}
      </NoticeSlot>
      {/* Files that go with the message */}
      <div className="flex flex-wrap gap-1.5">
        <AnimatePresence initial={false} mode="popLayout">
          {attachments.map((f) => (
            <motion.span
              key={f.path}
              layout="position"
              initial={{ opacity: 0, scale: 0.9 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95, transition: { duration: 0.14 } }}
              transition={{ duration: 0.2, ease: EASE_OUT }}
              title={f.path}
              className="mb-1.5 inline-flex h-6 max-w-full items-center gap-1.5 rounded-md bg-blue-soft pr-1 pl-2 text-xs text-blue-ink"
            >
              <FileCode className="size-3 shrink-0" />
              <span className="truncate">{f.name}</span>
              <button
                onClick={() => actions.detach(f.path)}
                aria-label={`Remove ${f.name}`}
                className="grid size-4 shrink-0 place-items-center rounded-full hover:bg-track"
              >
                <X className="size-3" />
              </button>
            </motion.span>
          ))}
        </AnimatePresence>
        {activeFile && !attachments.some((f) => f.path === activeFile) && (
          <button
            onClick={() => actions.attach({ path: activeFile, name: baseName(activeFile) })}
            className="mb-1.5 inline-flex h-6 max-w-full items-center gap-1.5 rounded-md px-2 text-xs font-semibold text-blue-ink transition-colors hover:bg-blue-soft"
          >
            <Paperclip className="size-3 shrink-0" />
            <span className="truncate">Attach {baseName(activeFile)}</span>
          </button>
        )}
      </div>

      <div className="flex items-end gap-1 rounded-2xl bg-well p-1.5 transition-shadow focus-within:ring-2 focus-within:ring-ring">
        <textarea
          ref={inputRef}
          value={input}
          onChange={(e) => actions.setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
            e.preventDefault();
            actions.send();
          }}
          placeholder="Ask about this code"
          aria-label="Message to the AI agent"
          rows={1}
          className="min-w-0 flex-1 resize-none bg-transparent px-2 py-1.5 text-sm outline-none placeholder:text-muted-foreground"
        />
        {running ? (
          <Button
            variant="destructive"
            size="icon-sm"
            onClick={actions.stop}
            disabled={stopping}
            aria-label={stopping ? "Stopping" : "Stop"}
          >
            {stopping ? <Spinner /> : <Square className="size-3 fill-current" />}
          </Button>
        ) : (
          <Button
            size="icon-sm"
            onClick={actions.send}
            disabled={!input.trim() || !!problem}
            aria-label="Send"
          >
            <ArrowUp />
          </Button>
        )}
      </div>

      {/* Room on the right for the floating AI button */}
      <div className="mt-1.5 flex min-h-6 flex-wrap items-center gap-x-2 pr-16 pl-1 text-[11px] text-muted-foreground">
        <DropdownMenu>
          <DropdownMenuTrigger className="flex min-w-0 items-center gap-1 rounded-md outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
            <span className="truncate">{model ? modelLabel(model) : "No model"}</span>
            <ChevronDown className="size-3 shrink-0" />
          </DropdownMenuTrigger>
          <DropdownMenuContent
            side="top"
            align="start"
            className="w-64"
            menu={() =>
              config.activeModels.length > 0
                ? {
                    groups: [
                      {
                        label: "Model",
                        items: config.activeModels.map((ref) => ({
                          label: modelLabel(ref),
                          icon: Sparkles,
                          sub: findProvider(config, ref)?.name,
                          checked: ref === model,
                          onSelect: () => actions.pickModel(ref),
                        })),
                      },
                    ],
                  }
                : {
                    header: { title: "No active models", subtitle: "Turn one on in Settings, AI assistant." },
                    groups: [{ items: [{ label: "Open Settings", icon: Settings, onSelect: () => openSettings("ai") }] }],
                  }
            }
          />
        </DropdownMenu>
        {stopping && <span role="status">Stopping</span>}
        {tokens > 0 && (
          <span className="ml-auto inline-flex shrink-0 items-center gap-1">
            <Zap className="size-3" />
            {formatNum(tokens)}
            {cost > 0 && (
              <>
                <Coins className="size-3" />
                {formatCost(cost)}
              </>
            )}
          </span>
        )}
      </div>
    </div>
  );
}
