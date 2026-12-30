import { createFileRoute } from "@tanstack/react-router";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { CommandPalette } from "@/components/search/CommandPalette";
import { Toaster } from "@/components/ui/sonner";

export const Route = createFileRoute("/search")({
  component: SearchPage,
});

function SearchPage() {
  return (
    <>
      <CommandPalette isWindow onClose={() => void getCurrentWindow().close()} />
      <Toaster richColors position="bottom-center" />
    </>
  );
}
