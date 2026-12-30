import { memo, useDeferredValue, useEffect, useRef, useState, type ReactNode } from "react";
import { motion } from "framer-motion";
import { AlertCircle, ArrowDown, Pencil, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { ErrorState, LoadingState } from "@/components/ui/view-state";
import type { ChatMessage } from "@/lib/aiChat";
import { confirmAction } from "@/lib/confirm";
import { toastError } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { useAiChatStore, type ChatNotice } from "@/stores/aiChatStore";
import { SettingsButton, useAutoHeight, useChatModel, useComposerId } from "./Composer";
import { CopyButton, iconButton } from "./CopyButton";
import { EmptyChat } from "./EmptyChat";
import { Markdown } from "./Markdown";
import { ToolActivities } from "./ToolActivities";

export function Messages({
  id,
  compact,
}: {
  id: string;
  compact?: boolean;
}) {
  const messages = useAiChatStore((s) => s.chats[id].messages);
  const load = useAiChatStore((s) => s.chats[id].load);
  const loadError = useAiChatStore((s) => s.chats[id].loadError);
  const running = useAiChatStore((s) => !!s.chats[id].run);
  const waiting = useAiChatStore((s) => !!s.chats[id].run?.approval);
  const deleting = useAiChatStore((s) => s.chats[id].deleting);
  const notice = useAiChatStore((s) => s.chats[id].notice);
  const { problem } = useChatModel(id);
  const { loadMessages } = useAiChatStore.getState();

  const isEmpty = messages.length === 0 && !running && !notice;
  const isEmptyRef = useRef(isEmpty);
  isEmptyRef.current = isEmpty;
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
      // An empty chat is read from its top
      if (stickToBottom.current && !isEmptyRef.current) follow();
    });
    if (contentRef.current) observer.observe(contentRef.current, { box: "border-box" });
    return () => observer.disconnect();
  }, []);

  // Sending a message or asking again always shows the new reply
  useEffect(() => {
    if (running) scrollToBottom();
  }, [running]);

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
        className={cn(
          "h-full overflow-y-auto [overflow-anchor:none]",
          // Room for the shadows of the cards
          !compact && "-mx-5 px-5",
        )}
      >
        <div
          ref={contentRef}
          className={cn(
            "mx-auto flex w-full max-w-[760px] flex-col pt-2 pb-[calc(var(--composer,0px)+1.5rem)]",
            compact && "px-3.5",
            (isEmpty || load !== "ready") && "min-h-full",
          )}
        >
          {load === "loading" && <LoadingState label="Loading messages..." className="flex-1" />}
          {load === "error" && (
            <ErrorState
              title="Couldn't load this chat"
              error={loadError}
              onRetry={() => loadMessages(id)}
              className="flex-1"
            />
          )}
          {load === "ready" && isEmpty && (
            <EmptyChat id={id} compact={compact} />
          )}

          {messages.map((message, i) => (
            <motion.div
              key={message.id}
              initial={running && message === last && message.role === "user" ? { opacity: 0, y: 10 } : false}
              animate={{ opacity: 1, y: 0 }}
              transition={{ type: "spring", stiffness: 420, damping: 34 }}
              className={cn(
                i > 0 &&
                  (message.role === "assistant" && messages[i - 1].role === "assistant"
                    ? "mt-2.5"
                    : "mt-5"),
              )}
            >
              <MessageItem
                chatId={id}
                message={message}
                locked={locked}
                canRegenerate={canRegenerate && message === last}
              />
            </motion.div>
          ))}
          {running && <StreamingReply id={id} compact={compact} />}
          {notice && <NoticeRow id={id} notice={notice} />}
        </div>
      </div>
      {showJump && (
        <Button
          size="sm"
          variant="outline"
          className="elev-raised absolute bottom-[calc(var(--composer,0px)+0.75rem)] left-1/2 -translate-x-1/2"
          onClick={scrollToBottom}
        >
          <ArrowDown />
          {waiting ? "Waiting for your answer" : "Jump to latest"}
        </Button>
      )}
    </div>
  );
}

/** The only part that renders again for every piece of text. */
function StreamingReply({ id, compact }: { id: string; compact?: boolean }) {
  const latest = useAiChatStore((s) => s.chats[id].run?.text ?? "");
  // Text that arrives while Markdown is being rendered is taken together. Once
  // it has moved into the messages, the older text must not show beside it.
  const deferred = useDeferredValue(latest);
  const text = latest.startsWith(deferred) ? deferred : latest;
  const toolStatus = useAiChatStore((s) => {
    const { messages } = s.chats[id];
    return messages[messages.length - 1]?.activities?.find(
      (a) => a.status === "running" || a.status === "waiting",
    )?.status;
  });
  const stopping = useAiChatStore((s) => !!s.chats[id].run?.stopping);
  if (!text && toolStatus) {
    return compact && toolStatus === "running" ? (
      <p className="mt-3 text-xs text-muted-foreground">
        You can keep working. I'll tell you when it's done.
      </p>
    ) : null;
  }
  return (
    <div className="mt-4">
      {text ? (
        <Markdown text={text} streaming />
      ) : (
        <p className="flex items-center gap-2 py-1 text-[13px] text-muted-foreground">
          <Spinner className="text-primary" />
          {stopping ? "Stopping" : "Thinking"}
        </p>
      )}
    </div>
  );
}

function NoticeRow({ id, notice }: { id: string; notice: ChatNotice }) {
  const retry = useAiChatStore((s) => s.retry);
  const { title, detail, settings, retryLabel } = notice;
  return (
    <div
      role="alert"
      className="surface-card mt-4 flex flex-wrap items-center gap-x-3 gap-y-2 p-3"
    >
      <span className="grid size-8 shrink-0 place-items-center rounded-xl bg-warning-soft text-warning-ink">
        <AlertCircle className="size-4" aria-hidden />
      </span>
      <div className="min-w-[180px] flex-1">
        <p className="text-[13px] font-semibold">{title}</p>
        {detail && <p className="break-words text-xs text-muted-foreground">{detail}</p>}
      </div>
      <div className="flex gap-2">
        {settings && <SettingsButton />}
        {retryLabel && (
          <Button
            size="sm"
            variant="secondary"
            onClick={() => retry(id)}
          >
            <RotateCcw />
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
    <div className="space-y-2.5">
      {content && (
        <Bubble isUser={isUser} className={canRegenerate ? "pb-8" : undefined}>
          {isUser ? (
            <div className="whitespace-pre-wrap break-words leading-relaxed">{content}</div>
          ) : (
            <Markdown text={content} />
          )}
          <div
            className={cn(
              "absolute z-10 flex rounded-full transition-opacity",
              isUser ? "right-0" : canRegenerate ? "-left-1.5" : "left-0",
              canRegenerate
                ? "bottom-0"
                : "elev-card pointer-events-none -bottom-5 bg-card p-0.5 opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 focus-within:opacity-100",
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
        <p className="text-xs text-muted-foreground">{CUT_TEXT[cut]}</p>
      )}
      {activities && <ToolActivities chatId={chatId} activities={activities} />}
      {!content && regenerateButton && <div>{regenerateButton}</div>}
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
      className="surface-card space-y-2.5 p-3"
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
        className="block w-full resize-none rounded-xl bg-well px-3 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
        rows={1}
      />
      <div className="flex flex-wrap items-center justify-end gap-2">
        <p className="min-w-[180px] flex-1 text-xs text-muted-foreground">
          Everything after this message is removed from the chat.
          {changesStay &&
            " Changes already made in Badami stay, but you can no longer undo them here."}
        </p>
        <Button size="sm" variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button size="sm" onClick={handleSave} disabled={!canSave}>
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
    <div className={cn("flex", isUser && "justify-end")}>
      <div
        className={cn(
          "group relative min-w-0 text-sm text-foreground",
          isUser ? "bg-lead max-w-[80%] rounded-2xl px-4 py-2.5 text-white" : "w-full",
          className,
        )}
      >
        {children}
      </div>
    </div>
  );
}
