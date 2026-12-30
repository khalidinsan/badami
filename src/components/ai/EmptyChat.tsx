import {
  ArrowUpRight,
  CalendarCheck,
  ChartColumn,
  CheckSquare,
  Clock,
  Database,
  FileText,
  FolderPlus,
  Globe,
  HardDrive,
  KeyRound,
  ListTree,
  Search,
  Server,
  Settings,
  Terminal,
  type LucideIcon,
} from "lucide-react";
import { Art } from "@/components/ui/art";
import { cn } from "@/lib/utils";
import { useAiChatStore } from "@/stores/aiChatStore";
import { useChatModel, useComposerId } from "./Composer";
import { useOpenView } from "./openView";

type Suggestion = [icon: LucideIcon, text: string];

const GENERAL: Suggestion[] = [
  [CalendarCheck, "What is due today, and what is overdue?"],
  [Server, "Check the disk space on my servers"],
  [HardDrive, "Which local dev services are running?"],
];

/** On the AI page, where nothing else is open */
const FULL_PAGE: Suggestion[] = [
  ...GENERAL,
  [FolderPlus, "Create a project for a website launch, with tasks"],
  [Database, "Show the largest tables in a database"],
  [Globe, "Write an API request and test it"],
];

const PROJECT: Suggestion[] = [
  [FileText, "Summarize this project"],
  [CheckSquare, "What is still open in this project?"],
  [Clock, "What is overdue in this project?"],
];
const SERVER: Suggestion[] = [
  [Server, "Check the disk space on this server"],
  [FileText, "Are there errors in the logs?"],
  [ChartColumn, "What uses the most memory here?"],
];
const PLANNING: Suggestion[] = [
  [CalendarCheck, "Plan my day"],
  [Clock, "What is overdue?"],
  [CheckSquare, "Move today's open tasks to tomorrow"],
];
const TASKS: Suggestion[] = [
  [CheckSquare, "What should I do first?"],
  [Clock, "What is overdue?"],
  [CalendarCheck, "Which tasks have no due date?"],
];
const LOCAL_DEV: Suggestion[] = [
  [HardDrive, "Is everything running?"],
  [Globe, "Why is my site not loading?"],
  [FileText, "Are there errors in the local logs?"],
];
const SETTINGS: Suggestion[] = [
  [Settings, "Switch to the light theme"],
  [Clock, "Make the focus sessions longer"],
  [Search, "Is sync working?"],
];

/** Sent as they are, by what is open: an item, or else the type of the page */
const SUGGESTIONS: Record<string, Suggestion[] | undefined> = {
  planning: PLANNING,
  day: PLANNING,
  tasks: TASKS,
  task_list: TASKS,
  task: [
    [ListTree, "Split this task into subtasks"],
    [FileText, "Write notes for this task"],
    [CalendarCheck, "When do I have time for this task?"],
  ],
  selected_tasks: [
    [CheckSquare, "Which of these should I do first?"],
    [CalendarCheck, "Move these tasks to tomorrow"],
    [FileText, "Summarize these tasks"],
  ],
  projects: [
    [Clock, "Which projects have overdue tasks?"],
    [FolderPlus, "Create a project for a website launch, with tasks"],
    [FileText, "Summarize my active projects"],
  ],
  project: PROJECT,
  page: [
    [FileText, "Summarize this page"],
    [CheckSquare, "Turn this page into tasks"],
    [Search, "What is missing on this page?"],
  ],
  servers: [
    [Server, "Check the disk space on my servers"],
    [Terminal, "Which servers can you reach?"],
    [Search, "List my saved servers"],
  ],
  server: SERVER,
  remote_file: [
    [FileText, "Explain this file"],
    [Search, "Is there a mistake in this file?"],
    [Server, "What uses this file on the server?"],
  ],
  credentials: [
    [Clock, "Which credentials expire soon?"],
    [Search, "Find a credential for me"],
    [KeyRound, "Which credentials have no project?"],
  ],
  credential: [
    [Search, "Where is this credential used?"],
    [Clock, "When does this credential expire?"],
    [KeyRound, "Which credentials expire soon?"],
  ],
  api: [
    [Globe, "Write an API request and test it"],
    [Search, "List my API collections"],
    [Clock, "Which requests failed lately?"],
  ],
  api_request: [
    [FileText, "Explain this request"],
    [Globe, "Send this request and check the response"],
    [Search, "Why does this request fail?"],
  ],
  database: [
    [Database, "Which databases do I have?"],
    [ChartColumn, "Show the largest tables in a database"],
    [Search, "Find a saved query"],
  ],
  db_connection: [
    [ChartColumn, "Find the largest tables"],
    [ListTree, "How are these tables connected?"],
    [Database, "Write a query for this database"],
  ],
  table: [
    [FileText, "Explain this table"],
    [Database, "Write a query for this table"],
    [ChartColumn, "Summarize what is in this table"],
  ],
  sql_query: [
    [FileText, "Explain this query"],
    [Search, "Is there a mistake in this query?"],
    [ChartColumn, "Make this query faster"],
  ],
  "local-dev": LOCAL_DEV,
  local_dev_tab: LOCAL_DEV,
  stats: [
    [ChartColumn, "How productive was I this week?"],
    [Clock, "Where did my focus time go?"],
    [CheckSquare, "What did I finish this week?"],
  ],
  settings: SETTINGS,
  settings_section: SETTINGS,
};

/** A chat without messages: what the assistant can see, and a few ways to start. */
export function EmptyChat({ id, compact }: { id: string; compact?: boolean }) {
  const composerId = useComposerId(id);
  const view = useOpenView();
  const { problem } = useChatModel(id);
  const seen = view?.shared ? view : null;
  const suggestions = view
    ? ((seen && SUGGESTIONS[seen.kind]) ?? GENERAL)
    : FULL_PAGE;

  const ask = (text: string) => {
    const { chats, setDraft, send } = useAiChatStore.getState();
    const { draft } = chats[id];
    setDraft(id, text);
    if (!problem) {
      void send(id);
      // It was not part of this question.
      if (draft) setDraft(id, draft);
    }
    document.getElementById(composerId)?.focus();
  };

  return (
    <div
      className={cn(
        "motion-page flex flex-1 flex-col items-center gap-6 [@media(max-height:780px)]:gap-4",
        compact ? "justify-between" : "justify-center",
      )}
    >
      <div className={cn("flex flex-col items-center text-center", compact && "my-auto")}>
        <Art name="ai" className={cn(
            "[@media(max-height:560px)]:hidden",
            compact ? "size-28" : "size-40 [@media(max-height:780px)]:size-24",
          )} />
        <h2
          className={cn(
            "mt-2 line-clamp-2 break-words font-display font-bold",
            compact ? "text-xl" : "text-[26px] leading-8",
          )}
        >
          {seen ? `Ask about ${seen.name}` : "What should we do?"}
        </h2>
        <p className={cn("mt-1 max-w-md text-muted-foreground", compact ? "text-[13px]" : "text-sm")}>
          {seen
            ? `I can see ${seen.noun} you have open. I ask first before anything risky.`
            : "I can work with your tasks, projects, servers, credentials, APIs, databases, and local dev. I ask first before anything risky."}
        </p>
      </div>
      <div className={cn("grid w-full auto-rows-fr gap-2", !compact && "sm:grid-cols-2 [@media(max-height:560px)]:[&>:nth-child(n+5)]:hidden")}>
        {suggestions.map(([Icon, text]) => (
          <button
            key={text}
            type="button"
            onClick={() => ask(text)}
            className="press-row group surface-card flex items-center gap-2.5 p-2 text-left text-[13px] font-medium outline-none hover:bg-well focus-visible:ring-2 focus-visible:ring-ring/50"
          >
            <span className="grid size-8 shrink-0 place-items-center rounded-xl bg-blue-soft text-blue-ink">
              <Icon className="size-4" aria-hidden />
            </span>
            <span className="min-w-0 flex-1">{text}</span>
            <ArrowUpRight
              className="mr-1.5 size-3.5 shrink-0 text-muted-foreground transition-transform duration-150 group-hover:translate-x-0.5 group-hover:-translate-y-0.5"
              aria-hidden
            />
          </button>
        ))}
      </div>
    </div>
  );
}
