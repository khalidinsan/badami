import { db } from '@/db/client';
import { sql } from 'kysely';
import { v4 as uuidv4 } from 'uuid';
import { now } from '@/lib/dateUtils';
import type { NotificationRow } from '@/types/db';

export async function getNotifications(limit = 50, { offset = 0, unreadOnly = false } = {}) {
  return await db
    .selectFrom('notifications')
    .selectAll()
    .$if(unreadOnly, (qb) => qb.where('read', '=', 0))
    .orderBy('created_at', 'desc')
    .limit(limit)
    .offset(offset)
    .execute();
}

export async function countNotifications(): Promise<number> {
  const result = await db.selectFrom('notifications').select(db.fn.countAll().as('count')).executeTakeFirst();
  return Number(result?.count ?? 0);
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

const isIn = (ids: string[]) =>
  sql<boolean>`id IN (SELECT value FROM json_each(${JSON.stringify(ids)}))`;

/** The ones that exist */
export async function findNotificationIds(ids: string[]): Promise<string[]> {
  const rows = await db.selectFrom('notifications').select('id').where(isIn(ids)).execute();
  return rows.map((row) => row.id);
}

/** Mark some, or all when `ids` is left out. Returns the ones that changed. */
export async function setNotificationsRead(read: boolean, ids?: string[]): Promise<string[]> {
  const changing = (
    await db
      .selectFrom('notifications')
      .select('id')
      .where('read', '=', read ? 0 : 1)
      .$if(!!ids, (qb) => qb.where(isIn(ids!)))
      .execute()
  ).map((row) => row.id);
  if (changing.length > 0) {
    await db
      .updateTable('notifications')
      .set({ read: read ? 1 : 0 })
      .where(isIn(changing))
      .execute();
  }
  return changing;
}

export async function markAllAsRead() {
  await db.updateTable('notifications').set({ read: 1 }).where('read', '=', 0).execute();
}

/** Delete one. Returns it, so that it can be restored. */
export async function deleteNotification(id: string): Promise<NotificationRow[]> {
  return await db.deleteFrom('notifications').where('id', '=', id).returningAll().execute();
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
