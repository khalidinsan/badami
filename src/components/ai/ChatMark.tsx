import { ShieldAlert } from "lucide-react";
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
      <span role="img" aria-label="Waiting for your answer" title="Waiting for your answer">
        <ShieldAlert className="size-3.5 text-almond-ink" />
      </span>
    );
  }
  if (running) {
    return (
      <span role="img" aria-label="Replying" title="Replying">
        <Spinner className="size-3.5 text-primary" />
      </span>
    );
  }
  if (!unread) return null;
  return (
    <span className="shrink-0 rounded-md bg-almond-soft px-1.5 text-[11px] font-semibold text-almond-ink">
      New
    </span>
  );
}
