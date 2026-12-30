import { Badge } from "@/components/ui/badge";
import { Spinner } from "@/components/ui/spinner";
import { useAiChatStore } from "@/stores/aiChatStore";
import { useAiWidgetStore } from "@/stores/aiWidgetStore";

/** What goes on in a chat, beside its name in a list. */
export function ChatMark({ id }: { id: string }) {
  const running = useAiChatStore((s) => !!s.chats[id]?.run);
  const waiting = useAiChatStore((s) => !!s.chats[id]?.run?.approval);
  const unread = useAiWidgetStore((s) => s.unread.includes(id));
  if (waiting) {
    return (
      <Badge variant="almond" aria-label="Waiting for your answer">
        Waiting
      </Badge>
    );
  }
  if (running) {
    return (
      <span role="img" aria-label="Replying">
        <Spinner className="size-3.5 text-primary" />
      </span>
    );
  }
  if (!unread) return null;
  return <Badge variant="almond">New</Badge>;
}
