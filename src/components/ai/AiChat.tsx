import { useEffect, useRef, useState } from "react";
import { PanelLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { StatusPill } from "@/components/ui/status-pill";
import { useAiChatStore } from "@/stores/aiChatStore";
import "./chatAlerts";
import { ChatList } from "./ChatList";
import { Composer } from "./Composer";
import { Messages } from "./Messages";
import { useRunLine } from "./replySteps";
import { useChatRefresh } from "./useChatRefresh";

export function AiChat() {
  const activeId = useAiChatStore((s) => s.activeId);
  const title = useAiChatStore((s) => s.conversations?.find((c) => c.id === s.activeId)?.title);
  const [showSidebar, setShowSidebar] = useState(() => window.innerWidth >= 900);
  const chatRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLDivElement>(null);

  useChatRefresh();

  // The message field floats over the messages, which end above it.
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      const height = (entry.target as HTMLElement).offsetHeight;
      chatRef.current?.style.setProperty("--composer", `${height}px`);
    });
    if (composerRef.current) observer.observe(composerRef.current);
    return () => observer.disconnect();
  }, []);

  return (
    <div className="flex h-full flex-col">
      <PageHeader
        title="Badami AI"
        subtitle={title ?? "New chat"}
        actions={
          <>
            <RunStatus id={activeId} />
            <Button
              variant="ghost"
              size="icon"
              onClick={() => setShowSidebar(!showSidebar)}
              aria-label={showSidebar ? "Hide chat list" : "Show chat list"}
              title={showSidebar ? "Hide chat list" : "Show chat list"}
              aria-expanded={showSidebar}
            >
              <PanelLeft />
            </Button>
          </>
        }
      />
      <div className="flex min-h-0 flex-1 gap-5 px-6 pt-1 pb-6">
        {showSidebar && <ChatList />}
        <div ref={chatRef} className="relative flex min-w-0 flex-1 flex-col">
          {/* Keyed, so scroll position and focus start fresh in every chat */}
          <Messages key={`messages-${activeId}`} id={activeId} />
          <div
            ref={composerRef}
            className="absolute inset-x-0 bottom-0 mx-auto w-full max-w-[760px]"
          >
            <Composer key={`composer-${activeId}`} id={activeId} />
          </div>
        </div>
      </div>
    </div>
  );
}

function RunStatus({ id }: { id: string }) {
  const line = useRunLine(id);
  const waiting = useAiChatStore((s) => !!s.chats[id].run?.approval);
  return (
    <span role="status">
      {line && <StatusPill tone={waiting ? "new" : "working"}>{line}</StatusPill>}
    </span>
  );
}
