import { useEffect, useState, type ReactNode } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { ArrowRight, Keyboard, Search, type LucideIcon } from "lucide-react";
import { AppTile, type TileName } from "@/components/ui/app-tile";
import { Art } from "@/components/ui/art";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { isMacOS } from "@/lib/platform";
import { cn } from "@/lib/utils";
import { useSettingsStore } from "@/stores/settingsStore";

const MOD = isMacOS() ? "⌘" : "Ctrl+";

/** Big glass icons of the places a step is about */
function Tiles({ names }: { names: TileName[] }) {
  return (
    <div className="flex items-center justify-center gap-3">
      {names.map((name) => (
        <AppTile key={name} name={name} className={names.length === 1 ? "size-24" : "size-14"} />
      ))}
    </div>
  );
}

function Plate({ icon: Icon }: { icon: LucideIcon }) {
  return (
    <span className="grid size-24 place-items-center rounded-3xl bg-blue-soft text-blue-ink">
      <Icon className="size-10" strokeWidth={1.75} />
    </span>
  );
}

const PLACES: { tile: TileName; title: string; detail: string }[] = [
  { tile: "tasks", title: "Plan your work", detail: "Tasks, calendar, notes" },
  { tile: "servers", title: "Manage servers", detail: "Terminal, files, databases" },
  { tile: "api", title: "Test your APIs", detail: "Requests and responses" },
];

const SHORTCUTS = [
  [`${MOD}K`, "Open search"],
  [`${MOD}J`, "Ask Badami AI"],
  ["N", "New task"],
  ["D", "Mark a task done"],
  ["S", "Star a task"],
  ["Delete", "Remove a task"],
  ["Arrow keys", "Move between tasks"],
  ["/", "Format text in a page"],
];

const STEPS: { title: string; description: string; picture: ReactNode; content?: ReactNode }[] = [
  {
    title: "Your whole workday, in one window",
    description:
      "Tasks, servers, databases, and notes. Everything stays on this computer unless you turn on sync.",
    picture: <Art name="welcome" className="h-40 w-64 [@media(max-height:560px)]:h-20" />,
    content: (
      <div className="grid grid-cols-3 gap-3">
        {PLACES.map(({ tile, title, detail }) => (
          <div key={tile} className="rounded-2xl bg-well px-2 py-3.5 text-center">
            <AppTile name={tile} className="mx-auto size-10" />
            <p className="mt-2 text-[13px] font-semibold">{title}</p>
            <p className="text-xs text-muted-foreground">{detail}</p>
          </div>
        ))}
      </div>
    ),
  },
  {
    title: "Projects and pages",
    description:
      "Organise your work into projects. Each project has an overview and pages for briefs, feature specs, or notes, all in the rich editor.",
    picture: <Tiles names={["projects"]} />,
  },
  {
    title: "Tasks",
    description:
      "Create tasks with priorities, labels, due dates, and subtasks. Switch between the list and the board to work how you want.",
    picture: <Tiles names={["tasks"]} />,
  },
  {
    title: "Daily planning",
    description:
      "Drag tasks onto any day of the calendar, or write free-form notes, and see how far you are today.",
    picture: <Tiles names={["planning"]} />,
  },
  {
    title: "Today window",
    description:
      "Choose Today window in the sidebar to open a small floating window. Check off tasks, add notes, and use the focus timer next to your other apps.",
    picture: <Tiles names={["today"]} />,
  },
  {
    title: "Quick search",
    description: `Press ${MOD}K anywhere to search. Go to any project, task, page, server, or database at once.`,
    picture: <Plate icon={Search} />,
  },
  {
    title: "Keyboard shortcuts",
    description: "The ones you will use most.",
    picture: <Plate icon={Keyboard} />,
    content: (
      <dl className="grid grid-cols-2 gap-x-6 gap-y-2 text-[13px]">
        {SHORTCUTS.map(([key, action]) => (
          <div key={key} className="flex items-center justify-between gap-3">
            <dt className="text-ink-2">{action}</dt>
            <dd>
              <kbd className="rounded-md bg-track px-1.5 py-0.5 font-sans text-xs font-semibold text-ink-2">
                {key}
              </kbd>
            </dd>
          </div>
        ))}
      </dl>
    ),
  },
  {
    title: "And more when you need it",
    description:
      "SSH terminals, a file manager, databases, an encrypted credential vault, an API builder, and optional sync are all built in.",
    picture: <Tiles names={["servers", "database", "credentials", "api", "sync"]} />,
  },
];

export function OnboardingDialog() {
  const loaded = useSettingsStore((s) => s.loaded);
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState(0);

  useEffect(() => {
    if (loaded && !useSettingsStore.getState().getSetting("onboarding_done")) setOpen(true);
  }, [loaded]);

  const handleFinish = () => {
    setOpen(false);
    void useSettingsStore.getState().saveSetting("onboarding_done", "1");
  };

  const current = STEPS[step];
  const isLast = step === STEPS.length - 1;

  return (
    <Dialog open={open} onOpenChange={(next) => !next && handleFinish()}>
      <DialogContent
        showCloseButton={false}
        onInteractOutside={(e) => e.preventDefault()}
        className="flex h-[540px] max-h-[calc(100vh-2rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-[580px]"
      >
        <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto">
          <AnimatePresence mode="wait" initial={false}>
            <motion.div
              key={step}
              initial={{ opacity: 0, x: 20 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: -20 }}
              transition={{ duration: 0.16, ease: "easeOut" }}
              className="flex min-h-full flex-col items-center justify-center gap-5 px-8 pt-10 pb-6 text-center [@media(max-height:560px)]:gap-3 [@media(max-height:560px)]:pt-6 [@media(max-height:560px)]:pb-4"
            >
              {current.picture}
              <div className="space-y-2">
                <DialogTitle className="text-[26px] leading-8">{current.title}</DialogTitle>
                <DialogDescription className="mx-auto max-w-md leading-relaxed text-ink-2">
                  {current.description}
                </DialogDescription>
              </div>
              {current.content && <div className="w-full">{current.content}</div>}
            </motion.div>
          </AnimatePresence>
        </div>

        {/* Footer */}
        <div className="flex shrink-0 items-center justify-between border-t border-border px-6 py-4">
          {/* Dot indicators */}
          <div className="flex">
            {STEPS.map((s, i) => (
              <button
                key={s.title}
                aria-label={`Step ${i + 1}: ${s.title}`}
                aria-current={i === step ? "step" : undefined}
                onClick={() => setStep(i)}
                className="group px-[3px] py-2 outline-none"
              >
                <span
                  className={cn(
                    "block h-1.5 rounded-full transition-colors group-focus-visible:ring-2 group-focus-visible:ring-ring",
                    i === step
                      ? "w-4 bg-primary"
                      : "w-1.5 bg-muted-foreground/40 group-hover:bg-muted-foreground",
                  )}
                />
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2">
            {step > 0 && (
              <Button variant="ghost" onClick={() => setStep((s) => s - 1)}>
                Back
              </Button>
            )}
            {isLast ? (
              <Button onClick={handleFinish}>Get started</Button>
            ) : (
              <Button onClick={() => setStep((s) => s + 1)}>
                Continue
                <ArrowRight />
              </Button>
            )}
          </div>
        </div>

        {/* Skip */}
        <Button size="sm" variant="ghost" onClick={handleFinish} className="absolute top-3 right-3">
          Skip
        </Button>
      </DialogContent>
    </Dialog>
  );
}
