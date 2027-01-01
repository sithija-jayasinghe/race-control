import { EDIT_TOOLS, PATCH_TOOL, type YellowFlag } from '@race-control/shared';
import { and, eq, gte, inArray, isNotNull, notInArray, sql } from 'drizzle-orm';
import type { DbOrTx } from '../../db/client.ts';
import { events, sessions, users } from '../../db/schema.ts';
import { repoNameFromKey } from '../../lib/repo.ts';

/** Two people editing the same file within this window share a yellow flag (docs/SPEC.md, Team Radio). */
export const YELLOW_FLAG_WINDOW_MS = 30 * 60 * 1000;
/** Safety cap on the edits read per check; a team won't come near it within one window. */
const MAX_EDITS = 5000;

export type Edit = {
  sessionId: string;
  userId: string;
  userEmail: string;
  userName: string | null;
  agent: YellowFlag['drivers'][number]['agent'];
  /** Which repo the file is in (`github.com/org/api` or `local:api`). */
  repoKey: string | null;
  /** The session's name for that repo, when the session is still in it. */
  repoName: string | null;
  target: string | null;
  createdAt: Date;
};

/** One person's latest edit, as flags and Team Radio describe them. */
export function toDriver(edit: Edit): YellowFlag['drivers'][number] {
  return {
    sessionId: edit.sessionId,
    userId: edit.userId,
    userEmail: edit.userEmail,
    userName: edit.userName,
    agent: edit.agent,
    lastAt: edit.createdAt.toISOString(),
  };
}

/**
 * Groups edits by repo and file, and keeps the files that two or more people edited. Each person
 * counts once, by their latest session: someone restarting their agent doesn't clash with themself.
 */
export function flagsFromEdits(edits: Edit[], windowMs = YELLOW_FLAG_WINDOW_MS): YellowFlag[] {
  const byFile = new Map<string, { repoName: string; target: string; drivers: Map<string, Edit> }>();
  for (const edit of edits) {
    // Without a repo there's no telling whether two paths are the same file.
    if (!edit.repoKey || !edit.target) continue;
    const id = `${edit.repoKey}:${edit.target}`;
    const repoName = edit.repoName ?? repoNameFromKey(edit.repoKey);
    const file = byFile.get(id) ?? { repoName, target: edit.target, drivers: new Map<string, Edit>() };
    const latest = file.drivers.get(edit.userId);
    if (!latest || edit.createdAt > latest.createdAt) file.drivers.set(edit.userId, edit);
    byFile.set(id, file);
  }

  const flags: YellowFlag[] = [];
  for (const [id, file] of byFile) {
    if (file.drivers.size < 2) continue;
    const drivers = [...file.drivers.values()].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    // The flag lasts while at least two people's latest edits are inside the window.
    const expiresAt = new Date(drivers[1]!.createdAt.getTime() + windowMs);
    flags.push({
      id,
      repoName: file.repoName,
      target: file.target,
      drivers: drivers.map(toDriver),
      expiresAt: expiresAt.toISOString(),
    });
  }
  return flags.sort((a, b) => b.drivers[0]!.lastAt.localeCompare(a.drivers[0]!.lastAt));
}

/** Files in one repo, or the whole repo without `targets`. */
export type RepoFiles = { repoKey: string; targets?: string[] };

/** The files a call edits in its repo: an edit tool's file, or those a patch or a shell command writes. */
export function editedFiles(call: { toolName: string | null; target: string | null; writes: string[] }): string[] {
  if (call.toolName === 'Bash' || call.toolName === PATCH_TOOL) return call.writes.filter(isRepoFile);
  return call.target !== null && (EDIT_TOOLS as readonly string[]).includes(call.toolName ?? '') ? [call.target] : [];
}

/**
 * Leaves out paths outside the repo (`/tmp/x`, `~/x`), wildcards, which aren't one file, and generated
 * folders, which everyone clears on their own machine.
 */
export const isRepoFile = (path: string) => !/^(?:[/~]|\.\.(?:\/|$))|[*?]|(?:^|\/)(?:node_modules|dist|coverage)(?:\/|$)/.test(path);

/**
 * A team's edits inside a window (the flag window by default), optionally to certain files. Built only from stored metadata:
 * who, which file, when. Calls a rule or a lead stopped, or that still wait for one, never touched the file.
 */
export async function recentEdits(db: DbOrTx, teamId: string, now: Date, files?: RepoFiles, windowMs = YELLOW_FLAG_WINDOW_MS): Promise<Edit[]> {
  if (files?.targets?.length === 0) return [];
  const since = new Date(now.getTime() - windowMs);
  const columns = {
    sessionId: events.sessionId,
    userId: sessions.userId,
    userEmail: users.email,
    userName: users.name,
    agent: sessions.agent,
    repoKey: events.repoKey,
    repoName: sql<string | null>`case when ${sessions.repoKey} = ${events.repoKey} then ${sessions.repoName} end`,
    createdAt: events.createdAt,
  };
  const inWindow = and(
    eq(events.teamId, teamId),
    eq(sessions.teamId, teamId),
    eq(events.type, 'PreToolUse'),
    gte(events.createdAt, since),
    notInArray(events.decision, ['deny', 'pending']),
    files ? eq(events.repoKey, files.repoKey) : undefined,
  );
  const [edits, commands] = await Promise.all([
    db
      .select({ ...columns, target: events.target })
      .from(events)
      .innerJoin(sessions, and(eq(sessions.teamId, events.teamId), eq(sessions.id, events.sessionId)))
      .innerJoin(users, eq(users.id, sessions.userId))
      .where(
        and(
          inWindow,
          inArray(events.toolName, [...EDIT_TOOLS]),
          isNotNull(events.target),
          files?.targets ? inArray(events.target, files.targets) : undefined,
        ),
      )
      .limit(MAX_EDITS),
    db
      .select({ ...columns, writes: sql<string[]>`${events.payloadRedacted} -> 'writes'` })
      .from(events)
      .innerJoin(sessions, and(eq(sessions.teamId, events.teamId), eq(sessions.id, events.sessionId)))
      .innerJoin(users, eq(users.id, sessions.userId))
      .where(and(inWindow, sql`${events.payloadRedacted} -> 'writes' is not null`))
      .limit(MAX_EDITS),
  ]);
  const wanted = files?.targets && new Set(files.targets);
  return [
    ...edits,
    ...commands.flatMap(({ writes, ...command }) =>
      writes.filter((path) => isRepoFile(path) && (!wanted || wanted.has(path))).map((target) => ({ ...command, target })),
    ),
  ];
}

/** A team's current yellow flags, newest first. Pass `files` to check just those (after an edit). */
export async function findYellowFlags(db: DbOrTx, teamId: string, now: Date, files?: RepoFiles): Promise<YellowFlag[]> {
  return flagsFromEdits(await recentEdits(db, teamId, now, files));
}
