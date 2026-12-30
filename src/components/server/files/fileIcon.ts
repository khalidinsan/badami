import { File, FileArchive, FileCode2, FileImage, FileText, Folder, Link2, type LucideIcon } from "lucide-react";
import { detectLanguage } from "@/lib/editorLanguage";
import type { FileEntry } from "@/types/server";
import { isArchive, isImage } from "./format";

export function fileIcon({ kind, name }: Pick<FileEntry, "kind" | "name">): LucideIcon {
  if (kind === "directory") return Folder;
  if (kind === "symlink") return Link2;
  if (isImage(name)) return FileImage;
  if (isArchive(name)) return FileArchive;
  const language = detectLanguage(name);
  return language === "plaintext" ? File : language === "markdown" ? FileText : FileCode2;
}
