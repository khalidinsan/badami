import { History, Maximize2, PanelRight, PictureInPicture2, Sparkles, SquarePen, X } from "lucide-react";
import type { ComponentProps } from "react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { useAiChatStore } from "@/stores/aiChatStore";
import { useAiWidgetStore } from "@/stores/aiWidgetStore";
import { useAppTabStore } from "@/stores/appTabStore";
import { useCanDock } from "./AiWidget";
import "./chatAlerts";
import { ChatMark } from "./ChatMark";
import { Composer } from "./Composer";
import { Messages } from "./Messages";
import { useOpenView } from "./openView";
import { useRunLine } from "./replySteps";
import { useChatRefresh } from "./useChatRefresh";

const RECENT = 10;

function openFullPage() {
  useAiWidgetStore.getState().setOpen(false);
  useAppTabStore.getState().openPath("/ai");
}

export default function WidgetChat({ docked, onClose }: { docked: boolean; onClose: () => void }) {
  const activeId = useAiChatStore((s) => s.activeId);
  const title = useAiChatStore((s) => s.conversations?.find((c) => c.id === s.activeId)?.title);
  const canDock = useCanDock();
  useChatRefresh();

  return (
    <>
      <div className="flex shrink-0 items-center gap-0.5 py-3 pr-2.5 pl-4">
        <span className="bg-lead mr-2.5 grid size-9 shrink-0 place-items-center rounded-xl text-white">
          <Sparkles className="size-[18px]" aria-hidden />
        </span>
        <div className="mr-auto min-w-0">
          <p className="truncate text-[13px] leading-[18px] font-semibold" title={title}>
            {title ?? "Badami AI"}
          </p>
          <StateLine id={activeId} />
        </div>
        <HeaderButton label="New chat" onClick={() => useAiChatStore.getState().newChat()}>
          <SquarePen />
        </HeaderButton>
        <ChatMenu activeId={activeId} title={title ?? "New chat"} />
        {canDock && (
          <HeaderButton
            label={docked ? "Float over the page" : "Dock beside the page"}
            onClick={() => useAiWidgetStore.getState().setDocked(!docked)}
          >
            {docked ? <PictureInPicture2 /> : <PanelRight />}
          </HeaderButton>
        )}
        <HeaderButton label="Open the full page" onClick={openFullPage}>
          <Maximize2 />
        </HeaderButton>
        <HeaderButton label="Close" onClick={onClose}>
          <X />
        </HeaderButton>
      </div>
      <Messages key={`messages-${activeId}`} id={activeId} compact />
      <Composer key={`composer-${activeId}`} id={activeId} compact />
    </>
  );
}

/** What the assistant does now, or else what it can see. */
function StateLine({ id }: { id: string }) {
  const running = useRunLine(id);
  const view = useOpenView();
  const sees = view?.shared ? `Sees ${view.place}` : "Doesn't see what you have open";
  return (
    <p
      role={running ? "status" : undefined}
      title={running ?? sees}
      className={cn(
        "truncate text-xs text-muted-foreground",
        running === "Waiting for you" && "font-medium text-almond-ink",
      )}
    >
      {running ?? sees}
    </p>
  );
}

function HeaderButton({ label, className, ...props }: { label: string } & ComponentProps<typeof Button>) {
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      className={cn("size-7 shrink-0", className)}
      aria-label={label}
      title={label}
      {...props}
    />
  );
}

function ChatMenu({ activeId, title }: { activeId: string; title: string }) {
  const conversations = useAiChatStore((s) => s.conversations);
  const hasUnread = useAiWidgetStore((s) => s.unread.length > 0);
  const { selectChat } = useAiChatStore.getState();
  const isEmpty = !conversations?.length;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <HeaderButton
          label={`Chat: ${title}. Switch chat${hasUnread ? ", new reply in another chat" : ""}`}
          title={isEmpty ? "No chats yet" : "Switch chat"}
          disabled={isEmpty}
          className="relative"
        >
          <History />
          {hasUnread && <span className="absolute top-0.5 right-0.5 size-2 rounded-full bg-almond" />}
        </HeaderButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-[260px]">
        <DropdownMenuLabel className="text-[11px] font-semibold text-muted-foreground">
          Recent chats
        </DropdownMenuLabel>
        {conversations?.slice(0, RECENT).map((chat) => (
          <DropdownMenuItem
            key={chat.id}
            onSelect={() => selectChat(chat.id)}
            className={cn(chat.id === activeId && "font-semibold text-blue-ink")}
          >
            <span className="min-w-0 flex-1 truncate">{chat.title}</span>
            <ChatMark id={chat.id} />
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={openFullPage}>All chats</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
