import { createFileRoute } from "@tanstack/react-router";
import { StickyNote } from "@/components/today/StickyNote";
import { Toaster } from "@/components/ui/sonner";

export const Route = createFileRoute("/today")({
  component: TodayPage,
});

function TodayPage() {
  return (
    <>
      <StickyNote />
      {/* Above the field for a new task */}
      <Toaster position="center" bottom={60} />
    </>
  );
}
