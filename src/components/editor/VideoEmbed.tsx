import { createReactBlockSpec } from "@blocknote/react";
import { ExternalLink, MonitorPlay, Pencil } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Collapse } from "@/components/ui/motion";
import { Plate } from "@/components/ui/plate";
import { Spinner } from "@/components/ui/spinner";
import { openWebsite } from "@/lib/openWebsite";
import { cn } from "@/lib/utils";

function getEmbedUrl(url: string): string | null {
  try {
    const u = new URL(url);
    const h = u.hostname.replace("www.", "");

    // YouTube
    if (h === "youtube.com" || h === "m.youtube.com") {
      const v = u.searchParams.get("v");
      if (v) return `https://www.youtube.com/embed/${v}`;
      const shorts = u.pathname.match(/^\/shorts\/([^/?]+)/);
      if (shorts) return `https://www.youtube.com/embed/${shorts[1]}`;
      const live = u.pathname.match(/^\/live\/([^/?]+)/);
      if (live) return `https://www.youtube.com/embed/${live[1]}`;
    }
    if (h === "youtu.be") {
      const v = u.pathname.slice(1).split("?")[0];
      if (v) return `https://www.youtube.com/embed/${v}`;
    }

    // Vimeo
    if (h === "vimeo.com" || h === "player.vimeo.com") {
      const v = u.pathname.match(/^\/(?:video\/)?(\d+)/);
      if (v) return `https://player.vimeo.com/video/${v[1]}`;
    }

    // Dailymotion
    if (h === "dailymotion.com") {
      const v = u.pathname.match(/^\/video\/([^_/?]+)/);
      if (v) return `https://www.dailymotion.com/embed/video/${v[1]}`;
    }
    if (h === "dai.ly") {
      const v = u.pathname.slice(1).split("?")[0];
      if (v) return `https://www.dailymotion.com/embed/video/${v}`;
    }

    return null;
  } catch {
    return null;
  }
}

function detectPlatform(url: string): string {
  try {
    const h = new URL(url).hostname.replace("www.", "");
    if (h.includes("youtube") || h === "youtu.be") return "YouTube";
    if (h.includes("vimeo")) return "Vimeo";
    if (h.includes("dailymotion") || h === "dai.ly") return "Dailymotion";
    return "Video";
  } catch {
    return "Video";
  }
}

/** Some networks and sites block the player without a word. After this it says so. */
const NO_ANSWER_MS = 10_000;
const overlayButton =
  "press flex h-7 items-center gap-1.5 rounded-full bg-white/15 px-3 text-xs font-semibold text-on-night outline-none backdrop-blur hover:bg-white/25 focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-3.5";

function Player({
  url,
  embedUrl,
  onChange,
}: {
  url: string;
  embedUrl: string;
  onChange: () => void;
}) {
  const [state, setState] = useState<"loading" | "ready" | "silent">("loading");
  useEffect(() => {
    const timer = setTimeout(() => setState((s) => (s === "loading" ? "silent" : s)), NO_ANSWER_MS);
    return () => clearTimeout(timer);
  }, []);
  const openButton = (label?: string) => (
    <button
      type="button"
      aria-label="Open the video in the browser"
      className={overlayButton}
      onClick={() => void openWebsite(url)}
    >
      <ExternalLink />
      {label}
    </button>
  );
  return (
    <div className="group bg-night relative aspect-video overflow-hidden rounded-2xl">
      <iframe
        src={embedUrl}
        onLoad={() => setState("ready")}
        className={cn(
          "absolute inset-0 h-full w-full border-0 transition-opacity duration-200",
          state !== "ready" && "opacity-0",
        )}
        allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
        allowFullScreen
        title={detectPlatform(url)}
      />
      {state !== "ready" && (
        <div
          role="status"
          className="absolute inset-0 flex flex-col items-center justify-center gap-3 text-[13px] font-semibold text-on-night"
        >
          {state === "loading" ? (
            <span className="flex items-center gap-2">
              <Spinner />
              Loading the video
            </span>
          ) : (
            <>
              The video doesn't answer
              {openButton("Open in browser")}
            </>
          )}
        </div>
      )}
      <div className="absolute top-2.5 right-2.5 flex gap-1.5 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100 *:bg-black/60">
        <button type="button" onClick={onChange} className={overlayButton}>
          <Pencil />
          Change link
        </button>
        {openButton()}
      </div>
    </div>
  );
}

export const VideoEmbed = createReactBlockSpec(
  {
    type: "videoEmbed" as const,
    propSchema: {
      url: { default: "" },
      caption: { default: "" },
    },
    content: "none",
  } as const,
  {
    render: ({ block, editor }) => {
      const savedUrl = block.props.url;
      const embedUrl = savedUrl ? getEmbedUrl(savedUrl) : null;
      const [inputValue, setInputValue] = useState(savedUrl);
      const [isEditing, setIsEditing] = useState(!savedUrl);
      const [error, setError] = useState("");

      const handleSubmit = (e: React.FormEvent) => {
        e.preventDefault();
        const trimmed = inputValue.trim();
        if (!trimmed) return;
        const resolved = getEmbedUrl(trimmed);
        if (!resolved) {
          setError("This link isn't supported. Paste a YouTube, Vimeo, or Dailymotion link.");
          return;
        }
        setError("");
        editor.updateBlock(block, {
          type: "videoEmbed",
          props: { url: trimmed },
        });
        setIsEditing(false);
      };

      const handleCancel = () => {
        setInputValue(savedUrl);
        setError("");
        setIsEditing(false);
      };

      if (embedUrl && !isEditing) {
        return (
          <div className="my-1 w-full">
            <Player
              key={embedUrl}
              url={savedUrl}
              embedUrl={embedUrl}
              onChange={() => {
                setInputValue(savedUrl);
                setIsEditing(true);
              }}
            />
            {block.props.caption && (
              <p className="mt-1 text-center text-xs text-muted-foreground">
                {block.props.caption}
              </p>
            )}
          </div>
        );
      }

      return (
        <div className="my-1 w-full rounded-2xl bg-well p-4">
          <div className="mb-3 flex items-center gap-3">
            <Plate icon={MonitorPlay} />
            <div>
              <p className="text-[13px] leading-[18px] font-semibold">
                {savedUrl ? "Change the video" : "Add a video"}
              </p>
              <p className="text-xs text-muted-foreground">YouTube, Vimeo, or Dailymotion</p>
            </div>
          </div>

          <form onSubmit={handleSubmit} className="flex gap-2">
            <Input
              className="flex-1"
              aria-label="Video link"
              aria-invalid={!!error || undefined}
              value={inputValue}
              onChange={(e) => {
                setInputValue(e.target.value);
                setError("");
              }}
              placeholder="Paste a link"
              type="url"
              autoFocus
            />
            <Button type="submit" disabled={!inputValue.trim()}>
              {savedUrl ? "Change" : "Add"}
            </Button>
            {savedUrl && (
              <Button type="button" variant="ghost" onClick={handleCancel}>
                Cancel
              </Button>
            )}
          </form>

          <Collapse open={!!error}>
            <p role="alert" className="pt-2 text-xs text-danger-ink">
              This link isn't supported. Paste a YouTube, Vimeo, or Dailymotion link.
            </p>
          </Collapse>
        </div>
      );
    },
  },
);
