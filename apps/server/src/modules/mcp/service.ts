import { posix } from 'node:path';
import type { AppDeps } from '../../app.ts';
import { displayPath } from '../../lib/redact.ts';
import { repoFromRemote } from '../../lib/repo.ts';
import { toPosixPath } from '../../lib/windows-paths.ts';
import type { DevTokenAuth } from '../tokens/service.ts';
import { recentEdits, YELLOW_FLAG_WINDOW_MS, type Edit } from '../flags/repo.ts';
import { ago, agentName, radioName, radioPath } from '../radio/service.ts';
import * as repo from './repo.ts';

type Deps = Pick<AppDeps, 'db' | 'now'>;

/** What a tool tells the agent. `isError` marks a question it can fix and ask again. */
export type ToolAnswer = { text: string; isError?: boolean };

/** Lines in one answer. An agent reads all of it, so a busy repo is cut short. */
const MAX_LINES = 20;
const WINDOW_MINUTES = YELLOW_FLAG_WINDOW_MS / 60_000;

/**
 * The repo an agent names: a git remote in any form, `github.com/org/api`, or just the folder name for a
 * repo without a remote. The same keys hooks give events, so both sides match.
 */
export function repoKeyFrom(value: string): string | null {
  const raw = value.trim();
  if (/^[\w.~ -]+$/.test(raw)) return `local:${raw}`;
  const url = /^[\w-]+(?:\.[\w-]+)+\//.test(raw) ? `https://${raw}` : raw;
  return repoFromRemote(url)?.key ?? null;
}

/**
 * A path as events store it: relative to the repo's top folder. `''` is the whole repo. Null when it's
 * outside the repo, or absolute and in no folder the person's agents have used for it.
 */
export function repoPath(path: string, roots: string[]): string | null {
  const raw = path.trim();
  // Agents on Windows write `src\app.ts`. With a `/` in it, a `\` is part of a name.
  const slashed = raw.includes('/') ? raw : toPosixPath(raw).replaceAll('\\', '/');
  const relative = [undefined, ...roots].map((root) => displayPath(toPosixPath(slashed), root)).find((p) => !/^[/~]/.test(p));
  if (relative === undefined) return null;
  const clean = posix.normalize(relative || '.').replace(/\/+$/, '');
  if (clean === '.') return '';
  return clean === '..' || clean.startsWith('../') ? null : clean;
}

const isIn = (target: string, path: string) => path === '' || target === path || target.startsWith(`${path}/`);

/** The latest edit of each file by each person's kind of agent, newest first. */
function latestEdits(edits: Edit[]): (Edit & { target: string })[] {
  const latest = new Map<string, Edit & { target: string }>();
  for (const edit of edits) {
    if (edit.target === null) continue;
    const id = JSON.stringify([edit.userId, edit.agent, edit.target]);
    const seen = latest.get(id);
    if (!seen || edit.createdAt > seen.createdAt) latest.set(id, { ...edit, target: edit.target });
  }
  return [...latest.values()].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
}

/**
 * `who_is_working_on`: whose agents changed a file or folder inside the flag window. Built only from
 * stored metadata, like a Team Radio heads-up. The caller's own agents count too: one person can run
 * several, and an MCP call doesn't say which session it comes from.
 */
export async function whoIsWorkingOn(deps: Deps, auth: DevTokenAuth, ask: { path?: string; repo?: string }): Promise<ToolAnswer> {
  const now = deps.now();
  let repoKey: string;
  if (ask.repo?.trim()) {
    const named = repoKeyFrom(ask.repo);
    if (!named) return { isError: true, text: '`repo` must be a git remote URL, or the folder name for a repo without a remote.' };
    repoKey = named;
  } else {
    const active = await repo.activeRepoKeys(deps.db, auth.teamId, auth.userId, new Date(now.getTime() - YELLOW_FLAG_WINDOW_MS));
    if (active.length !== 1) {
      return { isError: true, text: "Which repo? Pass `repo`: the output of `git remote get-url upstream`, or `origin` if there's no upstream." };
    }
    repoKey = active[0]!;
  }

  const path = repoPath(ask.path ?? '', ask.path ? await repo.repoRoots(deps.db, auth.teamId, auth.userId, repoKey) : []);
  if (path === null) return { isError: true, text: "`path` must be relative to the repo's top folder, such as `src/auth`." };

  const name = `\`${radioPath(repoKey.replace(/^local:/, ''))}\``;
  const place = path === '' ? name : `\`${radioPath(path)}\` in ${name}`;
  const edits = latestEdits(await recentEdits(deps.db, auth.teamId, now, { repoKey })).filter((edit) => isIn(edit.target, path));

  if (edits.length === 0) {
    if (!(await repo.isKnownRepo(deps.db, auth.teamId, repoKey))) {
      return { text: `Race Control has never seen an agent on this team in ${name}, so it can't tell. Check that \`repo\` is right.` };
    }
    return { text: `No agent Race Control can see changed ${place} in the last ${WINDOW_MINUTES} minutes.` };
  }

  const lines = edits.slice(0, MAX_LINES).map((edit) => {
    const own = edit.userId === auth.userId;
    const who = own ? `Your developer's ${agentName(edit.agent)} agent (maybe you)` : `${radioName(edit)}'s ${agentName(edit.agent)} agent`;
    return `- ${who} edited \`${radioPath(edit.target)}\` ${ago(edit.createdAt.toISOString(), now)}.`;
  });
  if (edits.length > MAX_LINES) lines.push(`- And ${edits.length - MAX_LINES} more. Ask about a smaller folder to see them.`);
  return { text: [`Changes to ${place} in the last ${WINDOW_MINUTES} minutes, newest first:`, ...lines, 'They may not be in your copy yet.'].join('\n') };
}
