import { memo, useState } from "react";
import dayjs from "dayjs";
import { AnimatePresence, motion } from "framer-motion";
import { Ellipsis, MessageCircle, Pencil, Plus, Search, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "@/components/ui/context-menu";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { SearchField } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import type { MenuDef } from "@/components/ui/menu";
import { Collapse, EASE_OUT, useFlash } from "@/components/ui/motion";
import { Skeleton } from "@/components/ui/skeleton";
import { Tip } from "@/components/ui/tooltip";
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
  const [searching, setSearching] = useState(false);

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
      <div className="p-3 pb-1.5">
        <div className="flex items-center justify-between">
          <Button size="sm" variant="secondary" onClick={newChat}>
            <Plus />
            New chat
          </Button>
          {canSearch && (
            <Tip label={searching ? "Close the search" : "Search chats"}>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={searching ? "Close the search" : "Search chats"}
                aria-expanded={searching}
                onClick={() => {
                  setSearching(!searching);
                  setSearch("");
                }}
              >
                {searching ? <X /> : <Search />}
              </Button>
            </Tip>
          )}
        </div>
        <Collapse open={canSearch && searching}>
          <SearchField autoFocus value={search} onChange={setSearch} label="Search chats" className="pt-2.5" />
        </Collapse>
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
                      // A chat with news glides up
                      layout={chats.length < 100 ? "position" : false}
                      initial={{ opacity: 0, y: -6 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, transition: { duration: 0.12 } }}
                      transition={{ duration: 0.26, ease: EASE_OUT }}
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
            icon={MessageCircle}
            title={query ? "No chats found" : "No chats yet"}
            description={query ? "Try another word." : "Your first message starts one."}
            className="min-h-0 px-2 py-8"
          />
        )}
      </div>
    </nav>
  );
}

const when = (date: string) => {
  const day = dayjs(date);
  return isToday(date) ? `Today, ${day.format("HH:mm")}` : day.format("MMMM D, HH:mm");
};

const ChatRow = memo(function ChatRow({
  conversation: { id, title, updated_at },
}: {
  conversation: AiConversationRow;
}) {
  const isActive = useAiChatStore((s) => s.activeId === id);
  const running = useAiChatStore((s) => !!s.chats[id]?.run);
  const waiting = useAiChatStore((s) => !!s.chats[id]?.run?.approval);
  const deleting = useAiChatStore((s) => !!s.chats[id]?.deleting);
  const [renaming, setRenaming] = useState(false);
  const [renamed, flash] = useFlash();
  const { selectChat, deleteChat, renameChat } = useAiChatStore.getState();

  const handleDelete = () =>
    void confirmAction({
      title: `Delete “${title}”?`,
      description: `The chat and its messages are gone for good.${running ? " Its reply stops too." : ""}`,
      icon: MessageCircle,
      confirmLabel: "Delete chat",
      destructive: true,
      run: () => deleteChat(id),
      runningLabel: "Deleting",
      failedTitle: "Couldn't delete the chat",
    });

  const handleRename = async (value: string) => {
    setRenaming(false);
    const next = value.trim();
    if (!next || next === title) return;
    try {
      await renameChat(id, next);
      flash();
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

  const menu = (): MenuDef => ({
    header: { lead: MessageCircle, title, subtitle: when(updated_at) },
    groups: [{ items: [{ label: "Rename", icon: Pencil, takesFocus: true, onSelect: () => setRenaming(true) }] }],
    danger: [{ label: "Delete chat", icon: Trash2, onSelect: handleDelete }],
  });

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild disabled={deleting}>
        <div
          className={cn(
            "group relative flex items-center rounded-xl text-[13px] transition-colors",
            isActive ? "bg-blue-soft font-semibold text-blue-ink" : "hover:bg-well",
            waiting && !isActive && "bg-almond-soft",
            deleting && "pointer-events-none opacity-50",
            renamed && "motion-glow",
          )}
        >
          <button
            type="button"
            className="flex h-[34px] min-w-0 flex-1 items-center gap-2 rounded-xl pr-2.5 pl-2.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
            onClick={() => selectChat(id)}
            onDoubleClick={() => setRenaming(true)}
            aria-current={isActive || undefined}
            disabled={deleting}
            title={title}
          >
            <span className="min-w-0 flex-1 truncate">{deleting ? "Deleting" : title}</span>
            <span className="transition-opacity group-focus-within:opacity-0 group-hover:opacity-0">
              <ChatMark id={id} />
            </span>
          </button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label={`Actions for ${title}`}
                disabled={deleting}
                className="elev-card absolute right-1.5 grid size-6 place-items-center rounded-full bg-card text-ink-2 opacity-0 outline-none transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 focus-visible:ring-2 focus-visible:ring-ring aria-expanded:opacity-100"
              >
                <Ellipsis className="size-3.5" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" menu={menu} />
          </DropdownMenu>
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent menu={menu} />
    </ContextMenu>
  );
});
