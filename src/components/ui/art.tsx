import ai from "@/assets/art/ai.webp";
import alldone from "@/assets/art/alldone.webp";
import api from "@/assets/art/api.webp";
import calendar from "@/assets/art/calendar.webp";
import database from "@/assets/art/database.webp";
import focus from "@/assets/art/focus.webp";
import localdev from "@/assets/art/localdev.webp";
import plugLeft from "@/assets/art/plug-left.webp";
import plugRight from "@/assets/art/plug-right.webp";
import projects from "@/assets/art/projects.webp";
import repair from "@/assets/art/repair.webp";
import searchempty from "@/assets/art/searchempty.webp";
import server from "@/assets/art/server.webp";
import sync from "@/assets/art/sync.webp";
import vault from "@/assets/art/vault.webp";
import vaultBody from "@/assets/art/vault-body.webp";
import vaultShackle from "@/assets/art/vault-shackle.webp";
import welcome from "@/assets/art/welcome.webp";
import { cn } from "@/lib/utils";

const ART = {
  ai,
  alldone,
  api,
  calendar,
  database,
  focus,
  localdev,
  "plug-left": plugLeft,
  "plug-right": plugRight,
  projects,
  repair,
  searchempty,
  server,
  sync,
  vault,
  "vault-body": vaultBody,
  "vault-shackle": vaultShackle,
  welcome,
};
export type ArtName = keyof typeof ART;

/** An illustration, for big moments: empty pages, connecting, done. Decorative. */
export function Art({ name, className }: { name: ArtName; className?: string }) {
  return (
    <img
      src={ART[name]}
      alt=""
      draggable={false}
      className={cn("size-36 shrink-0 select-none object-contain", className)}
    />
  );
}
