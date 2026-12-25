import { db } from '@/db/client';
import { v4 as uuidv4 } from 'uuid';
import { now } from '@/lib/dateUtils';
import type { NotificationRow } from '@/types/db';

export async function getNotifications(limit = 50) {
  return await db.selectFrom('notifications').selectAll().orderBy('created_at', 'desc').limit(limit).execute();
}

export async function getUnreadCount(): Promise<number> {
  const result = await db.selectFrom('notifications').select(db.fn.countAll().as('count')).where('read', '=', 0).executeTakeFirst();
  return Number(result?.count ?? 0);
}

export async function createNotification(data: { type: string; title: string; body: string; ref_id?: string }) {
  await db.insertInto('notifications').values({ id: uuidv4(), type: data.type, title: data.title, body: data.body, ref_id: data.ref_id ?? null, read: 0, created_at: now() }).execute();
}

export async function markAsRead(id: string) {
  await db.updateTable('notifications').set({ read: 1 }).where('id', '=', id).execute();
}

export async function markAllAsRead() {
  await db.updateTable('notifications').set({ read: 1 }).where('read', '=', 0).execute();
}

/** Delete all notifications. Returns them, so that they can be restored. */
export async function clearAll(): Promise<NotificationRow[]> {
  const rows = await db.selectFrom('notifications').selectAll().execute();
  const newest = rows.reduce((max, row) => (row.created_at > max ? row.created_at : max), '');
  await db.deleteFrom('notifications').where('created_at', '<=', newest).execute();
  return rows;
}

export async function restoreNotifications(rows: NotificationRow[]) {
  for (let i = 0; i < rows.length; i += 100) {
    await db.insertInto('notifications').values(rows.slice(i, i + 100)).onConflict((oc) => oc.column('id').doNothing()).execute();
  }
}
