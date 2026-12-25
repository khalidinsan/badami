import { createFileRoute } from "@tanstack/react-router";
import { ExternalLink } from "lucide-react";
import { useEffect, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";
import logoImg from "/logo.png";
import { UpdateChecker } from "@/components/updater/UpdateChecker";

export const Route = createFileRoute("/about/")({
  component: () => null,
});

export function AboutPage() {
  const [version, setVersion] = useState<string>("");

  useEffect(() => {
    getVersion().then(setVersion).catch(() => {});
  }, []);

  return (
    <div className="flex min-h-full flex-col items-center justify-center px-8 py-8">
      <div className="w-full max-w-sm space-y-8">
        {/* App identity */}
        <div className="text-center">
          <img
            src={logoImg}
            alt="Badami"
            className="mx-auto mb-4 h-14 w-auto"
          />
          {version && (
            <p className="mt-1 text-sm font-medium text-muted-foreground">Version {version}</p>
          )}
        </div>

        {/* Description */}
        <p className="text-center text-sm leading-relaxed text-muted-foreground">
          A personal productivity desktop app — tasks, planning, notes, server
          management, credentials, and REST API tools in one place.
        </p>

        {/* Updates */}
        <div className="rounded-xl border border-border/60 bg-card/50 p-4">
          <p className="mb-3 text-center text-xs font-medium uppercase tracking-widest text-muted-foreground/60">
            Updates
          </p>
          <UpdateChecker />
        </div>

        {/* Divider */}
        <div className="border-t border-border/50" />

        {/* Author */}
        <div className="space-y-3">
          <p className="text-center text-xs font-medium uppercase tracking-widest text-muted-foreground/60">
            Made by
          </p>
          <p className="text-center text-base font-semibold">Khalid</p>

          <div className="flex items-center justify-center gap-2">
            <a
              href="https://github.com/khalidinsan"
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center gap-1.5 rounded-lg px-3 py-2 text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <ExternalLink className="h-3.5 w-3.5 shrink-0" />
              <span>GitHub</span>
            </a>
            <div className="h-4 w-px bg-border" />
            <a
              href="https://instagram.com/khalidinsan"
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center gap-1.5 rounded-lg px-3 py-2 text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <ExternalLink className="h-3.5 w-3.5 shrink-0" />
              <span>Instagram</span>
            </a>
          </div>
        </div>
      </div>
    </div>
  );
}
