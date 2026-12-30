import { createFileRoute } from "@tanstack/react-router";
import dayjs from "dayjs";
import { AskCard } from "@/components/home/AskCard";
import { LiveNowCard } from "@/components/home/LiveNowCard";
import { RecentSection } from "@/components/home/RecentSection";
import { TodayCard } from "@/components/home/TodayCard";
import { UpNextCard } from "@/components/home/UpNextCard";
import { useHomeTasks, type HomeTasks } from "@/components/home/useHomeTasks";
import { PageHeader } from "@/components/ui/page-header";

export const Route = createFileRoute("/home/")({
  component: () => null,
});

function greeting() {
  const hour = dayjs().hour();
  if (hour >= 5 && hour < 12) return "Good morning";
  return hour >= 12 && hour < 18 ? "Good afternoon" : "Good evening";
}

function summary({ loaded, open, closed, today }: HomeTasks) {
  const date = dayjs(today).format("dddd, MMMM D");
  if (!loaded) return date;
  const overdue = open.filter((t) => t.due_date && t.due_date < today).length;
  const count = open.length - overdue + closed.length;
  const done = closed.filter((t) => t.status === "done").length;
  const parts = [
    count === 0 ? "Nothing due today" : `${count} ${count === 1 ? "task" : "tasks"} today`,
    done > 0 && `${done} done`,
    overdue > 0 && `${overdue} overdue`,
  ];
  return `${date}. ${parts.filter(Boolean).join(", ")}.`;
}

export function HomePage() {
  const tasks = useHomeTasks();
  return (
    <div className="@container h-full overflow-y-auto">
      <PageHeader title={greeting()} subtitle={summary(tasks)} />
      <div className="mx-auto max-w-[1400px] space-y-5 px-6 pt-2 pb-24">
        <div className="grid grid-cols-1 gap-5 @4xl:grid-cols-[minmax(0,1.75fr)_minmax(0,1fr)]">
          <UpNextCard tasks={tasks} />
          <LiveNowCard />
          <TodayCard tasks={tasks} />
          <AskCard roomy={tasks.open.length + tasks.closed.length > 3} />
        </div>
        <RecentSection />
      </div>
    </div>
  );
}
