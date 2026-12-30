import { sql } from "kysely";
import { db } from "@/db/client";
import { v4 as uuidv4 } from "uuid";
import { now } from "@/lib/dateUtils";
import type { AiConversationRow, AiMessageRow } from "@/types/db";

// ─── Conversations ──────────────────────────────────────────────────

export async function getConversations(): Promise<AiConversationRow[]> {
  return db
    .selectFrom("ai_conversations")
    .selectAll()
    .orderBy("updated_at", "desc")
    .execute();
}

export async function getConversationById(id: string): Promise<AiConversationRow | undefined> {
  return db
    .selectFrom("ai_conversations")
    .selectAll()
    .where("id", "=", id)
    .executeTakeFirst();
}

export async function createConversation(data: {
  id: string;
  title: string;
  model: string;
}): Promise<void> {
  const ts = now();
  await db
    .insertInto("ai_conversations")
    .values({
      ...data,
      system_prompt: null,
      created_at: ts,
      updated_at: ts,
    })
    .execute();
}

/** Keeps `updated_at`: chats are listed by their latest message. */
export async function updateConversation(
  id: string,
  data: { title?: string; model?: string; system_prompt?: string | null },
): Promise<void> {
  await db
    .updateTable("ai_conversations")
    .set(data)
    .where("id", "=", id)
    .execute();
}

export async function deleteConversation(id: string): Promise<void> {
  // The conversation goes first, so a failure never leaves it behind without messages.
  await db.deleteFrom("ai_conversations").where("id", "=", id).execute();
  await db.deleteFrom("ai_messages").where("conversation_id", "=", id).execute();
}

// ─── Messages ───────────────────────────────────────────────────────

export async function getMessages(conversationId: string): Promise<AiMessageRow[]> {
  return db
    .selectFrom("ai_messages")
    .selectAll()
    .where("conversation_id", "=", conversationId)
    .orderBy("created_at", "asc")
    .orderBy(sql`rowid`, "asc") // tool results can share a millisecond
    .execute();
}

export async function createMessage(data: {
  id?: string;
  conversation_id: string;
  role: string;
  content: string;
  tool_calls?: string | null;
  tool_call_id?: string | null;
  tokens_used?: number | null;
}): Promise<void> {
  const ts = now();
  // Before the insert, so an error always means that the message was not saved.
  await db
    .updateTable("ai_conversations")
    .set({ updated_at: ts })
    .where("id", "=", data.conversation_id)
    .execute();
  await db
    .insertInto("ai_messages")
    .values({
      id: data.id ?? uuidv4(),
      conversation_id: data.conversation_id,
      role: data.role,
      content: data.content,
      tool_calls: data.tool_calls ?? null,
      tool_call_id: data.tool_call_id ?? null,
      tokens_used: data.tokens_used ?? null,
      created_at: ts,
    })
    .execute();
}

export async function updateMessage(
  id: string,
  data: { content?: string; tool_calls?: string; created_at?: string },
): Promise<void> {
  await db.updateTable("ai_messages").set(data).where("id", "=", id).execute();
}

/** All of them or, when it fails, none. */
export async function deleteMessages(ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  await db.deleteFrom("ai_messages").where("id", "in", ids).execute();
}
