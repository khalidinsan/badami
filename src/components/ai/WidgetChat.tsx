import { Bot, ChevronDown, Maximize2, PanelRight, PictureInPicture2, Plus, X } from "lucide-react";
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
import { useAppTabStore, type AppTabType } from "@/stores/appTabStore";
import { useCanDock } from "./AiWidget";
import "./chatAlerts";
import { Composer } from "./Composer";
import { Messages } from "./Messages";
import { useChatRefresh } from "./useChatRefresh";

const RECENT = 10;

/** What people are likely to want on each page */
const SUGGESTIONS: Partial<Record<AppTabType, string[]>> = {
  planning: ["Plan my day", "What is overdue?", "Move today's open tasks to tomorrow"],
  tasks: ["What should I do first?", "Split this task into subtasks", "Which tasks have no due date?"],
  projects: ["Which projects have overdue tasks?", "Create a project with tasks"],
  project: ["Summarize this", "Turn this into tasks", "What is still open in this project?"],
  servers: ["Check the disk space on this server", "Are there errors in the logs?"],
  credentials: ["Which credentials expire soon?", "Where is this credential used?"],
  api: ["Explain this request", "Send this request and check the response"],
  database: ["Explain this table", "Write a query for this table", "Find the largest tables"],
  "local-dev": ["Is everything running?", "Why is my site not loading?"],
  stats: ["How productive was I this week?"],
  settings: ["Switch to the light theme", "Make the focus sessions longer"],
};

export default function WidgetChat({ docked, onClose }: { docked: boolean; onClose: () => void }) {
  const activeId = useAiChatStore((s) => s.activeId);
  const page = useAppTabStore((s) => s.tabs.find((t) => t.id === s.activeTabId)?.type);
  const canDock = useCanDock();
  useChatRefresh();

  const openFullPage = () => {
    useAiWidgetStore.getState().setOpen(false);
    useAppTabStore.getState().openPath("/ai");
  };

  return (
    <>
      <div className="flex shrink-0 items-center gap-0.5 border-b border-border/40 py-1.5 pl-3 pr-1.5">
        <Bot className="mr-1 h-4 w-4 shrink-0 text-primary" />
        <ChatMenu activeId={activeId} />
        <HeaderButton label="New chat" onClick={() => useAiChatStore.getState().newChat()}>
          <Plus />
        </HeaderButton>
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
      <Messages
        key={`messages-${activeId}`}
        id={activeId}
        suggestions={page && SUGGESTIONS[page]}
        compact
      />
      <Composer key={`composer-${activeId}`} id={activeId} compact />
    </>
  );
}

function HeaderButton({ label, ...props }: { label: string } & ComponentProps<typeof Button>) {
  return (
    <Button
      variant="ghost"
      size="icon"
      className="h-7 w-7 shrink-0 text-muted-foreground [&_svg]:size-3.5"
      aria-label={label}
      title={label}
      {...props}
    />
  );
}

function ChatMenu({ activeId }: { activeId: string }) {
  const conversations = useAiChatStore((s) => s.conversations);
  const { selectChat } = useAiChatStore.getState();
  const title = conversations?.find((c) => c.id === activeId)?.title ?? "New chat";
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={`Chat: ${title}. Switch chat`}
        disabled={!conversations?.length}
        className="mr-auto flex min-w-0 items-center gap-1 rounded px-1 py-0.5 text-sm font-medium outline-none hover:bg-muted/50 focus-visible:bg-muted/50 disabled:pointer-events-none"
      >
        <span className="truncate">{title}</span>
        {!!conversations?.length && (
          <ChevronDown className="h-3 w-3 shrink-0 text-muted-foreground" />
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-[260px]">
        <DropdownMenuLabel className="text-[10px] text-muted-foreground">Recent chats</DropdownMenuLabel>
        <DropdownMenuSeparator />
        {conversations?.slice(0, RECENT).map((chat) => (
          <DropdownMenuItem
            key={chat.id}
            onSelect={() => selectChat(chat.id)}
            className={cn("text-xs", chat.id === activeId && "font-medium text-primary")}
          >
            <span className="truncate">{chat.title}</span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
