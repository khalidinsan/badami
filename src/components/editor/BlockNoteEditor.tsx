import { BlockNoteView } from "@blocknote/mantine";
import { BlockNoteEditor as Editor } from "@blocknote/core";
import { en } from "@blocknote/core/locales";
import "@blocknote/mantine/style.css";
import "./editor.css";
import { memo, useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { readFile } from "@tauri-apps/plugin-fs";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { Ban, ImageDown, TriangleAlert, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ListRow } from "@/components/ui/motion";
import { Plate } from "@/components/ui/plate";
import { detectClientPlatform } from "@/lib/platform";
import { useResolvedTheme } from "@/lib/theme";
import { cn } from "@/lib/utils";
import { EditorMenus, NO_DEFAULT_MENUS } from "./EditorMenus";
import { EditorToolbar } from "./EditorToolbar";
import { useFileUrls } from "./fileUrls";
import { addImages, uploadFile, type FailedImage } from "./images";
import { editorSchema, parseEditorContent, type NotesEditor } from "./schema";

const IMAGE_EXTS = new Set([
  "jpg",
  "jpeg",
  "png",
  "gif",
  "webp",
  "svg",
  "bmp",
  "avif",
  "tiff",
  "ico",
]);

const extensionOf = (path: string) => path.split(".").pop()?.toLowerCase() ?? "";
const isImagePath = (path: string) => IMAGE_EXTS.has(extensionOf(path));

function droppedImage(path: string) {
  const ext = extensionOf(path);
  const type = ext === "svg" ? "image/svg+xml" : `image/${ext === "jpg" ? "jpeg" : ext}`;
  return {
    name: path.split(/[\\/]/).pop() ?? "image",
    read: async () => new Blob([await readFile(path)], { type }),
  };
}

/** Words for the empty line. The menus have their own. */
export const dictionary = {
  ...en,
  placeholders: { ...en.placeholders, default: "Write, or type / for more" },
};

function createEditor(
  content: string | null | undefined,
  onFailed: (image: FailedImage) => void,
  resolveFileUrl: (url: string) => Promise<string>,
): NotesEditor {
  const create = (initialContent: unknown) =>
    Editor.create({
      schema: editorSchema,
      dictionary,
      initialContent: initialContent as any,
      uploadFile,
      resolveFileUrl,
      pasteHandler: ({ event, editor, defaultPasteHandler }) => {
        const files = Array.from(event.clipboardData?.items ?? [])
          .filter((item) => item.type.startsWith("image/"))
          .map((item) => item.getAsFile())
          .filter((file) => file !== null);
        if (files.length === 0) return defaultPasteHandler() ?? false;
        void addImages(
          editor as NotesEditor,
          files.map((file) => ({ name: file.name, read: async () => file })),
          onFailed,
        );
        return true;
      },
    }) as NotesEditor;
  try {
    return create(parseEditorContent(content));
  } catch (err) {
    // JSON, but not blocks this editor knows. Show it rather than lose it.
    console.error("Unreadable editor content", err);
    return create([{ type: "paragraph", content }]);
  }
}

/** What a file dragged over the editor would do */
const DROP_HINTS = {
  one: { text: "Drop the image here", ok: true },
  many: { text: "Drop the images here", ok: true },
  some: { text: "Drop the images here. The other files are left out.", ok: true },
  none: { text: "Only images can be dropped here", ok: false },
};
type DropHint = keyof typeof DROP_HINTS;

function hintFor(paths: string[]): DropHint {
  const images = paths.filter(isImagePath).length;
  return images === 0 ? "none" : images < paths.length ? "some" : images === 1 ? "one" : "many";
}

interface BlockNoteEditorProps {
  /** Read once. Give the editor a new `key` to show other content. */
  initialContent?: string | null;
  /** Call `getContent` when saving: building the JSON is slow with images in it. */
  onChange?: (getContent: () => string) => void;
  editable?: boolean;
  /** Show the formatting bar, for an editor that is a page of its own in a flex column */
  toolbar?: boolean;
}

export const BlockNoteEditor = memo(function BlockNoteEditor({
  initialContent,
  onChange,
  editable = true,
  toolbar = false,
}: BlockNoteEditorProps) {
  const [failed, setFailed] = useState<FailedImage[]>([]);
  const [onFailed] = useState(() => (image: FailedImage) => setFailed((all) => [...all, image]));
  const resolveFileUrl = useFileUrls();
  const [editor] = useState(() => createEditor(initialContent, onFailed, resolveFileUrl));
  const theme = useResolvedTheme();
  const rootRef = useRef<HTMLDivElement>(null);
  const [dropHint, setDropHint] = useState<DropHint | null>(null);

  // Handle file drops from Finder/OS via Tauri's native drag-drop interceptor
  useEffect(() => {
    if (!editable) return;
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    let hint: DropHint = "none";

    // The event is for the whole window, and other editors listen to it too.
    const isOverEditor = ({ x, y }: { x: number; y: number }) => {
      // Tauri calls it physical, but only Windows reports physical pixels.
      const scale = detectClientPlatform() === "windows" ? window.devicePixelRatio : 1;
      return !!rootRef.current?.contains(document.elementFromPoint(x / scale, y / scale));
    };

    getCurrentWebview()
      .onDragDropEvent(({ payload }) => {
        if (payload.type === "leave") {
          setDropHint(null);
          return;
        }
        if (payload.type === "drop") {
          setDropHint(null);
          if (isOverEditor(payload.position)) {
            void addImages(editor, payload.paths.filter(isImagePath).map(droppedImage), onFailed);
          }
          return;
        }
        if (payload.type === "enter") hint = hintFor(payload.paths);
        setDropHint(isOverEditor(payload.position) ? hint : null);
      })
      .then((fn) => {
        if (cancelled) fn();
        else unlisten = fn;
      })
      .catch((err) => console.error("Couldn't listen for dropped files", err));

    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [editor, editable, onFailed]);

  const handleChange = useCallback(() => {
    // Taken now, because the editor may be gone by the time this is saved.
    const blocks = editor.document;
    onChange?.(() => JSON.stringify(blocks));
  }, [editor, onChange]);

  const dismiss = (image: FailedImage) => setFailed((all) => all.filter((f) => f !== image));

  return (
    <div
      ref={rootRef}
      className={cn("relative w-full", toolbar ? "flex flex-1 flex-col" : "h-full")}
    >
      <AnimatePresence>
        {dropHint && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.14 }}
            className={cn(
              "pointer-events-none absolute inset-0 z-50 flex items-center justify-center rounded-2xl border-2 border-dashed",
              DROP_HINTS[dropHint].ok
                ? "border-primary bg-blue-soft/85 text-blue-ink"
                : "border-warning bg-warning-soft/90 text-warning-ink",
            )}
          >
            <p className="flex items-center gap-2 px-4 text-sm font-semibold">
              {DROP_HINTS[dropHint].ok ? (
                <ImageDown className="size-5 shrink-0" />
              ) : (
                <Ban className="size-5 shrink-0" />
              )}
              {DROP_HINTS[dropHint].text}
            </p>
          </motion.div>
        )}
      </AnimatePresence>
      <BlockNoteView
        editor={editor}
        editable={editable}
        onChange={handleChange}
        theme={theme}
        {...NO_DEFAULT_MENUS}
      >
        <EditorMenus />
      </BlockNoteView>
      <AnimatePresence initial={false}>
        {failed.map((image, i) => (
          <ListRow key={`${image.name} ${i}`} className={cn(toolbar && "px-14")}>
            <div
              role="alert"
              className="mt-2 flex items-center gap-3 rounded-2xl bg-well py-2.5 pr-2 pl-3"
            >
              <Plate icon={TriangleAlert} tone="danger" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-[13px] leading-[18px] font-semibold">
                  Couldn't read {image.name}
                </p>
                <p className="text-xs text-ink-2">Is the file still there?</p>
              </div>
              <Button
                size="sm"
                variant="ghost"
                className="text-blue-ink"
                onClick={() => {
                  dismiss(image);
                  void addImages(editor, [image], onFailed);
                }}
              >
                Try again
              </Button>
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label="Dismiss"
                onClick={() => dismiss(image)}
              >
                <X className="size-3.5" />
              </Button>
            </div>
          </ListRow>
        ))}
      </AnimatePresence>
      {toolbar && editable && <EditorToolbar editor={editor} />}
    </div>
  );
});
