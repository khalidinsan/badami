import {
  SuggestionMenuController,
  getDefaultReactSlashMenuItems,
} from "@blocknote/react";
import { BlockNoteView } from "@blocknote/mantine";
import {
  BlockNoteEditor as Editor,
  filterSuggestionItems,
} from "@blocknote/core";
import "@blocknote/core/fonts/inter.css";
import "@blocknote/mantine/style.css";
import { memo, useCallback, useEffect, useRef, useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { readFile } from "@tauri-apps/plugin-fs";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { toast } from "sonner";
import { toastError } from "@/lib/errors";
import { getFileName } from "@/lib/fileSystem";
import { detectClientPlatform } from "@/lib/platform";
import { useResolvedTheme } from "@/lib/theme";
import { editorSchema, parseEditorContent } from "./schema";

type NotesEditor = typeof editorSchema.BlockNoteEditor;

const IMAGE_EXTS = new Set([
  "jpg", "jpeg", "png", "gif", "webp", "svg", "bmp", "avif", "tiff", "ico",
]);

const extensionOf = (path: string) => path.split(".").pop()?.toLowerCase() ?? "";
const isImagePath = (path: string) => IMAGE_EXTS.has(extensionOf(path));

function toDataUrl(blob: Blob): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

async function filePathToDataUrl(path: string): Promise<string> {
  const ext = extensionOf(path);
  const type = ext === "svg" ? "image/svg+xml" : `image/${ext === "jpg" ? "jpeg" : ext}`;
  return toDataUrl(new Blob([await readFile(path)], { type }));
}

function insertImage(editor: NotesEditor, url: string, name: string) {
  editor.insertBlocks(
    [{ type: "image", props: { url, name } }],
    editor.getTextCursorPosition().block,
    "after",
  );
}

function handleImagePaste(
  event: ClipboardEvent,
  editor: NotesEditor,
  defaultPasteHandler: () => boolean,
): boolean {
  const files = Array.from(event.clipboardData?.items ?? [])
    .filter((item) => item.type.startsWith("image/"))
    .map((item) => item.getAsFile())
    .filter((file) => file !== null);
  if (files.length === 0) return defaultPasteHandler();

  for (const file of files) {
    toDataUrl(file)
      .then((url) => insertImage(editor, url, file.name))
      .catch((err) => toastError("Couldn't paste the image", err));
  }
  return true;
}

function createEditor(content: string | null | undefined): NotesEditor {
  const create = (initialContent: unknown) =>
    Editor.create({
      schema: editorSchema,
      initialContent: initialContent as any,
      uploadFile: toDataUrl,
      pasteHandler: ({ event, editor, defaultPasteHandler }) =>
        handleImagePaste(event, editor as NotesEditor, () => defaultPasteHandler() ?? false),
    }) as NotesEditor;
  try {
    return create(parseEditorContent(content));
  } catch (err) {
    // JSON, but not blocks this editor knows. Show it rather than lose it.
    console.error("Unreadable editor content", err);
    return create([{ type: "paragraph", content }]);
  }
}

interface BlockNoteEditorProps {
  /** Read once. Give the editor a new `key` to show other content. */
  initialContent?: string | null;
  /** Call `getContent` when saving: building the JSON is slow with images in it. */
  onChange?: (getContent: () => string) => void;
  editable?: boolean;
}

export const BlockNoteEditor = memo(function BlockNoteEditor({
  initialContent,
  onChange,
  editable = true,
}: BlockNoteEditorProps) {
  const [editor] = useState(() => createEditor(initialContent));
  const theme = useResolvedTheme();
  const rootRef = useRef<HTMLDivElement>(null);
  /** What a file dragged over this editor would do */
  const [dropHint, setDropHint] = useState<string | null>(null);

  // Handle file drops from Finder/OS via Tauri's native drag-drop interceptor
  useEffect(() => {
    if (!editable) return;
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    let hint = "";

    // The event is for the whole window, and other editors listen to it too.
    const isOverEditor = ({ x, y }: { x: number; y: number }) => {
      // Tauri calls it physical, but only Windows reports physical pixels.
      const scale = detectClientPlatform() === "windows" ? window.devicePixelRatio : 1;
      return !!rootRef.current?.contains(document.elementFromPoint(x / scale, y / scale));
    };

    const insertFiles = async (paths: string[]) => {
      const images = paths.filter(isImagePath);
      if (images.length < paths.length) toast.error("Only images can be dropped here");
      for (const path of images) {
        const name = path.split(/[\\/]/).pop() ?? "image";
        try {
          const url = await filePathToDataUrl(path);
          if (cancelled) return;
          insertImage(editor, url, name);
        } catch (err) {
          toastError(`Couldn't read ${name}`, err);
        }
      }
    };

    getCurrentWebview()
      .onDragDropEvent(({ payload }) => {
        if (payload.type === "leave") {
          setDropHint(null);
          return;
        }
        if (payload.type === "drop") {
          setDropHint(null);
          if (isOverEditor(payload.position)) void insertFiles(payload.paths);
          return;
        }
        if (payload.type === "enter") {
          hint = payload.paths.some(isImagePath) ? "Drop image here" : "Only images can be dropped here";
        }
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
  }, [editor, editable]);

  const handleChange = useCallback(() => {
    // Taken now, because the editor may be gone by the time this is saved.
    const blocks = editor.document;
    onChange?.(() => JSON.stringify(blocks));
  }, [editor, onChange]);

  const getSlashMenuItems = useCallback(
    async (query: string) =>
      filterSuggestionItems(
        [
          ...getDefaultReactSlashMenuItems(editor),
          {
            title: "Video Embed",
            subtext: "Embed YouTube, Vimeo, or Dailymotion",
            group: "Media",
            aliases: ["video", "embed", "youtube", "vimeo", "dailymotion"],
            onItemClick: () => {
              editor.insertBlocks(
                [{ type: "videoEmbed" } as any],
                editor.getTextCursorPosition().block,
                "after",
              );
            },
          },
          {
            title: "File",
            subtext: "Mention a file from your system",
            group: "Mentions",
            aliases: ["file", "attachment"],
            onItemClick: async () => {
              const selected = await openDialog({
                multiple: false,
                directory: false,
              });
              if (selected) {
                const path = selected as unknown as string;
                const name = await getFileName(path);
                editor.insertInlineContent([
                  {
                    type: "fileMention",
                    props: { name, path, kind: "file" },
                  } as any,
                  " ",
                ]);
              }
            },
          },
          {
            title: "Folder",
            subtext: "Mention a folder from your system",
            group: "Mentions",
            aliases: ["folder", "directory"],
            onItemClick: async () => {
              const selected = await openDialog({
                multiple: false,
                directory: true,
              });
              if (selected) {
                const path = selected as unknown as string;
                const name = await getFileName(path);
                editor.insertInlineContent([
                  {
                    type: "fileMention",
                    props: { name, path, kind: "folder" },
                  } as any,
                  " ",
                ]);
              }
            },
          },
        ],
        query,
      ),
    [editor],
  );

  return (
    <div ref={rootRef} className="relative h-full w-full">
      {dropHint && (
        <div className="pointer-events-none absolute inset-0 z-50 flex items-center justify-center rounded-xl border-2 border-dashed border-primary bg-primary/5 backdrop-blur-sm">
          <p className="text-sm font-medium text-primary">{dropHint}</p>
        </div>
      )}
      <BlockNoteView
        editor={editor}
        editable={editable}
        onChange={handleChange}
        theme={theme}
        slashMenu={false}
      >
        <SuggestionMenuController
          triggerCharacter="/"
          getItems={getSlashMenuItems}
        />
      </BlockNoteView>
    </div>
  );
});
