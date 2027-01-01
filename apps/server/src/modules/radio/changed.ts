import { EDIT_TOOLS, type ChangedFilesView } from '@race-control/shared';
import { and, desc, eq, gte, inArray, isNotNull, notInArray, or, sql } from 'drizzle-orm';
import type { DbOrTx } from '../../db/client.ts';
import { events } from '../../db/schema.ts';
import type { ShellCommand } from '../../lib/shell-writes.ts';
import { editedFiles, isRepoFile, recentEdits, type Edit } from '../flags/repo.ts';
import { ago, agentName, radioName, radioPath } from './service.ts';

/** How long what an agent read counts as what it's working from. */
export const READ_WINDOW_MS = 2 * 60 * 60 * 1000;
/** Files named in one message. The rest come with the session's next edit. */
const MAX_NAMED = 3;
/** Safety caps on one check: the session's latest calls, and the files it saw last. */
const MAX_CALLS = 2000;
const MAX_SEEN = 500;

/** A file the session read, and who changed it after that. */
export type ChangedFile = { target: string; edit: Edit };
export type ChangedFiles = { files: ChangedFile[]; more: number };

/** Whether a shell command commits: the last moment to hear that something it was built on has moved. */
export const commits = (commands: ShellCommand[]) => commands.some(({ text }) => /^git commit(?:\s|$)/.test(text));

/** When the session last saw each file in the repo: by reading it, or by editing it itself. Latest first. */
async function filesSeen(db: DbOrTx, call: { teamId: string; sessionId: string; repoKey: string; now: Date }): Promise<Map<string, Date>> {
  const reads = sql<string[] | null>`${events.payloadRedacted} -> 'reads'`;
  const writes = sql<string[] | null>`${events.payloadRedacted} -> 'writes'`;
  const rows = await db
    .select({ toolName: events.toolName, target: events.target, reads, writes, createdAt: events.createdAt })
    .from(events)
    .where(
      and(
        eq(events.teamId, call.teamId),
        eq(events.sessionId, call.sessionId),
        eq(events.repoKey, call.repoKey),
        eq(events.type, 'PreToolUse'),
        gte(events.createdAt, new Date(call.now.getTime() - READ_WINDOW_MS)),
        // A call that was stopped, or still waits for a lead, showed the agent nothing.
        notInArray(events.decision, ['deny', 'pending']),
        or(inArray(events.toolName, ['Read', ...EDIT_TOOLS]), isNotNull(reads), isNotNull(writes)),
      ),
    )
    .orderBy(desc(events.createdAt))
    .limit(MAX_CALLS);

  const seen = new Map<string, Date>();
  for (const { toolName, target, reads, writes, createdAt } of rows) {
    const files = [
      ...(toolName === 'Read' && target ? [target] : []),
      ...(reads ?? []),
      ...editedFiles({ toolName, target, writes: writes ?? [] }),
    ];
    for (const file of files) if (!seen.has(file) && isRepoFile(file) && seen.size < MAX_SEEN) seen.set(file, createdAt);
  }
  return seen;
}

/**
 * Files the session read that another session changed afterwards, latest change first: what it's building on
 * may have moved, even though nobody touched the files it edits. The person's own other agents count, because
 * one person can run several. Each session hears about a file once. `current` are the files to leave out: those
 * this very call reads, and the one its Team Radio heads-up already names.
 */
export async function findChangedFiles(
  db: DbOrTx,
  call: { teamId: string; sessionId: string; repoKey: string; current: string[]; now: Date },
): Promise<ChangedFiles | null> {
  const seen = await filesSeen(db, call);
  for (const file of call.current) seen.delete(file);
  if (seen.size === 0) return null;

  const latest = new Map<string, Edit>();
  for (const edit of await recentEdits(db, call.teamId, call.now, { repoKey: call.repoKey, targets: [...seen.keys()] }, READ_WINDOW_MS)) {
    if (edit.sessionId === call.sessionId || !edit.target) continue;
    const seenAt = seen.get(edit.target);
    if (!seenAt || edit.createdAt <= seenAt) continue;
    const known = latest.get(edit.target);
    if (!known || edit.createdAt > known.createdAt) latest.set(edit.target, edit);
  }
  if (latest.size === 0) return null;

  const changed = sql<Array<{ target: string }>>`${events.payloadRedacted} -> 'changed' -> 'files'`;
  const told = await db
    .select({ changed })
    .from(events)
    .where(and(eq(events.teamId, call.teamId), eq(events.sessionId, call.sessionId), isNotNull(changed)));
  for (const row of told) for (const { target } of row.changed) latest.delete(target);

  const files = [...latest].map(([target, edit]) => ({ target, edit })).sort((a, b) => b.edit.createdAt.getTime() - a.edit.createdAt.getTime());
  return files.length > 0 ? { files: files.slice(0, MAX_NAMED), more: Math.max(0, files.length - MAX_NAMED) } : null;
}

/** What's stored with the call and shown on dashboards: which files, and whose agent changed them. */
export function changedView({ files, more }: ChangedFiles): ChangedFilesView {
  return { files: files.map(({ target, edit }) => ({ target, name: radioName(edit) })), more };
}

/** "Nimal's Codex agent", or "Another Codex agent of your developer's" for one of the reader's own person. */
function whose(edit: Edit, readerId: string, start: boolean): string {
  if (edit.userId !== readerId) return `${radioName(edit)}'s ${agentName(edit.agent)} agent`;
  return `${start ? 'Another' : 'another'} ${agentName(edit.agent)} agent of your developer's`;
}

/** What the agent reads. Built only from stored metadata, and factual on purpose, like `radioMessage`. */
export function changedMessage({ files, more }: ChangedFiles, readerId: string, now: Date): string {
  const when = ({ edit }: ChangedFile) => ago(edit.createdAt.toISOString(), now);
  const [first] = files;
  if (files.length === 1 && first) {
    return `Race Control (team note): ${whose(first.edit, readerId, true)} edited \`${radioPath(first.target)}\` ${when(first)}, after you read it. That change may not be in your copy yet.`;
  }
  const list = files.map((file) => `\`${radioPath(file.target)}\` (${whose(file.edit, readerId, false)}, ${when(file)})`).join(', ');
  return `Race Control (team note): Files were edited after you read them: ${list}${more > 0 ? ` and ${more} more` : ''}. Those changes may not be in your copy yet.`;
}
