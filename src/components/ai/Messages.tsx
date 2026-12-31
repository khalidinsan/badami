import { memo, useDeferredValue, useEffect, useRef, useState, type ReactNode } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { ArrowDown, ArrowUp, Pencil, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import { EASE_LEAVE, EASE_OUT } from "@/components/ui/motion";
import { Notice, NoticeSlot } from "@/components/ui/notice";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Tip } from "@/components/ui/tooltip";
import { ErrorState } from "@/components/ui/view-state";
import type { ChatMessage } from "@/lib/aiChat";
import { confirmAction } from "@/lib/confirm";
import { errorText, toastError } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { useAiChatStore, type ChatNotice } from "@/stores/aiChatStore";
import { SettingsButton, useAutoHeight, useChatModel, useComposerId } from "./Composer";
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
            "@container mx-auto flex w-full max-w-[760px] flex-col pt-2 pb-[calc(var(--composer,0px)+1.5rem)]",
            compact && "px-3.5",
            (isEmpty || load !== "ready") && "min-h-full",
          )}
        >
          {load === "loading" && <ChatSkeleton />}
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
      <AnimatePresence>
        {showJump && (
          <motion.div
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 6, transition: { duration: 0.12, ease: EASE_LEAVE } }}
            transition={{ duration: 0.26, ease: EASE_OUT }}
            className="pointer-events-none absolute inset-x-0 bottom-[calc(var(--composer,0px)+0.75rem)] flex justify-center"
          >
            <Button size="sm" variant="outline" className="elev-raised pointer-events-auto" onClick={scrollToBottom}>
              <ArrowDown />
              {waiting ? "Waiting for your answer" : "Jump to latest"}
            </Button>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

/** The shape of a chat */
function ChatSkeleton() {
  return (
    <div role="status" className="view-state-delayed space-y-5">
      <span className="sr-only">Opening the chat</span>
      <Skeleton className="ml-auto h-10 w-2/5 rounded-2xl rounded-br-md" />
      <Skeleton className="h-24 w-4/5 rounded-2xl rounded-bl-md" />
      <Skeleton className="ml-auto h-10 w-1/3 rounded-2xl rounded-br-md" />
      <Skeleton className="h-16 w-3/5 rounded-2xl rounded-bl-md" />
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
    <Bubble isUser={false} className="mt-4">
      {text ? (
        <Markdown text={text} streaming />
      ) : (
        <p className="flex items-center gap-2 text-[13px] text-muted-foreground">
          <Spinner className="text-primary" />
          {stopping ? "Stopping" : "Thinking"}
        </p>
      )}
    </Bubble>
  );
}

function NoticeRow({ id, notice }: { id: string; notice: ChatNotice }) {
  const retry = useAiChatStore((s) => s.retry);
  const { title, detail, settings, retryLabel } = notice;
  return (
    <Notice
      tone="danger"
      title={title}
      className="motion-page mt-4"
    >
      {detail}
      {(settings || retryLabel) && (
        <span className="flex flex-wrap gap-2 pt-2.5">
          {settings && <SettingsButton />}
          {retryLabel && (
            <Button size="sm" variant={settings ? "ghost" : "outline"} onClick={() => retry(id)}>
              <RotateCcw />
              {retryLabel}
            </Button>
          )}
        </span>
      )}
    </Notice>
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

/** Rejects when the old answer is still there */
async function regenerate(chatId: string) {
  const { chats, regenerate } = useAiChatStore.getState();
  const messages = chats[chatId]?.messages ?? [];
  if (hasChanges(messages, messages.map((m) => m.role).lastIndexOf("user"))) {
    const confirmed = await confirmAction({
      title: "Answer again?",
      description:
        "What this answer changed in Badami stays, but you can't undo it here any more. The new answer may do it again.",
      icon: RotateCcw,
      confirmLabel: "Answer again",
    });
    if (!confirmed) return;
  }
  await regenerate(chatId);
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

  const [againError, setAgainError] = useState<unknown>(null);
  const answerAgain = () => {
    setAgainError(null);
    regenerate(chatId).catch((err) => {
      console.error("Couldn't answer again", err);
      setAgainError(err);
    });
  };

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
    <Button type="button" variant="ghost" size="sm" className="h-7 text-xs" onClick={answerAgain}>
      <RotateCcw className="size-3.5" />
      Answer again
    </Button>
  );

  return (
    <div className="space-y-2.5">
      {content && (
        <div className={cn("group relative", canRegenerate && "pb-9")}>
          <Bubble isUser={isUser}>
            {isUser ? (
              <div className="whitespace-pre-wrap break-words leading-relaxed">{content}</div>
            ) : (
              <Markdown text={content} />
            )}
          </Bubble>
          <div
            className={cn(
              "absolute z-10 flex rounded-full transition-opacity",
              isUser ? "right-0" : canRegenerate ? "left-1" : "left-0",
              canRegenerate
                ? "bottom-0"
                : "elev-card pointer-events-none -bottom-5 bg-card p-0.5 opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 focus-within:opacity-100",
            )}
          >
            {canRegenerate ? (
              <CopyButton text={content} label="Copy message" className="h-7 text-xs">Copy</CopyButton>
            ) : (
              <CopyButton text={content} label="Copy message" className="size-7" />
            )}
            {isUser && (
              <Tip label="Edit message">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="size-7"
                  onClick={() => setEditing(content)}
                  disabled={locked}
                  aria-label="Edit message"
                >
                  <Pencil className="size-3.5" />
                </Button>
              </Tip>
            )}
            {regenerateButton}
          </div>
        </div>
      )}
      {cut && (
        <p className="text-xs text-muted-foreground">{CUT_TEXT[cut]}</p>
      )}
      {activities && (
        <div className="@lg:max-w-[88%]">
          <ToolActivities chatId={chatId} activities={activities} />
        </div>
      )}
      {!content && regenerateButton && <div>{regenerateButton}</div>}
      <NoticeSlot>
        {againError !== null && (
          <Notice
            title="Couldn't answer again"
            action={<Button size="sm" variant="outline" onClick={answerAgain}>Try again</Button>}
          >
            {errorText(againError)}
          </Notice>
        )}
      </NoticeSlot>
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
      className="motion-page space-y-2.5 rounded-2xl bg-well p-3"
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
        className="block w-full resize-none rounded-xl border border-ring bg-card px-3 py-2 text-sm ring-1 ring-ring outline-none"
        rows={1}
      />
      <div className="flex flex-wrap items-center justify-end gap-2">
        <p className="min-w-[180px] flex-1 text-xs text-muted-foreground">
          The answers below it are replaced.
          {changesStay &&
            " What they changed in Badami stays, but you can't undo it here any more."}
        </p>
        <Button size="sm" variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button size="sm" onClick={handleSave} disabled={!canSave}>
          <ArrowUp />
          Send
        </Button>
      </div>
    </div>
  );
}

/** What was said: questions on the right in blue, answers on the left on a card */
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
    <div className={cn("flex", isUser && "justify-end", className)}>
      <div
        className={cn(
          "min-w-0 rounded-2xl px-4 py-2.5 text-sm",
          isUser
            ? "bg-lead max-w-[80%] rounded-br-md text-white"
            : "elev-card max-w-[94%] rounded-bl-md bg-card text-foreground @lg:max-w-[88%]",
        )}
      >
        {children}
      </div>
    </div>
  );
}
