import { createReactBlockSpec } from "@blocknote/react";
import { Video, ExternalLink } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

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
          setError(
            "This link isn't supported. Paste a YouTube, Vimeo, or Dailymotion link.",
          );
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
          <div className="group relative my-1 w-full">
            {/* 16:9 responsive wrapper */}
            <div className="relative overflow-hidden rounded-2xl" style={{ paddingTop: "56.25%" }}>
              <iframe
                src={embedUrl}
                className="absolute inset-0 h-full w-full border-0"
                allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
                allowFullScreen
                title={detectPlatform(savedUrl)}
              />
            </div>

            {/* hover controls */}
            <div className="absolute right-2 top-2 flex gap-1 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
              <button
                type="button"
                onClick={() => {
                  setInputValue(savedUrl);
                  setIsEditing(true);
                }}
                className="bg-night flex h-7 items-center rounded-full px-3 text-xs font-semibold text-on-night outline-none hover:brightness-125 focus-visible:ring-2 focus-visible:ring-ring"
              >
                Change link
              </button>
              <a
                href={savedUrl}
                target="_blank"
                rel="noopener noreferrer"
                aria-label="Open video in browser"
                className="bg-night flex h-7 items-center rounded-full px-3 text-xs font-semibold text-on-night outline-none hover:brightness-125 focus-visible:ring-2 focus-visible:ring-ring"
                onClick={(e) => e.stopPropagation()}
              >
                <ExternalLink className="h-3 w-3" />
              </a>
            </div>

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
          <div className="mb-2.5 flex items-center gap-2 text-ink-2">
            <Video className="h-4 w-4" />
            <span className="text-sm font-semibold">Embed a video</span>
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
              placeholder="Paste a YouTube, Vimeo, or Dailymotion link"
              type="url"
              autoFocus
            />
            <Button type="submit">Embed</Button>
            {savedUrl && (
              <Button type="button" variant="outline" onClick={handleCancel}>
                Cancel
              </Button>
            )}
          </form>

          {error && (
            <p role="alert" className="mt-2 text-xs text-danger-ink">
              {error}
            </p>
          )}

          <p className="mt-2 text-xs text-muted-foreground">
            Works with YouTube, Vimeo, and Dailymotion.
          </p>
        </div>
      );
    },
  },
);
