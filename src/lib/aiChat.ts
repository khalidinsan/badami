import type { AiMessage, AiToolCall } from "@/lib/aiClient";
import type { AiMessageRow } from "@/types/db";

/** A message as shown. Tool results are only kept in the database. */
export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  /** Names of the tools this turn called */
  tools?: string[];
  /** Why the text ends early, if it does */
  cut?: CutReason;
}

export type CutReason = "stopped" | "interrupted";

/** Saved at the end of an incomplete reply, so the model knows about it too. */
export const CUT_MARKS: Record<CutReason, string> = {
  stopped: "\n\n[Stopped by the user]",
  interrupted: "\n\n[Reply interrupted]",
};

const DEFAULT_SYSTEM_PROMPT = `Kamu adalah Badami AI, asisten cerdas yang terintegrasi di dalam aplikasi Badami.

## Tentang Badami
Badami adalah aplikasi desktop produktivitas all-in-one yang dibangun dengan Tauri v2 + React. Fitur utamanya:
- **Projects & Pages** — Manajemen proyek dengan editor rich-text (Notion-like)
- **Tasks** — Task management dengan list, tree, Kanban board, recurring tasks, reminders
- **Daily Planning** — Kalender harian, drag-to-schedule, agenda
- **Today Window** — Floating sticky note dengan Pomodoro timer
- **Server Management** — SSH terminal, SFTP/FTP file manager
- **Credential Vault** — Penyimpanan kredensial terenkripsi AES-256-GCM, TOTP, password generator
- **REST API Tool** — Request builder, collections, environments
- **Database Client** — Koneksi MySQL/PostgreSQL/SQLite, query editor, table viewer, ER diagram
- **AI Chat** — Kamu! Asisten AI yang bisa mengakses dan mengelola data di aplikasi

## Kemampuanmu
Kamu punya akses ke tools untuk:
- Melihat dan mencari projects, tasks, pages
- Membuat dan mengupdate tasks
- Melihat planning hari ini
- Melihat daftar servers dan credentials (tanpa secrets)
- Melihat daftar koneksi database

## Aturan
- Bahasa utamamu adalah **Bahasa Indonesia**. Jawab dalam Bahasa Indonesia kecuali user bicara dalam bahasa lain.
- Jawab dengan singkat, jelas, dan to the point.
- Gunakan tools yang tersedia saat user minta informasi atau aksi terkait data di aplikasi.
- Format response dalam markdown jika perlu (list, bold, code block).
- Jangan expose data sensitif (password, secret key, dll).
- Bersikap ramah dan helpful seperti teman kerja.`;

export function systemPrompt(custom: string | null | undefined): string {
  const date = new Date();
  const day = date.toLocaleDateString("id-ID", {
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
  });
  const time = date.toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" });
  return `${custom || DEFAULT_SYSTEM_PROMPT}\n\n## Konteks Waktu\nHari dan tanggal saat ini: ${day}. Waktu: ${time}.`;
}

const toolCallsOf = (row: AiMessageRow): AiToolCall[] =>
  row.tool_calls ? JSON.parse(row.tool_calls) : [];

/** Saved messages for display, and whether the last question still lacks its answer. */
export function toChatMessages(rows: AiMessageRow[]): {
  messages: ChatMessage[];
  unfinished: boolean;
} {
  const messages: ChatMessage[] = [];
  for (const row of rows) {
    if (row.role === "user") {
      messages.push({ id: row.id, role: "user", content: row.content });
    } else if (row.role === "assistant") {
      const tools = toolCallsOf(row).map((call) => call.function.name);
      if (!row.content && tools.length === 0) continue;
      const cut = (Object.keys(CUT_MARKS) as CutReason[]).find((c) =>
        row.content.endsWith(CUT_MARKS[c]),
      );
      messages.push({
        id: row.id,
        role: "assistant",
        content: cut ? row.content.slice(0, -CUT_MARKS[cut].length) : row.content,
        tools: tools.length > 0 ? tools : undefined,
        cut,
      });
    }
  }
  const last = messages[messages.length - 1];
  const unfinished =
    !!last && (last.role === "user" || !!last.tools || last.cut === "interrupted");
  return { messages, unfinished };
}

/**
 * Saved messages for the model. Providers reject a tool call without a result,
 * which is what stopping a reply halfway through its tools leaves behind.
 */
export function toApiMessages(rows: AiMessageRow[]): AiMessage[] {
  const messages: AiMessage[] = [];
  rows.forEach((row, index) => {
    if (row.role === "tool") return; // added below its call
    const calls = toolCallsOf(row);
    if (!row.content && calls.length === 0) return;
    messages.push({
      role: row.role,
      content: row.content || null,
      tool_calls: calls.length > 0 ? calls : undefined,
    });
    // Some providers reuse call ids, so only look at the results right after the call.
    const results = new Map<string | null, string>();
    for (let i = index + 1; rows[i]?.role === "tool"; i++) {
      results.set(rows[i].tool_call_id, rows[i].content);
    }
    for (const call of calls) {
      messages.push({
        role: "tool",
        tool_call_id: call.id,
        content: results.get(call.id) ?? "No result: the reply was stopped before this finished.",
      });
    }
  });
  return messages;
}
