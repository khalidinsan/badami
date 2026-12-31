import { useEffect, useState } from "react";
import { ArrowLeft, ArrowRight, Search } from "lucide-react";
import { Dialog as DialogPrimitive } from "radix-ui";
import { openSettings } from "@/components/settings/openSettings";
import { AppTile, type TileName } from "@/components/ui/app-tile";
import { Art } from "@/components/ui/art";
import { Button } from "@/components/ui/button";
import { DialogTitle } from "@/components/ui/dialog";
import { StepSlide } from "@/components/ui/motion";
import { Plate } from "@/components/ui/plate";
import { openTarget } from "@/lib/openTarget";
import { isMacOS } from "@/lib/platform";
import { cn } from "@/lib/utils";
import { useSettingsStore } from "@/stores/settingsStore";

const MOD = isMacOS() ? "⌘ " : "Ctrl+";

const PLACES: { tile: TileName; title: string; detail: string }[] = [
  { tile: "tasks", title: "Plan your work", detail: "Tasks, calendar, notes" },
  { tile: "servers", title: "Manage servers", detail: "Terminal, files, databases" },
  { tile: "api", title: "Test your APIs", detail: "Requests and responses" },
];

const GOOD_TO_KNOW: { tile: TileName | "search"; title: string; detail: string }[] = [
  { tile: "projects", title: "Projects and pages", detail: "Briefs and notes stay with the tasks they belong to." },
  { tile: "tasks", title: "Tasks", detail: "As a list or a board, with steps, labels, and dates." },
  { tile: "planning", title: "Daily planning", detail: "Drag tasks onto a day, and see how far you are." },
  { tile: "today", title: "Today window", detail: "A small window with your tasks and the focus timer." },
  { tile: "search", title: `Search with ${MOD}K`, detail: "Go to any task, page, server, or database." },
  { tile: "ai", title: `Ask with ${MOD}J`, detail: "Badami AI helps, and asks before anything risky." },
];

const STARTS: { tile: TileName; title: string; detail: string; open: () => void }[] = [
  { tile: "tasks", title: "Add a task", detail: "Or press N in Tasks", open: () => openTarget("/tasks?create=1") },
  { tile: "servers", title: "Add a server", detail: "SSH, SFTP, or FTP", open: () => openTarget("/servers?create=1") },
  { tile: "database", title: "Add a database", detail: "MySQL, PostgreSQL, SQLite", open: () => openTarget("/database?create=1") },
  { tile: "credentials", title: "Import passwords", detail: "From a browser or another app", open: () => openTarget("/credentials?import=1") },
  { tile: "sync", title: "Turn on sync", detail: "For more than one computer", open: () => openSettings("sync") },
  { tile: "projects", title: "Create a project", detail: "Tasks, pages, and servers together", open: () => openTarget("/projects?create=1") },
];

const PAGES = [
  { title: "Your whole workday, in one window", text: "Everything stays on this computer unless you turn on sync." },
  { title: "Good to know", text: "Six things you will use every day." },
  { title: "Where do you want to start?", text: "Each one opens its page. You can do the others any time." },
];

const CARD = "elev-card rounded-2xl bg-card";

/** The first start: a page over the whole window. */
export function OnboardingDialog() {
  const loaded = useSettingsStore((s) => s.loaded);
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState(0);

  useEffect(() => {
    if (loaded && !useSettingsStore.getState().getSetting("onboarding_done")) setOpen(true);
  }, [loaded]);

  const finish = (start?: () => void) => {
    setOpen(false);
    void useSettingsStore.getState().saveSetting("onboarding_done", "1");
    start?.();
  };

  return (
    <DialogPrimitive.Root open={open} onOpenChange={(next) => !next && finish()}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Content
          onInteractOutside={(e) => e.preventDefault()}
          className="motion-overlay bg-aura fixed inset-0 z-50 flex flex-col outline-none"
        >
          {/* Leaves space for the traffic lights */}
          <div data-tauri-drag-region className="flex h-[52px] shrink-0 items-center justify-end px-4">
            <Button size="sm" variant="ghost" onClick={() => finish()}>
              Skip
            </Button>
          </div>

          <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto">
            <StepSlide step={page} className="flex min-h-full flex-col items-center justify-center px-8 py-3 text-center">
              {page === 0 && (
                <Art name="welcome" className="mb-6 h-44 w-72 [@media(max-height:620px)]:mb-2 [@media(max-height:620px)]:h-24" />
              )}
              <DialogTitle className="text-[30px] leading-9 [@media(max-height:620px)]:text-2xl">{PAGES[page].title}</DialogTitle>
              <DialogPrimitive.Description className="mt-1 text-sm text-ink-2">
                {PAGES[page].text}
              </DialogPrimitive.Description>

              <div
                className={cn(
                  "mt-6 grid w-full gap-3 [@media(max-height:620px)]:mt-4 [@media(max-height:620px)]:gap-2",
                  page === 0 ? "max-w-[660px] grid-cols-3" : "max-w-[680px] grid-cols-2",
                )}
              >
                {page === 0 &&
                  PLACES.map(({ tile, title, detail }) => (
                    <div key={tile} className={cn(CARD, "px-3 py-4 [@media(max-height:620px)]:py-3")}>
                      <AppTile name={tile} className="mx-auto size-10" />
                      <p className="mt-2 text-[13px] font-semibold">{title}</p>
                      <p className="text-xs text-ink-2">{detail}</p>
                    </div>
                  ))}
                {page === 1 &&
                  GOOD_TO_KNOW.map(({ tile, title, detail }) => (
                    <div key={title} className={cn(CARD, "flex gap-3 p-4 text-left [@media(max-height:620px)]:py-2.5")}>
                      {tile === "search" ? <Plate icon={Search} /> : <AppTile name={tile} className="size-8" />}
                      <div className="min-w-0">
                        <p className="text-[13px] font-semibold">{title}</p>
                        <p className="text-xs text-ink-2">{detail}</p>
                      </div>
                    </div>
                  ))}
                {page === 2 &&
                  STARTS.map(({ tile, title, detail, open: start }) => (
                    <button
                      key={title}
                      type="button"
                      onClick={() => finish(start)}
                      className={cn(
                        CARD,
                        "press-row group flex items-center gap-3 p-4 text-left outline-none hover:bg-blue-soft focus-visible:ring-2 focus-visible:ring-ring [@media(max-height:620px)]:py-2.5",
                      )}
                    >
                      <AppTile name={tile} className="size-9" />
                      <span className="min-w-0 flex-1">
                        <span className="block text-[13px] font-semibold">{title}</span>
                        <span className="block text-xs text-ink-2">{detail}</span>
                      </span>
                      <ArrowRight className="size-4 shrink-0 text-ink-2 group-hover:text-blue-ink" />
                    </button>
                  ))}
              </div>
              {page === 1 && (
                <p className="mt-4 text-[13px] text-ink-2 [@media(max-height:620px)]:mt-1.5">
                  Press {isMacOS() ? "⌘ ⇧ J" : "Ctrl+Shift+J"} in any app to write down a task, or keep something for later.
                </p>
              )}
            </StepSlide>
          </div>

          <div className="grid shrink-0 grid-cols-3 items-center px-6 py-4">
            <div>
              {page > 0 && (
                <Button variant="ghost" onClick={() => setPage(page - 1)}>
                  <ArrowLeft />
                  Back
                </Button>
              )}
            </div>
            <div className="flex justify-center">
              {PAGES.map(({ title }, i) => (
                <button
                  key={title}
                  type="button"
                  aria-label={`Page ${i + 1}: ${title}`}
                  aria-current={i === page ? "step" : undefined}
                  onClick={() => setPage(i)}
                  className="group px-[3px] py-2 outline-none"
                >
                  <span
                    className={cn(
                      "block h-1.5 rounded-full transition-colors group-focus-visible:ring-2 group-focus-visible:ring-ring",
                      i === page ? "w-5 bg-primary" : "w-1.5 bg-muted-foreground/40 group-hover:bg-muted-foreground",
                    )}
                  />
                </button>
              ))}
            </div>
            <div className="flex justify-end">
              {page < PAGES.length - 1 ? (
                <Button size="lg" onClick={() => setPage(page + 1)}>Continue</Button>
              ) : (
                <Button size="lg" onClick={() => finish(() => openTarget("/home"))}>Start with Home</Button>
              )}
            </div>
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
