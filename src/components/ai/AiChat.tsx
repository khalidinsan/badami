import { useState } from "react";
import { Bot, CircleHelp, MessageSquare, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useAiChatStore } from "@/stores/aiChatStore";
import "./chatAlerts";
import { ChatList } from "./ChatList";
import { Composer } from "./Composer";
import { Messages } from "./Messages";
import { useChatRefresh } from "./useChatRefresh";

export function AiChat() {
  const activeId = useAiChatStore((s) => s.activeId);
  const [showSidebar, setShowSidebar] = useState(true);

  useChatRefresh();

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
  const waiting = useAiChatStore((s) => !!s.chats[id].run?.approval);
  return (
    <span role="status" className="ml-auto text-[11px] text-muted-foreground">
      {running && (
        <span className="flex items-center gap-1.5">
          {waiting ? (
            <CircleHelp className="h-3 w-3 text-amber-500" />
          ) : (
            <Sparkles className="h-3 w-3 animate-pulse text-primary" />
          )}
          {stopping ? "Stopping..." : waiting ? "Waiting for your answer" : "Generating..."}
        </span>
      )}
    </span>
  );
}
