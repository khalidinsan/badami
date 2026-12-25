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
      <Toaster richColors position="bottom-center" />
    </>
  );
}
