import { PATCH_TOOL, type AgentSession, type LiveEvent, type YellowFlag } from '@race-control/shared';
import type { FlagStatus } from '@/components/status-flag';
import type { Driver, Sector } from '@/components/timing-tower';

// Turns a team's sessions and recent events into what the Pit wall draws: folders as clusters,
// files as points, and each agent as a driver at the file it last touched (docs/design/UI.md).

/** Working sessions quiet for longer than this leave the track. */
export const ON_TRACK_MS = 2 * 60 * 60 * 1000;
/** Idle sessions (the agent finished responding) leave sooner, so old sessions don't crowd the tower. */
export const IDLE_ON_TRACK_MS = 10 * 60 * 1000;
const MAX_CLUSTERS = 8;
const MAX_FILES_PER_CLUSTER = 10;
const FILE_TOOLS = new Set(['Edit', 'MultiEdit', 'Write', 'Read', 'NotebookEdit']);

export type TrackCluster = { id: string; label: string; fileIds: string[]; lastAt: number };
export type TrackFile = { id: string; clusterId: string; path: string; lastAt: number };
export type TrackDriver = Driver & {
  sessionId: string;
  repo: string | null;
  /** The file the agent last touched, if it's on the map. */
  fileId: string | null;
  clusterId: string | null;
  lastAction: string | null;
};
export type TrackModel = { clusters: TrackCluster[]; files: TrackFile[]; drivers: TrackDriver[] };

/** The files a step opened or changed. Codex changes several in one step. */
function touchedFiles({ toolName, target, writes }: Pick<LiveEvent, 'toolName' | 'target' | 'writes'>): string[] {
  if (toolName === PATCH_TOOL) return writes ?? (target ? [target] : []);
  return target && toolName && FILE_TOOLS.has(toolName) ? [target] : [];
}

const at = (iso: string) => Date.parse(iso);

/** Three-letter driver codes from names, e.g. NIM. Duplicates become NI2, NI3. */
export function driverCodes(names: string[]): string[] {
  const taken = new Map<string, number>();
  return names.map((name) => {
    const letters = (name.split('@')[0] ?? '').replace(/[^a-z]/gi, '').toUpperCase().padEnd(3, 'X');
    const base = letters.slice(0, 3);
    const seen = taken.get(base) ?? 0;
    taken.set(base, seen + 1);
    return seen === 0 ? base : `${letters.slice(0, 2)}${seen + 1}`;
  });
}

function sectorFor(event: LiveEvent): Sector | null {
  if (event.decision === 'deny') return 'blocked';
  if (event.type === 'PostToolUseFailure') return 'failed';
  if (event.type !== 'PostToolUse') return null;
  return event.toolName === 'Bash' && /\btest\b/.test(event.summary ?? '') ? 'tests' : 'clean';
}

function statusFor(session: AgentSession, latest: LiveEvent | undefined): FlagStatus {
  if (latest?.decision === 'pending') return 'waiting';
  if (latest?.decision === 'deny') return 'blocked';
  return session.status === 'active' ? 'working' : 'idle';
}

/** `flags` are the server's current yellow flags (already filtered to the active ones). */
export function buildTrackModel(
  sessions: AgentSession[],
  events: LiveEvent[],
  now = Date.now(),
  flags: YellowFlag[] = [],
): TrackModel {
  // Every working session is on track. A person's idle sessions collapse into their latest one,
  // shown only while they have nothing working, so finished sessions don't crowd the tower.
  const working = sessions.filter((s) => s.status === 'active' && now - at(s.lastEventAt) < ON_TRACK_MS);
  const busyPeople = new Set(working.map((s) => s.userId));
  const latestIdle = new Map<string, AgentSession>();
  for (const s of sessions) {
    if (s.status !== 'idle' || busyPeople.has(s.userId) || now - at(s.lastEventAt) >= IDLE_ON_TRACK_MS) continue;
    const kept = latestIdle.get(s.userId);
    if (!kept || at(s.lastEventAt) > at(kept.lastEventAt)) latestIdle.set(s.userId, s);
  }
  const onTrack = sessions.filter((s) => working.includes(s) || latestIdle.get(s.userId) === s);
  const sessionById = new Map(onTrack.map((s) => [s.id, s]));
  const eventsBySession = new Map<string, LiveEvent[]>();
  for (const event of events) {
    if (!sessionById.has(event.sessionId)) continue;
    const list = eventsBySession.get(event.sessionId) ?? [];
    list.push(event);
    eventsBySession.set(event.sessionId, list);
  }

  // Files and folders, from the files each step opened or changed (already relative to each repo).
  const files = new Map<string, TrackFile>();
  const clusters = new Map<string, TrackCluster>();
  const lastFileBySession = new Map<string, string>();
  for (const event of events) {
    const session = sessionById.get(event.sessionId);
    if (!session) continue;
    const repo = session.repoName ?? 'repo';
    const when = at(event.createdAt);
    for (const path of touchedFiles(event)) {
      const slash = path.indexOf('/');
      const folder = slash > 0 && !path.startsWith('~') ? path.slice(0, slash) : '';
      const clusterId = `${repo}/${folder}`;
      const fileId = `${repo}:${path}`;

      const cluster = clusters.get(clusterId) ?? { id: clusterId, label: folder ? `${repo}/${folder}` : repo, fileIds: [], lastAt: 0 };
      cluster.lastAt = Math.max(cluster.lastAt, when);
      if (!cluster.fileIds.includes(fileId)) cluster.fileIds.push(fileId);
      clusters.set(clusterId, cluster);
      files.set(fileId, { id: fileId, clusterId, path, lastAt: Math.max(files.get(fileId)?.lastAt ?? 0, when) });
      lastFileBySession.set(event.sessionId, fileId);
    }
  }

  // Keep the busiest folders and their most recent files, so the map stays readable.
  const keptClusters = [...clusters.values()].sort((a, b) => b.lastAt - a.lastAt).slice(0, MAX_CLUSTERS);
  for (const cluster of keptClusters) {
    cluster.fileIds = cluster.fileIds
      .sort((a, b) => files.get(b)!.lastAt - files.get(a)!.lastAt)
      .slice(0, MAX_FILES_PER_CLUSTER);
  }
  const keptFileIds = new Set(keptClusters.flatMap((c) => c.fileIds));
  const keptFiles = [...files.values()].filter((f) => keptFileIds.has(f.id));

  const codes = driverCodes(onTrack.map((s) => s.userName ?? s.userEmail));
  const drivers: TrackDriver[] = onTrack.map((session, i) => {
    const own = eventsBySession.get(session.id) ?? [];
    const fileId = lastFileBySession.get(session.id);
    const sectors = own.map(sectorFor).filter((s): s is Sector => s !== null).slice(-3);
    return {
      id: session.id,
      sessionId: session.id,
      code: codes[i]!,
      name: session.userName ?? session.userEmail,
      agent: session.agent,
      status: statusFor(session, own.at(-1)),
      laps: session.toolCalls,
      sectors,
      repo: session.repoName,
      fileId: fileId && keptFileIds.has(fileId) ? fileId : null,
      clusterId: fileId && keptFileIds.has(fileId) ? (files.get(fileId)?.clusterId ?? null) : null,
      lastAction: session.lastAction,
    };
  });

  // Yellow flag: the server saw this session edit a file another session edited recently.
  const flagged = new Set(flags.flatMap((f) => f.drivers.map((d) => d.sessionId)));
  for (const driver of drivers) {
    if (driver.status === 'working' && flagged.has(driver.sessionId)) driver.status = 'yellow';
  }

  return { clusters: keptClusters, files: keptFiles, drivers };
}
