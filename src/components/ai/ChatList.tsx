import { memo, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState, ErrorState } from "@/components/ui/view-state";
import { confirmAction } from "@/lib/confirm";
import { isToday } from "@/lib/dateUtils";
import { toastError } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { useAiChatStore } from "@/stores/aiChatStore";
import type { AiConversationRow } from "@/types/db";
import { ChatMark } from "./ChatMark";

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

  const groups = [
    { label: "Today", chats: found?.filter((c) => isToday(c.updated_at)) ?? [] },
    { label: "Earlier", chats: found?.filter((c) => !isToday(c.updated_at)) ?? [] },
  ];

  return (
    <nav
      aria-label="Chats"
      className="surface-card flex w-[232px] shrink-0 flex-col overflow-hidden"
    >
      <div className="space-y-2.5 p-3 pb-1.5">
        <Button variant="secondary" onClick={newChat}>
          <Plus />
          New chat
        </Button>
        {canSearch && (
          <Input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") setSearch("");
            }}
            placeholder="Search chats"
            aria-label="Search chats"
            className="h-8 rounded-full text-[13px] md:text-[13px]"
          />
        )}
      </div>
      <div className="flex-1 overflow-x-hidden overflow-y-auto px-3 pb-3">
        {!!error && (
          <ErrorState compact title="Couldn't load chats" error={error} onRetry={loadConversations} />
        )}
        {groups.map(
          ({ label, chats }) =>
            chats.length > 0 && (
              <section key={label} aria-label={label} className="pt-1.5 pb-2">
                <h2 className="pb-1.5 text-[11px] font-semibold text-muted-foreground">{label}</h2>
                <AnimatePresence initial={false}>
                  {chats.map((conversation) => (
                    <motion.div
                      key={conversation.id}
                      initial={{ opacity: 0, y: -6 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, x: -12, transition: { duration: 0.16 } }}
                      transition={{ type: "spring", stiffness: 420, damping: 34 }}
                    >
                      <ChatRow conversation={conversation} />
                    </motion.div>
                  ))}
                </AnimatePresence>
              </section>
            ),
        )}
        {!conversations && !error && (
          <div role="status" aria-label="Loading chats" className="view-state-delayed space-y-2 pt-2">
            {["w-4/5", "w-3/5", "w-2/3"].map((width) => (
              <Skeleton key={width} className={cn("h-7", width)} />
            ))}
          </div>
        )}
        {found?.length === 0 && !error && (
          <EmptyState
            compact
            title={query ? "No chats found" : "No chats yet"}
            description={query ? "Try another word." : "Your first message starts one."}
          />
        )}
      </div>
    </nav>
  );
}

const rowButton =
  "shrink-0 rounded-full p-1.5 opacity-0 transition-opacity focus-visible:opacity-100 group-hover:opacity-60 hover:opacity-100";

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
        className="h-[34px] px-2.5 text-[13px] md:text-[13px]"
      />
    );
  }

  return (
    <div
      className={cn(
        "group flex items-center rounded-xl pr-1 text-[13px] transition-colors",
        isActive ? "bg-blue-soft font-semibold text-blue-ink" : "hover:bg-well",
        waiting && !isActive && "bg-almond-soft",
        deleting && "pointer-events-none opacity-50",
      )}
    >
      <button
        className="flex min-w-0 flex-1 items-center gap-2 rounded-xl py-[7px] pl-2.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
        onClick={() => selectChat(id)}
        onDoubleClick={() => setRenaming(true)}
        aria-current={isActive || undefined}
        disabled={deleting}
        title={waiting ? `${title} (waiting for your answer)` : title}
      >
        <span className="min-w-0 flex-1 truncate">{deleting ? "Deleting..." : title}</span>
        <ChatMark id={id} />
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
        className={cn(rowButton, "hover:text-danger-ink")}
        onClick={handleDelete}
        aria-label={`Delete ${title}`}
        disabled={deleting}
      >
        <Trash2 className="h-3 w-3" />
      </button>
    </div>
  );
});
