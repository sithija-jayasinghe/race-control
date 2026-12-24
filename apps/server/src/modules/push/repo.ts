import type { PushDevice } from '@race-control/shared';
import { and, eq, gt, ne } from 'drizzle-orm';
import type { DbOrTx } from '../../db/client.ts';
import { authSessions, memberships, pushDevices } from '../../db/schema.ts';

/**
 * The devices of a team's leads, for as long as they're signed in there. Membership and role are read
 * here, at sending time, so someone who left the team or is no longer a lead gets nothing more.
 */
export async function listLeadDevices(db: DbOrTx, teamId: string, now: Date): Promise<PushDevice[]> {
  const rows = await db
    .select({ endpoint: pushDevices.endpoint, p256dh: pushDevices.p256dh, auth: pushDevices.auth })
    .from(pushDevices)
    .innerJoin(memberships, and(eq(memberships.userId, pushDevices.userId), eq(memberships.teamId, teamId), eq(memberships.role, 'lead')))
    .innerJoin(authSessions, and(eq(authSessions.id, pushDevices.authSessionId), gt(authSessions.expiresAt, now)));
  return rows.map(({ endpoint, p256dh, auth }) => ({ endpoint, keys: { p256dh, auth } }));
}

/** Only ever called with the signed-in user's own id. */
export async function listEndpoints(db: DbOrTx, userId: string): Promise<string[]> {
  const rows = await db.select({ endpoint: pushDevices.endpoint }).from(pushDevices).where(eq(pushDevices.userId, userId));
  return rows.map((row) => row.endpoint);
}

export async function countOtherDevices(db: DbOrTx, userId: string, endpoint: string): Promise<number> {
  return db.$count(pushDevices, and(eq(pushDevices.userId, userId), ne(pushDevices.endpoint, endpoint)));
}

/** A browser has one address, so if someone else used it before, it now belongs to this person. */
export async function saveDevice(db: DbOrTx, owner: { userId: string; authSessionId: string }, device: PushDevice, now: Date) {
  const values = { ...owner, p256dh: device.keys.p256dh, auth: device.keys.auth, createdAt: now };
  await db
    .insert(pushDevices)
    .values({ endpoint: device.endpoint, ...values })
    .onConflictDoUpdate({ target: pushDevices.endpoint, set: values });
}

/** Keeps a person's devices on when they sign in again over their own login. */
export async function moveDevices(db: DbOrTx, userId: string, fromSessionId: string, toSessionId: string) {
  await db
    .update(pushDevices)
    .set({ authSessionId: toSessionId })
    .where(and(eq(pushDevices.userId, userId), eq(pushDevices.authSessionId, fromSessionId)));
}

export async function deleteOwnDevice(db: DbOrTx, userId: string, endpoint: string) {
  await db.delete(pushDevices).where(and(eq(pushDevices.userId, userId), eq(pushDevices.endpoint, endpoint)));
}

/** The browser dropped this address, so nobody can be reached there. */
export async function deleteGoneDevice(db: DbOrTx, endpoint: string) {
  await db.delete(pushDevices).where(eq(pushDevices.endpoint, endpoint));
}
