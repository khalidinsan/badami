import { useState } from "react";
import { ArrowUp, ArrowUpRight } from "lucide-react";
import { Art } from "@/components/ui/art";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { askAi } from "./askAi";

const SUGGESTIONS = ["Plan my day", "What is overdue?", "What did I finish this week?"];

/** `roomy` when the card beside it is tall: the suggestions then fill the height. */
export function AskCard({ roomy }: { roomy: boolean }) {
  const [question, setQuestion] = useState("");
  const [opening, setOpening] = useState(false);

  const ask = async (text: string) => {
    if (!text.trim() || opening) return;
    setOpening(true);
    if (await askAi(text.trim())) setQuestion("");
    setOpening(false);
  };

  return (
    <section aria-labelledby="home-ask" className="surface-card flex flex-col justify-center gap-4 rounded-3xl p-5">
      <div className="flex items-center gap-4">
        <Art name="ai" className="size-16" />
        <div className="min-w-0">
          <h2 id="home-ask" className="font-display text-[17px] font-semibold">
            What should we do?
          </h2>
          <p className="text-[13px] text-ink-2">
            Ask in your own words. Badami AI looks things up first and asks before anything risky.
          </p>
        </div>
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void ask(question);
        }}
        className="flex h-11 items-center gap-2 rounded-full border border-input bg-well pr-1.5 pl-4 transition-shadow focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/30"
      >
        <input
          value={question}
          readOnly={opening}
          onChange={(e) => setQuestion(e.target.value)}
          placeholder={opening ? "Opening the chat" : "Ask Badami AI"}
          aria-label="Ask Badami AI"
          className="h-full min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
        />
        <Button
          type="submit"
          size="icon-sm"
          aria-label={opening ? "Opening the chat" : "Ask"}
          title={question.trim() ? "Ask" : "Type a question first"}
          disabled={opening || !question.trim()}
        >
          {opening ? <Spinner /> : <ArrowUp />}
        </Button>
      </form>
      <div className={cn("flex flex-wrap gap-2", roomy && "@4xl:max-h-52 @4xl:flex-1 @4xl:flex-col @4xl:flex-nowrap")}>
        {SUGGESTIONS.map((text) => (
          <button
            key={text}
            type="button"
            disabled={opening}
            onClick={() => void ask(text)}
            className={cn(
              "rounded-full bg-well px-3 py-1.5 text-left text-xs font-medium text-ink-2 transition-colors outline-none hover:bg-blue-soft hover:text-blue-ink focus-visible:ring-2 focus-visible:ring-ring/50 disabled:pointer-events-none",
              roomy && "@4xl:flex @4xl:flex-1 @4xl:items-center @4xl:justify-between @4xl:rounded-xl @4xl:px-4 @4xl:text-[13px]",
            )}
          >
            {text}
            {roomy && <ArrowUpRight aria-hidden className="hidden size-3.5 text-muted-foreground @4xl:block" />}
          </button>
        ))}
      </div>
    </section>
  );
}
