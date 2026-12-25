import { createFileRoute } from "@tanstack/react-router";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { CommandPalette } from "@/components/search/CommandPalette";
import { Toaster } from "@/components/ui/sonner";

export const Route = createFileRoute("/search")({
  component: SearchPage,
});

function SearchPage() {
  return (
    <div className="flex h-screen flex-col overflow-hidden rounded-lg border border-border/30">
      <CommandPalette isWindow onClose={() => void getCurrentWindow().close()} />
      <Toaster richColors position="bottom-center" />
    </div>
  );
}
