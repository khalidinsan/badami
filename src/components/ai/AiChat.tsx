import { memo, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  AlertCircle,
  ArrowDown,
  Bot,
  Check,
  ChevronDown,
  Copy,
  Loader2,
  MessageSquare,
  Plus,
  RotateCcw,
  Send,
  Settings,
  Sparkles,
  StopCircle,
  Trash2,
  User,
  Wrench,
} from "lucide-react";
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
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/view-state";
import type { ChatMessage } from "@/lib/aiChat";
import {
  findProvider,
  getAiConfig,
  modelLabel,
  modelProblem,
  parseModelRef,
  type AiConfig,
} from "@/lib/aiProviders";
import { confirmAction } from "@/lib/confirm";
import { useDataChanged } from "@/lib/dataEvents";
import { toastError } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { resolveModel, useAiChatStore, type ChatNotice } from "@/stores/aiChatStore";
import { useSettingsStore } from "@/stores/settingsStore";
import type { AiConversationRow } from "@/types/db";

const SUGGESTIONS = ["Any overdue tasks?", "List all projects", "Create a new task"];

export function AiChat() {
  const activeId = useAiChatStore((s) => s.activeId);
  const refresh = useAiChatStore((s) => s.refresh);
  const [showSidebar, setShowSidebar] = useState(true);

  useEffect(() => refresh(), [refresh]);
  useDataChanged([], refresh); // no kind of its own, so this is only after a sync

  return (
    <div className="flex h-full">
      {showSidebar && <ChatList />}
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-center gap-2 border-b border-border/40 px-4 py-2">
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7"
            onClick={() => setShowSidebar(!showSidebar)}
            aria-label={showSidebar ? "Hide chat list" : "Show chat list"}
            aria-expanded={showSidebar}
          >
            <MessageSquare className="h-3.5 w-3.5" />
          </Button>
          <Bot className="h-4 w-4 text-primary" />
          <span className="text-sm font-medium">Badami AI</span>
          <RunStatus id={activeId} />
        </div>
        {/* Keyed, so scroll position and focus start fresh in every chat */}
        <Messages key={`messages-${activeId}`} id={activeId} />
        <Composer key={`composer-${activeId}`} id={activeId} />
      </div>
    </div>
  );
}

function RunStatus({ id }: { id: string }) {
  const running = useAiChatStore((s) => !!s.chats[id].run);
  const stopping = useAiChatStore((s) => !!s.chats[id].run?.stopping);
  return (
    <span role="status" className="ml-auto text-[11px] text-muted-foreground">
      {running && (
        <span className="flex items-center gap-1.5">
          <Sparkles className="h-3 w-3 animate-pulse text-primary" />
          {stopping ? "Stopping..." : "Generating..."}
        </span>
      )}
    </span>
  );
}

// ── Chat list ───────────────────────────────────────────────────────

function ChatList() {
  const conversations = useAiChatStore((s) => s.conversations);
  const error = useAiChatStore((s) => s.listError);
  const reload = useAiChatStore((s) => s.loadConversations);
  const newChat = useAiChatStore((s) => s.newChat);

  return (
    <div className="flex w-[220px] shrink-0 flex-col overflow-hidden border-r border-border/40 bg-card/30">
      <div className="flex items-center justify-between border-b border-border/40 px-3 py-2">
        <span className="text-xs font-semibold text-muted-foreground">Chats</span>
        <Button variant="ghost" size="icon" className="h-6 w-6" onClick={newChat} aria-label="New chat">
          <Plus className="h-3 w-3" />
        </Button>
      </div>
      <div className="flex-1 space-y-0.5 overflow-y-auto overflow-x-hidden p-1.5">
        {!!error && <ErrorState compact title="Couldn't load chats" error={error} onRetry={reload} />}
        {conversations?.map((conversation) => (
          <ChatRow key={conversation.id} conversation={conversation} />
        ))}
        {!conversations && !error && <LoadingState compact label="Loading chats..." />}
        {conversations?.length === 0 && !error && <EmptyState compact title="No chats yet" />}
      </div>
    </div>
  );
}

const ChatRow = memo(function ChatRow({ conversation: { id, title } }: { conversation: AiConversationRow }) {
  const isActive = useAiChatStore((s) => s.activeId === id);
  const running = useAiChatStore((s) => !!s.chats[id]?.run);
  const deleting = useAiChatStore((s) => !!s.chats[id]?.deleting);
  const { selectChat, deleteChat } = useAiChatStore.getState();

  const handleDelete = async () => {
    const confirmed = await confirmAction({
      title: `Delete "${title}"?`,
      description: running
        ? "This stops the reply in progress and permanently deletes the chat."
        : "This permanently deletes the chat and its messages.",
      confirmLabel: "Delete chat",
      destructive: true,
    });
    if (confirmed) await deleteChat(id);
  };

  return (
    <div
      className={cn(
        "group flex items-center rounded-md text-xs transition-colors",
        isActive ? "bg-primary/10 text-foreground" : "text-muted-foreground hover:bg-muted/40",
        deleting && "pointer-events-none opacity-50",
      )}
    >
      <button
        className="flex min-w-0 flex-1 items-center gap-2 py-1.5 pl-2.5 text-left"
        onClick={() => selectChat(id)}
        aria-current={isActive || undefined}
        disabled={deleting}
      >
        {running ? (
          <Loader2 className="h-3 w-3 shrink-0 animate-spin text-primary" aria-label="Replying" />
        ) : (
          <MessageSquare className="h-3 w-3 shrink-0" />
        )}
        <span className="truncate">{title}</span>
      </button>
      <button
        className="shrink-0 px-2.5 py-1.5 opacity-0 transition-opacity hover:text-destructive focus-visible:opacity-100 group-hover:opacity-60"
        onClick={handleDelete}
        aria-label={`Delete ${title}`}
        disabled={deleting}
      >
        <Trash2 className="h-3 w-3" />
      </button>
    </div>
  );
});

// ── Messages ────────────────────────────────────────────────────────

function Messages({ id }: { id: string }) {
  const messages = useAiChatStore((s) => s.chats[id].messages);
  const load = useAiChatStore((s) => s.chats[id].load);
  const loadError = useAiChatStore((s) => s.chats[id].loadError);
  const running = useAiChatStore((s) => !!s.chats[id].run);
  const notice = useAiChatStore((s) => s.chats[id].notice);
  const { loadMessages, setDraft } = useAiChatStore.getState();

  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);
  const [showJump, setShowJump] = useState(false);

  const scrollToBottom = () => {
    stickToBottom.current = true;
    setShowJump(false);
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  };

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
    setShowJump(!stickToBottom.current);
  };

  // Follow the reply as it grows, unless the user scrolled up to read
  useEffect(() => {
    const observer = new ResizeObserver(() => {
      const el = scrollRef.current;
      if (el && stickToBottom.current) el.scrollTop = el.scrollHeight;
    });
    if (contentRef.current) observer.observe(contentRef.current);
    return () => observer.disconnect();
  }, []);

  // Sending a message or asking again always shows the new reply
  useEffect(() => {
    if (running) scrollToBottom();
  }, [running]);

  const isEmpty = messages.length === 0 && !running && !notice;

  return (
    <div className="relative min-h-0 flex-1">
      <div ref={scrollRef} onScroll={handleScroll} className="h-full overflow-y-auto">
        <div ref={contentRef} className={cn("space-y-4 px-4 py-4", isEmpty && "h-full")}>
          {load === "loading" && <LoadingState label="Loading messages..." className="h-full" />}
          {load === "error" && (
            <ErrorState
              title="Couldn't load this chat"
              error={loadError}
              onRetry={() => loadMessages(id)}
              className="h-full"
            />
          )}
          {load === "ready" && isEmpty && (
            <EmptyState
              icon={Bot}
              title="How can I help?"
              description="I can manage tasks, find projects, look at today's plan, and more."
              className="h-full"
              action={
                <div className="flex flex-wrap justify-center gap-2">
                  {SUGGESTIONS.map((text) => (
                    <button
                      key={text}
                      onClick={() => {
                        setDraft(id, text);
                        document.getElementById(composerId(id))?.focus();
                      }}
                      className="rounded-full border border-border/60 px-3 py-1 text-[11px] text-muted-foreground transition-colors hover:bg-muted/40 hover:text-foreground"
                    >
                      {text}
                    </button>
                  ))}
                </div>
              }
            />
          )}

          {messages.map((message) => (
            <MessageItem key={message.id} message={message} />
          ))}
          {running && <StreamingReply id={id} />}
          {notice && <NoticeRow id={id} notice={notice} />}
        </div>
      </div>
      {showJump && (
        <Button
          size="sm"
          variant="outline"
          className="absolute bottom-3 left-1/2 h-7 -translate-x-1/2 gap-1.5 rounded-full bg-background text-xs shadow-md"
          onClick={scrollToBottom}
        >
          <ArrowDown className="h-3 w-3" />
          Jump to latest
        </Button>
      )}
    </div>
  );
}

/** The only part that renders again for every piece of text. */
function StreamingReply({ id }: { id: string }) {
  const text = useAiChatStore((s) => s.chats[id].run?.text);
  return (
    <Bubble isUser={false}>
      {text ? (
        // Plain text until it is complete: parsing markdown every time is slow
        <div className="whitespace-pre-wrap break-words leading-relaxed">
          {text}
          <span className="ml-0.5 inline-block h-4 w-1.5 animate-pulse bg-primary/60 align-middle" />
        </div>
      ) : (
        <div className="flex items-center gap-1 py-1.5">
          {[0, 150, 300].map((delay) => (
            <span
              key={delay}
              className="h-2 w-2 animate-bounce rounded-full bg-muted-foreground/40"
              style={{ animationDelay: `${delay}ms` }}
            />
          ))}
        </div>
      )}
    </Bubble>
  );
}

function NoticeRow({ id, notice }: { id: string; notice: ChatNotice }) {
  const retry = useAiChatStore((s) => s.retry);
  const { title, detail, settings, retryLabel } = notice;
  return (
    <div
      role="alert"
      className="ml-10 flex max-w-[80%] flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-border/60 px-3 py-2.5"
    >
      <AlertCircle className="h-4 w-4 shrink-0 text-muted-foreground" />
      <div className="min-w-[180px] flex-1">
        <p className="text-xs font-medium">{title}</p>
        {detail && <p className="break-words text-xs text-muted-foreground">{detail}</p>}
      </div>
      <div className="flex gap-2">
        {settings && <SettingsButton />}
        {retryLabel && (
          <Button
            size="sm"
            variant="outline"
            className="h-7 gap-1.5 text-xs"
            onClick={() => retry(id)}
          >
            <RotateCcw className="h-3 w-3" />
            {retryLabel}
          </Button>
        )}
      </div>
    </div>
  );
}

function SettingsButton() {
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

const MessageItem = memo(function MessageItem({ message }: { message: ChatMessage }) {
  const { content, tools, cut } = message;
  const isUser = message.role === "user";
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(content);
      setCopied(true);
    } catch (err) {
      toastError("Couldn't copy the message", err);
    }
  };

  return (
    <div className="space-y-1.5">
      {content && (
        <Bubble isUser={isUser}>
          {isUser ? (
            <div className="whitespace-pre-wrap break-words leading-relaxed">{content}</div>
          ) : (
            <>
              <div className="prose prose-sm dark:prose-invert max-w-none prose-p:my-1 prose-headings:my-2 prose-ul:my-1 prose-ol:my-1 prose-li:my-0.5 prose-pre:my-2 prose-code:text-[12px] prose-pre:bg-black/20 prose-pre:rounded-lg prose-code:before:content-none prose-code:after:content-none prose-table:text-xs">
                <ReactMarkdown
                  remarkPlugins={[remarkGfm]}
                  components={{
                    // Without a target, a link replaces the whole app.
                    a: ({ href, children }) => (
                      <a href={href} target="_blank" rel="noreferrer">
                        {children}
                      </a>
                    ),
                  }}
                >
                  {content}
                </ReactMarkdown>
              </div>
              <button
                onClick={handleCopy}
                className="absolute -bottom-2 right-2 rounded-md border border-border/60 bg-background p-1 opacity-0 shadow-sm transition-opacity hover:bg-muted/60 focus-visible:opacity-100 group-hover:opacity-100"
                aria-label={copied ? "Copied" : "Copy message"}
              >
                {copied ? (
                  <Check className="h-3 w-3 text-green-500" />
                ) : (
                  <Copy className="h-3 w-3 text-muted-foreground" />
                )}
              </button>
            </>
          )}
        </Bubble>
      )}
      {cut && (
        <p className="ml-10 text-[11px] text-muted-foreground">
          {cut === "stopped" ? "Stopped" : "This reply was cut off"}
        </p>
      )}
      {tools && (
        <p className="ml-10 flex items-center gap-1.5 text-[11px] text-muted-foreground">
          <Wrench className="h-3 w-3 shrink-0" />
          Tools: {[...new Set(tools)].map((name) => name.replace(/_/g, " ")).join(", ")}
        </p>
      )}
    </div>
  );
});

function Bubble({ isUser, children }: { isUser: boolean; children: ReactNode }) {
  return (
    <div className={cn("flex gap-3", isUser && "flex-row-reverse")}>
      <div
        className={cn(
          "flex h-7 w-7 shrink-0 items-center justify-center rounded-full",
          isUser ? "bg-primary/10" : "bg-muted/60",
        )}
      >
        {isUser ? (
          <User className="h-3.5 w-3.5 text-primary" />
        ) : (
          <Bot className="h-3.5 w-3.5 text-muted-foreground" />
        )}
      </div>
      <div
        className={cn(
          "group relative max-w-[80%] rounded-xl px-3.5 py-2.5 text-sm",
          isUser ? "bg-primary text-primary-foreground" : "bg-muted/50 text-foreground",
        )}
      >
        {children}
      </div>
    </div>
  );
}

// ── Composer ────────────────────────────────────────────────────────

const composerId = (id: string) => `ai-composer-${id}`;

function Composer({ id }: { id: string }) {
  const draft = useAiChatStore((s) => s.chats[id].draft);
  const running = useAiChatStore((s) => !!s.chats[id].run);
  const stopping = useAiChatStore((s) => !!s.chats[id].run?.stopping);
  const blocked = useAiChatStore((s) => s.chats[id].load !== "ready" || s.chats[id].deleting);
  const pickedModel = useAiChatStore((s) => s.pickedModel);
  const { setDraft, send, stop } = useAiChatStore.getState();
  const { getSetting } = useSettingsStore();
  const config = getAiConfig(getSetting);
  const model = resolveModel(config, pickedModel);
  const problem = modelProblem(config, model);
  const canSend = !!draft.trim() && !running && !blocked && !problem;

  const inputRef = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 120)}px`;
  }, [draft]);

  const handleSend = () => {
    if (!canSend) return;
    void send(id);
    inputRef.current?.focus();
  };

  return (
    <div className="border-t border-border/40 px-4 py-3">
      {problem && (
        <div className="mb-2 flex items-center justify-between gap-3 text-xs text-muted-foreground">
          <span>{problem}. Set it up in Settings to start chatting.</span>
          <SettingsButton />
        </div>
      )}
      <div className="flex items-end gap-2">
        <textarea
          ref={inputRef}
          id={composerId(id)}
          value={draft}
          onChange={(e) => setDraft(id, e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              handleSend();
            }
          }}
          placeholder="Type a message (Enter to send, Shift+Enter for a new line)"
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
      {model && <ModelPicker config={config} model={model} />}
    </div>
  );
}

function ModelPicker({ config, model }: { config: AiConfig; model: string }) {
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
        <DropdownMenuRadioGroup value={model} onValueChange={pickModel}>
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
