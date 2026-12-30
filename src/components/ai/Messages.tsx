import { memo, useDeferredValue, useEffect, useRef, useState, type ReactNode } from "react";
import { AlertCircle, ArrowDown, Bot, Pencil, RotateCcw, User } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/view-state";
import type { ChatMessage } from "@/lib/aiChat";
import { confirmAction } from "@/lib/confirm";
import { toastError } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { useAiChatStore, type ChatNotice } from "@/stores/aiChatStore";
import { SettingsButton, useAutoHeight, useChatModel, useComposerId } from "./Composer";
import { CopyButton, iconButton } from "./CopyButton";
import { Markdown } from "./Markdown";
import { ToolActivities } from "./ToolActivities";

const SUGGESTIONS = [
  "What is due today, and what is overdue?",
  "Create a project for a website launch, with tasks",
  "Check the disk space on one of my servers",
  "Show the largest tables in a database",
  "Write an API request and test it",
  "Which local dev services are running?",
  "Find a credential for me",
];

export function Messages({
  id,
  suggestions = SUGGESTIONS,
  compact,
}: {
  id: string;
  suggestions?: string[];
  compact?: boolean;
}) {
  const composerId = useComposerId(id);
  const messages = useAiChatStore((s) => s.chats[id].messages);
  const load = useAiChatStore((s) => s.chats[id].load);
  const loadError = useAiChatStore((s) => s.chats[id].loadError);
  const running = useAiChatStore((s) => !!s.chats[id].run);
  const waiting = useAiChatStore((s) => !!s.chats[id].run?.approval);
  const deleting = useAiChatStore((s) => s.chats[id].deleting);
  const notice = useAiChatStore((s) => s.chats[id].notice);
  const { problem } = useChatModel(id);
  const { loadMessages, setDraft } = useAiChatStore.getState();

  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);
  const lastTop = useRef(0);
  const lastInput = useRef(0);
  const [showJump, setShowJump] = useState(false);

  const follow = () => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    lastTop.current = el.scrollTop;
  };

  const scrollToBottom = () => {
    stickToBottom.current = true;
    setShowJump(false);
    follow();
  };

  const noteInput = () => {
    lastInput.current = Date.now();
  };

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const movedUp = el.scrollTop < lastTop.current;
    lastTop.current = el.scrollTop;
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 24) stickToBottom.current = true;
    // The position also moves up by itself when the reply gets shorter for a moment.
    else if (movedUp && Date.now() - lastInput.current < 500) stickToBottom.current = false;
    setShowJump(!stickToBottom.current);
  };

  // Follow the reply as it grows, unless the user scrolled up to read
  useEffect(() => {
    const observer = new ResizeObserver(() => {
      if (stickToBottom.current) follow();
    });
    if (contentRef.current) observer.observe(contentRef.current);
    return () => observer.disconnect();
  }, []);

  // Sending a message or asking again always shows the new reply
  useEffect(() => {
    if (running) scrollToBottom();
  }, [running]);

  const isEmpty = messages.length === 0 && !running && !notice;
  const locked = running || deleting || !!problem;
  const last = messages[messages.length - 1];
  // The notice has its own button when the last reply needs another try.
  const canRegenerate = !locked && last?.role === "assistant" && !notice?.retryLabel;

  return (
    <div className="relative min-h-0 flex-1">
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        onWheel={noteInput}
        onTouchMove={noteInput}
        onPointerDown={noteInput}
        onKeyDown={noteInput}
        // The finished reply is added above the streamed one, which would push the view down.
        className="h-full overflow-y-auto [overflow-anchor:none]"
      >
        <div ref={contentRef} className={cn("pb-6 pt-4", compact ? "px-3" : "px-4", isEmpty && "h-full")}>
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
              description="I can work in all of Badami: tasks, projects, servers, credentials, APIs, databases, and local dev. I ask you first before anything risky."
              className="h-full"
              action={
                <div className="flex max-w-xl flex-wrap justify-center gap-2">
                  {suggestions.map((text) => (
                    <button
                      key={text}
                      onClick={() => {
                        setDraft(id, text);
                        document.getElementById(composerId)?.focus();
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

          {messages.map((message, i) => (
            <div
              key={message.id}
              className={cn(
                i > 0 &&
                  (message.role === "assistant" && messages[i - 1].role === "assistant"
                    ? "mt-1.5"
                    : "mt-5"),
              )}
            >
              <MessageItem
                chatId={id}
                message={message}
                locked={locked}
                canRegenerate={canRegenerate && message === last}
              />
            </div>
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
          {waiting ? "Waiting for your answer" : "Jump to latest"}
        </Button>
      )}
    </div>
  );
}

/** The only part that renders again for every piece of text. */
function StreamingReply({ id }: { id: string }) {
  const latest = useAiChatStore((s) => s.chats[id].run?.text ?? "");
  // Text that arrives while Markdown is being rendered is taken together. Once
  // it has moved into the messages, the older text must not show beside it.
  const deferred = useDeferredValue(latest);
  const text = latest.startsWith(deferred) ? deferred : latest;
  const usingTool = useAiChatStore((s) => {
    const { messages } = s.chats[id];
    return messages[messages.length - 1]?.activities?.some(
      (a) => a.status === "running" || a.status === "waiting",
    );
  });
  if (!text && usingTool) return null;
  return (
    <div className="mt-4">
      <Bubble isUser={false}>
        {text ? (
          <Markdown text={text} streaming />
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
    </div>
  );
}

function NoticeRow({ id, notice }: { id: string; notice: ChatNotice }) {
  const retry = useAiChatStore((s) => s.retry);
  const { title, detail, settings, retryLabel } = notice;
  return (
    <div
      role="alert"
      className="ml-10 mt-4 flex max-w-[80%] flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-border/60 px-3 py-2.5"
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

const CUT_TEXT = {
  stopped: "Stopped",
  interrupted: "This reply was cut off",
  length: "This reply reached the length limit and was cut off",
};

/** Whether the replies from `from` on changed anything that is still in place. */
function hasChanges(messages: ChatMessage[], from: number) {
  return messages
    .slice(from)
    .some((m) => m.activities?.some((a) => a.change && a.undo !== "undone"));
}

async function regenerate(chatId: string) {
  const { chats, regenerate } = useAiChatStore.getState();
  const messages = chats[chatId]?.messages ?? [];
  if (hasChanges(messages, messages.map((m) => m.role).lastIndexOf("user"))) {
    const confirmed = await confirmAction({
      title: "Answer again?",
      description:
        "The changes this answer made in Badami stay, but you can no longer undo them here. The new answer may make them again.",
      confirmLabel: "Answer again",
    });
    if (!confirmed) return;
  }
  try {
    await regenerate(chatId);
  } catch (err) {
    toastError("Couldn't answer again", err);
  }
}

const MessageItem = memo(function MessageItem({
  chatId,
  message,
  locked,
  canRegenerate,
}: {
  chatId: string;
  message: ChatMessage;
  /** Messages can't be sent now */
  locked: boolean;
  canRegenerate: boolean;
}) {
  const composerId = useComposerId(chatId);
  const { content, activities, cut } = message;
  const isUser = message.role === "user";
  /** The text to start editing with */
  const [editing, setEditing] = useState<string | null>(null);

  const closeEditor = () => {
    setEditing(null);
    document.getElementById(composerId)?.focus();
  };

  const handleEdit = async (text: string) => {
    closeEditor();
    try {
      await useAiChatStore.getState().editMessage(chatId, message.id, text);
    } catch (err) {
      setEditing(text);
      toastError("Couldn't change the message", err);
    }
  };

  if (editing !== null) {
    return (
      <MessageEditor
        chatId={chatId}
        messageId={message.id}
        initial={editing}
        locked={locked}
        onSave={handleEdit}
        onClose={closeEditor}
      />
    );
  }

  const regenerateButton = canRegenerate && (
    <button
      type="button"
      className={iconButton}
      onClick={() => void regenerate(chatId)}
      aria-label="Answer again"
      title="Answer again"
    >
      <RotateCcw className="h-3 w-3" />
    </button>
  );

  return (
    <div className="space-y-1.5">
      {content && (
        <Bubble isUser={isUser} className={canRegenerate ? "pb-3" : undefined}>
          {isUser ? (
            <div className="whitespace-pre-wrap break-words leading-relaxed">{content}</div>
          ) : (
            <Markdown text={content} />
          )}
          <div
            className={cn(
              "absolute -bottom-4 flex rounded-md border border-border/60 bg-background shadow-sm transition-opacity",
              isUser ? "right-2" : "left-2",
              !canRegenerate && 
                "pointer-events-none opacity-0 focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100",
            )}
          >
            <CopyButton text={content} label="Copy message" />
            {isUser && (
              <button
                type="button"
                className={iconButton}
                onClick={() => setEditing(content)}
                disabled={locked}
                aria-label="Edit message"
                title="Edit message"
              >
                <Pencil className="h-3 w-3" />
              </button>
            )}
            {regenerateButton}
          </div>
        </Bubble>
      )}
      {cut && (
        <p className="ml-10 text-[11px] text-muted-foreground">{CUT_TEXT[cut]}</p>
      )}
      {activities && <ToolActivities chatId={chatId} activities={activities} />}
      {!content && regenerateButton && <div className="ml-10">{regenerateButton}</div>}
    </div>
  );
});

function MessageEditor({
  chatId,
  messageId,
  initial,
  locked,
  onSave,
  onClose,
}: {
  chatId: string;
  messageId: string;
  initial: string;
  locked: boolean;
  onSave: (text: string) => void;
  onClose: () => void;
}) {
  const [text, setText] = useState(initial);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  useAutoHeight(inputRef, text, 240);
  const [changesStay] = useState(() => {
    const { messages } = useAiChatStore.getState().chats[chatId];
    return hasChanges(messages, messages.findIndex((m) => m.id === messageId));
  });
  const canSave = !!text.trim() && !locked;

  const handleSave = () => {
    if (canSave) onSave(text.trim());
  };

  return (
    <div
      className="ml-10 space-y-2 rounded-xl border border-border/60 bg-card p-2.5"
      onKeyDown={(e) => {
        if (e.key === "Escape" && !e.nativeEvent.isComposing) {
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <textarea
        ref={inputRef}
        value={text}
        autoFocus
        onFocus={(e) => e.target.setSelectionRange(text.length, text.length)}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            handleSave();
          }
        }}
        aria-label="Edit message"
        className="block w-full resize-none rounded-md border border-border/60 bg-background px-3 py-2 text-sm outline-none focus:border-primary/50 focus:ring-1 focus:ring-primary/20"
        rows={1}
      />
      <div className="flex flex-wrap items-center justify-end gap-2">
        <p className="min-w-[180px] flex-1 text-[11px] text-muted-foreground">
          Everything after this message is removed from the chat.
          {changesStay &&
            " Changes already made in Badami stay, but you can no longer undo them here."}
        </p>
        <Button size="xs" variant="outline" onClick={onClose}>
          Cancel
        </Button>
        <Button size="xs" onClick={handleSave} disabled={!canSave}>
          Send
        </Button>
      </div>
    </div>
  );
}

function Bubble({
  isUser,
  className,
  children,
}: {
  isUser: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={cn("flex gap-3", isUser && "flex-row-reverse", className)}>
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
          "group relative min-w-0 max-w-[80%] rounded-xl px-3.5 py-2.5 text-sm",
          isUser ? "bg-primary text-primary-foreground" : "bg-muted/50 text-foreground",
        )}
      >
        {children}
      </div>
    </div>
  );
}
