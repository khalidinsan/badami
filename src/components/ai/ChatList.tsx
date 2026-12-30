import { memo, useState } from "react";
import { CircleHelp, Loader2, MessageSquare, Pencil, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/view-state";
import { confirmAction } from "@/lib/confirm";
import { toastError } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { useAiChatStore } from "@/stores/aiChatStore";
import type { AiConversationRow } from "@/types/db";

const SEARCH_FROM = 8;

export function ChatList() {
  const conversations = useAiChatStore((s) => s.conversations);
  const error = useAiChatStore((s) => s.listError);
  const { loadConversations, newChat } = useAiChatStore.getState();
  const [search, setSearch] = useState("");

  const canSearch = (conversations?.length ?? 0) >= SEARCH_FROM;
  const query = canSearch ? search.trim().toLowerCase() : "";
  const found = query
    ? conversations?.filter((c) => c.title.toLowerCase().includes(query))
    : conversations;

  return (
    <div className="flex w-[220px] shrink-0 flex-col overflow-hidden border-r border-border/40 bg-card/30">
      <div className="flex items-center justify-between border-b border-border/40 px-3 py-2">
        <span className="text-xs font-semibold text-muted-foreground">Chats</span>
        <Button variant="ghost" size="icon" className="h-6 w-6" onClick={newChat} aria-label="New chat">
          <Plus className="h-3 w-3" />
        </Button>
      </div>
      {canSearch && (
        <div className="px-1.5 pt-1.5">
          <Input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") setSearch("");
            }}
            placeholder="Search chats"
            aria-label="Search chats"
            className="h-7 px-2 text-xs md:text-xs"
          />
        </div>
      )}
      <div className="flex-1 space-y-0.5 overflow-y-auto overflow-x-hidden p-1.5">
        {!!error && (
          <ErrorState compact title="Couldn't load chats" error={error} onRetry={loadConversations} />
        )}
        {found?.map((conversation) => (
          <ChatRow key={conversation.id} conversation={conversation} />
        ))}
        {!conversations && !error && <LoadingState compact label="Loading chats..." />}
        {found?.length === 0 && !error && (
          <EmptyState compact title={query ? "No chats found" : "No chats yet"} />
        )}
      </div>
    </div>
  );
}

const rowButton =
  "shrink-0 px-1.5 py-1.5 opacity-0 transition-opacity focus-visible:opacity-100 group-hover:opacity-60 hover:opacity-100";

const ChatRow = memo(function ChatRow({
  conversation: { id, title },
}: {
  conversation: AiConversationRow;
}) {
  const isActive = useAiChatStore((s) => s.activeId === id);
  const running = useAiChatStore((s) => !!s.chats[id]?.run);
  const waiting = useAiChatStore((s) => !!s.chats[id]?.run?.approval);
  const deleting = useAiChatStore((s) => !!s.chats[id]?.deleting);
  const [renaming, setRenaming] = useState(false);
  const { selectChat, deleteChat, renameChat } = useAiChatStore.getState();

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

  const handleRename = async (value: string) => {
    setRenaming(false);
    const next = value.trim();
    if (!next || next === title) return;
    try {
      await renameChat(id, next);
    } catch (err) {
      toastError("Couldn't rename the chat", err, () => void handleRename(next));
    }
  };

  if (renaming) {
    return (
      <Input
        defaultValue={title}
        aria-label="Chat name"
        autoFocus
        onFocus={(e) => e.target.select()}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Enter") e.currentTarget.blur();
          if (e.key === "Escape") {
            e.currentTarget.value = title;
            e.currentTarget.blur();
          }
        }}
        onBlur={(e) => void handleRename(e.target.value)}
        className="h-7 px-2 text-xs md:text-xs"
      />
    );
  }

  return (
    <div
      className={cn(
        "group flex items-center rounded-md text-xs transition-colors",
        isActive ? "bg-primary/10 text-foreground" : "text-muted-foreground hover:bg-muted/40",
        waiting && "bg-amber-500/10 text-foreground",
        deleting && "pointer-events-none opacity-50",
      )}
    >
      <button
        className="flex min-w-0 flex-1 items-center gap-2 py-1.5 pl-2.5 text-left"
        onClick={() => selectChat(id)}
        onDoubleClick={() => setRenaming(true)}
        aria-current={isActive || undefined}
        disabled={deleting}
        title={waiting ? `${title} (waiting for your answer)` : title}
      >
        {waiting ? (
          <CircleHelp
            className="h-3 w-3 shrink-0 text-amber-500"
            role="img"
            aria-label="Waiting for your answer"
          />
        ) : running ? (
          <Loader2 className="h-3 w-3 shrink-0 animate-spin text-primary" role="img" aria-label="Replying" />
        ) : (
          <MessageSquare className="h-3 w-3 shrink-0" />
        )}
        <span className="truncate">{title}</span>
      </button>
      <button
        className={rowButton}
        onClick={() => setRenaming(true)}
        aria-label={`Rename ${title}`}
        disabled={deleting}
      >
        <Pencil className="h-3 w-3" />
      </button>
      <button
        className={cn(rowButton, "pr-2.5 hover:text-destructive")}
        onClick={handleDelete}
        aria-label={`Delete ${title}`}
        disabled={deleting}
      >
        <Trash2 className="h-3 w-3" />
      </button>
    </div>
  );
});
