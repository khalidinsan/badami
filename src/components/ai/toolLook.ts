import {
  CheckSquare,
  Database,
  FileText,
  FolderKanban,
  Globe,
  HardDrive,
  KeyRound,
  Search,
  Server,
  Settings,
  Sparkles,
  Wrench,
  type LucideIcon,
} from "lucide-react";

/** By the first match in the name of the tool, so new tools get a fitting icon too */
const ICONS: [RegExp, LucideIcon][] = [
  [/^use_module$/, Wrench],
  [/^search_/, Search],
  [/credential|vault/, KeyRound],
  [/local_|runtime/, HardDrive],
  [/_api_/, Globe],
  [/server|remote_file/, Server],
  [/_db(_|$)|database/, Database],
  [/project/, FolderKanban],
  [/page/, FileText],
  [/task|label|reminder|get_day|pomodoro/, CheckSquare],
  [/setting|sync/, Settings],
];

export const toolIcon = (name: string) =>
  ICONS.find(([pattern]) => pattern.test(name))?.[1] ?? Sparkles;

const PAST: Record<string, string> = {
  Controlling: "Controlled",
  Copying: "Copied",
  Getting: "Got",
  Reading: "Read",
  Running: "Ran",
  Sending: "Sent",
  Setting: "Set",
  Stopping: "Stopped",
  // These lose an "e" before "ing"
  ...Object.fromEntries(
    "Chang Creat Delet Duplicat Import Export Locat Remov Renam Sav Updat"
      .split(" ")
      .map((stem) => [`${stem}ing`, `${stem}ed`]),
  ),
};

/** "Searching tasks" while it runs, "Searched tasks" when it is done. */
export function doneLabel(label: string) {
  return label.replace(/^[A-Z][a-z]+ing\b/, (verb) => PAST[verb] ?? `${verb.slice(0, -3)}ed`);
}
