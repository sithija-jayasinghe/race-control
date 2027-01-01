import {
  type Agent,
  bashChangesSchema,
  type EventDecision,
  type HookPayload,
  type IngestedHookEvent,
  type MissedRule,
  type SessionStatus,
} from '@race-control/shared';
import type { AppDeps } from '../../app.ts';
import type { PatchFiles } from '../../lib/patch-files.ts';
import { errorHeadline, hideHome, recordFiles, recordPatch, recordToolCall, redactSecrets } from '../../lib/redact.ts';
import { eventRepo, repoFromCwd, repoFromHeaders, type RepoContext } from '../../lib/repo.ts';
import { readShell, type ShellCommand } from '../../lib/shell-writes.ts';
import { storable } from '../../lib/storable.ts';
import { agentPath, isWindowsPath, toPosixPath } from '../../lib/windows-paths.ts';
import { editedFiles, findYellowFlags, isRepoFile } from '../flags/repo.ts';
import { insertApproval } from '../approvals/repo.ts';
import { holdForApproval } from '../approvals/service.ts';
import { linkClaims } from '../claims/repo.ts';
import { claimCallFrom, claimMessage, findClaimToHear } from '../claims/service.ts';
import { changedMessage, changedView, commits, findChangedFiles } from '../radio/changed.ts';
import { findTeamRadio, radioMessage, radioName } from '../radio/service.ts';
import { evaluateRules, rulesOnChanges, type Evaluation } from '../rules/match.ts';
import { findSessionView, serializeSession } from '../sessions/repo.ts';
import type { DevTokenAuth } from '../tokens/service.ts';
import type { HookOutcome } from './agents/types.ts';
import * as repo from './repo.ts';

/** What each event means for the session's status. */
const SESSION_STATUS: Record<IngestedHookEvent, SessionStatus> = {
  SessionStart: 'active',
  CwdChanged: 'active',
  PreToolUse: 'active',
  PostToolUse: 'active',
  PostToolUseFailure: 'active',
  Stop: 'idle',
  SessionEnd: 'ended',
};

type StoredEvent = {
  toolName: string | null;
  target: string | null;
  summary: string;
  payload: Record<string, unknown>;
};

const clean = (value: string | undefined, max = 100) => (value ? redactSecrets(value).slice(0, max) : undefined);

/**
 * Reduces a hook payload to what may be stored: no file contents, prompts, replies or tool output.
 * File paths are made relative to `base`. `patched` are the files of an edit that can change several.
 */
function toStoredEvent<E extends IngestedHookEvent>(
  event: E,
  payload: HookPayload<E>,
  base: string | undefined,
  patched: string[] | undefined,
): StoredEvent {
  const shared = {
    permission_mode: clean(payload.permission_mode, 50),
    subagent: clean(payload.agent_type),
  };

  if (event === 'PreToolUse' || event === 'PostToolUse' || event === 'PostToolUseFailure') {
    const p = payload as HookPayload<'PreToolUse'> & HookPayload<'PostToolUseFailure'>;
    const call = patched ? recordPatch(patched) : recordToolCall(p.tool_name, p.tool_input, base);
    return {
      toolName: p.tool_name.slice(0, 200),
      target: call.target,
      summary: event === 'PostToolUseFailure' ? `${call.summary} · failed`.slice(0, 180) : call.summary,
      payload: {
        ...shared,
        tool_use_id: clean(p.tool_use_id, 200),
        input: call.input,
        ...(event === 'PostToolUseFailure' ? { error: errorHeadline(p.error), is_interrupt: p.is_interrupt } : {}),
      },
    };
  }
  if (event === 'SessionStart') {
    const p = payload as HookPayload<'SessionStart'>;
    return {
      toolName: null,
      target: null,
      summary: `session ${p.source ?? 'start'}`.slice(0, 80),
      payload: { ...shared, source: clean(p.source, 50), model: clean(p.model) },
    };
  }
  if (event === 'SessionEnd') {
    const p = payload as HookPayload<'SessionEnd'>;
    return {
      toolName: null,
      target: null,
      summary: `session ended${p.reason ? ` (${clean(p.reason, 50)})` : ''}`,
      payload: { ...shared, reason: clean(p.reason, 50) },
    };
  }
  // Stop: the reply text (`last_assistant_message`) is deliberately not stored.
  return { toolName: null, target: null, summary: 'finished responding', payload: shared };
}

/** Drops undefined values so the stored JSON stays small. */
function compact(value: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined));
}

/** The raw command of a Bash call. Never stored. */
function bashCommand(payload: HookPayload<'PreToolUse'>): string | null {
  return payload.tool_name === 'Bash' && typeof payload.tool_input.command === 'string' ? payload.tool_input.command : null;
}

/** Checks a tool call against the team's rules. Matches on the raw command and the ones read from it, which are never stored. */
async function checkRules(
  deps: Pick<AppDeps, 'db' | 'rules'>,
  teamId: string,
  payload: HookPayload<'PreToolUse'>,
  target: string | null,
  effects: { commands: ShellCommand[]; writes: string[]; unreadable: boolean },
) {
  const rules = await deps.rules.get(deps.db, teamId);
  if (rules.length === 0) return { shadow: [] };
  return evaluateRules(rules, { toolName: payload.tool_name, target, command: bashCommand(payload), ...effects });
}

/**
 * The rules that cover files a finished shell command changed, but weren't checked before it ran: a script
 * that writes files itself, or a path that couldn't be read from the command. It's too late to stop, so live
 * rules are only reported, and shadow rules recorded as usual.
 */
async function checkChanges(
  deps: Pick<AppDeps, 'db' | 'rules'>,
  teamId: string,
  agent: Agent,
  payload: HookPayload<'PostToolUse'>,
  base: string | undefined,
  onWindows: boolean,
): Promise<{ missed: MissedRule[]; shadow: Evaluation['shadow'] }> {
  const none = { missed: [], shadow: [] };
  if (payload.tool_name !== 'Bash') return none;
  const diff = bashChangesSchema.safeParse(payload.tool_response).data?.bashEditDiff;
  // Without a clean list there's no telling what this command did, so say nothing.
  if (!diff || diff.changedFiles.length === 0 || diff.unavailable || diff.skipped || diff.shared) return none;
  const rules = await deps.rules.get(deps.db, teamId);
  if (rules.length === 0) return none;

  const before = payload.tool_use_id
    ? await repo.findToolCall(deps.db, teamId, { agent, agentSessionId: payload.session_id }, clean(payload.tool_use_id, 200)!)
    : undefined;
  // A lead let the whole command through.
  if (before?.decision === 'allow') return none;
  const changed = diff.changedFiles.map((path) => agentPath(path, onWindows));
  const found = rulesOnChanges(rules, recordFiles(changed, base), before?.writes ?? []);
  return {
    missed: found.filter(({ rule }) => rule.mode === 'enforce').map(({ rule, file }) => ({ rule: rule.name, file })),
    shadow: found.filter(({ rule }) => rule.mode === 'shadow').map(({ rule }) => rule),
  };
}

/** The tool inputs that hold a path. */
const PATH_INPUTS = ['file_path', 'notebook_path', 'path'];

/**
 * The payload as the rest of this file can use it: text Postgres can store, and `/` paths whatever the
 * agent runs on. Tool output can be large and is never stored, so it's left as is.
 */
function cleanPayload<E extends IngestedHookEvent>(payload: HookPayload<E>): HookPayload<E> {
  const { tool_response, ...received } = payload as HookPayload<'PostToolUse'> & HookPayload<'CwdChanged'>;
  const rest = storable(received);
  const onWindows = isWindowsPath(rest.cwd ?? '');
  if (rest.cwd) rest.cwd = toPosixPath(rest.cwd);
  if (rest.new_cwd) rest.new_cwd = toPosixPath(rest.new_cwd);
  if (rest.tool_input) {
    rest.tool_input = Object.fromEntries(
      Object.entries(rest.tool_input).map(([key, value]) => [
        key,
        PATH_INPUTS.includes(key) && typeof value === 'string' ? agentPath(value, onWindows) : value,
      ]),
    );
  }
  return { ...rest, tool_response } as unknown as HookPayload<E>;
}

type Deps = Pick<AppDeps, 'db' | 'now' | 'bus' | 'rules' | 'approvals' | 'approvalWaitMs' | 'push'>;

export type IngestOptions = {
  /** Which agent app sent the event. */
  agent?: Agent;
  /** The files an `apply_patch` edit touches. Its text never gets here. */
  patch?: PatchFiles;
  /** Whether a shell command can apply a patch in this app. */
  patchesInShell?: boolean;
  /** Aborts a held tool call when the agent hangs up. */
  signal?: AbortSignal;
  /** The git top folder and remote, from the session hook's headers. */
  repoHeaders?: { root?: string; remote?: string };
};

/** Where the session is now, from the session hook. Without git headers, the folder name stands in. */
function sessionHookRepo(cwd: string | undefined, headers: IngestOptions['repoHeaders']): RepoContext | null {
  const root = headers?.root && toPosixPath(headers.root.trim());
  return repoFromHeaders(root, headers?.remote, cwd) ?? repoFromCwd(cwd);
}

/** The agent changed folder: only the session's repo changes. Nothing is shown as a step. */
async function changeFolder(deps: Deps, auth: DevTokenAuth, payload: HookPayload<'CwdChanged'>, options: IngestOptions) {
  const cwd = payload.new_cwd ?? payload.cwd;
  const { agent = 'claude_code' } = options;
  const sessionId = await repo.upsertSession(deps.db, {
    teamId: auth.teamId,
    userId: auth.userId,
    agent,
    agentSessionId: payload.session_id,
    cwd: cwd ? hideHome(cwd).slice(0, 1000) : null,
    repo: sessionHookRepo(cwd, options.repoHeaders),
    repoUpdate: true,
    status: 'active',
    ended: false,
    now: deps.now(),
  });
  const session = await findSessionView(deps.db, auth.teamId, sessionId);
  if (session) deps.bus.publish(auth.teamId, { type: 'session', session: serializeSession(session) });
}

/**
 * Records one hook event for the token's team and developer, applying the team's rules to tool calls.
 * A tool call that needs a lead is held here until one decides, the wait runs out, or `signal` aborts.
 * Also returns a Team Radio heads-up when someone else on the team recently edited the file the agent is
 * about to work on, or changed a file it read before.
 *
 * Files are matched by repo and path from the repo's top folder. The session hook says which repo the
 * agent is in (see lib/repo.ts); events in a folder outside it fall back to the folder name.
 */
export async function ingestHookEvent<E extends IngestedHookEvent>(
  deps: Deps,
  auth: DevTokenAuth,
  event: E,
  received: HookPayload<E>,
  options: IngestOptions = {},
): Promise<HookOutcome> {
  const payload = cleanPayload(received);
  if (event === 'CwdChanged') {
    await changeFolder(deps, auth, payload, options);
    return {};
  }
  const { agent = 'claude_code' } = options;
  const now = deps.now();
  const repoUpdate = event === 'SessionStart';
  const known = repoUpdate
    ? sessionHookRepo(payload.cwd, options.repoHeaders)
    : await repo.findSessionRepo(deps.db, auth.teamId, { agent, agentSessionId: payload.session_id });
  const inRepo = eventRepo(known, payload.cwd);
  const base = inRepo?.root ?? payload.cwd;
  const { patch, patchesInShell = false } = options;
  const patched = patch && recordFiles(patch.files, base);
  const stored = toStoredEvent(event, payload, base, patched);
  const repoKey = stored.target || patched?.length ? (inRepo?.key ?? null) : null;

  const toolCall = event === 'PreToolUse' ? (payload as HookPayload<'PreToolUse'>) : null;
  const command = toolCall && bashCommand(toolCall);
  const shell = command ? readShell(command, { cwd: payload.cwd, root: inRepo?.root }) : { writes: [], reads: [], commands: [], unreadable: false };
  const writes = toolCall && patched ? patched : recordFiles(shell.writes, base);
  if (writes.length > 0) stored.payload.writes = writes;
  // What the agent has seen, for Team Radio. Files outside the repo are nobody's business.
  const reads = recordFiles(shell.reads, base).filter(isRepoFile);
  if (reads.length > 0) stored.payload.reads = reads;

  const evaluation: Evaluation = toolCall
    ? await checkRules(deps, auth.teamId, toolCall, stored.target, { commands: shell.commands, writes, unreadable: patch?.unreadable ?? (patchesInShell && shell.unreadable) })
    : { shadow: [] };
  let missed: MissedRule[] = [];
  if (event === 'PostToolUse') {
    const changes = await checkChanges(deps, auth.teamId, agent, payload as HookPayload<'PostToolUse'>, base, isWindowsPath(received.cwd ?? ''));
    evaluation.shadow = changes.shadow;
    missed = changes.missed;
    if (missed.length > 0) stored.payload.missed = missed;
  }
  const rule = evaluation.enforced;
  // An edit that may touch files nobody can see is stopped, even by a rule that only asks: a lead couldn't tell either.
  const action = evaluation.unreadable ? 'block' : rule?.action;
  // An allow rule answers nothing: Claude Code's own permission settings still apply.
  const decision: EventDecision = action === 'block' ? 'deny' : action === 'approve' ? 'pending' : 'none';
  if (rule) {
    stored.payload.rule = {
      id: rule.id,
      name: rule.name,
      action,
      ...(evaluation.files ? { files: evaluation.files } : {}),
      ...(evaluation.unreadable ? { unreadable: true } : {}),
    };
  }
  // Shadow mode: record what a rule would have caught, and change nothing.
  if (evaluation.shadow.length > 0) {
    stored.payload.shadow = evaluation.shadow.map((r) => ({ id: r.id, name: r.name, action: r.action }));
  }

  // A blocked call never touches its files, so it raises no flag and needs no heads-up.
  const edited = toolCall && decision !== 'deny' ? editedFiles({ toolName: stored.toolName, target: stored.target, writes }) : [];

  const ids = await deps.db.transaction(async (tx) => {
    const sessionId = await repo.upsertSession(tx, {
      teamId: auth.teamId,
      userId: auth.userId,
      agent,
      agentSessionId: payload.session_id,
      cwd: payload.cwd ? hideHome(payload.cwd).slice(0, 1000) : null,
      repo: repoUpdate ? known : inRepo,
      repoUpdate,
      status: SESSION_STATUS[event],
      ended: event === 'SessionEnd',
      now,
    });
    // Team Radio: the heads-up is decided before the event is saved, so the event records that it carried one.
    // Reads get one too: Claude Code reads a file before editing it.
    const targets = stored.toolName === 'Read' && stored.target ? [stored.target] : edited;
    const radio =
      toolCall && decision !== 'deny' && repoKey
        ? await findTeamRadio(tx, { teamId: auth.teamId, userId: auth.userId, sessionId, repoKey, targets, now })
        : null;
    if (radio) stored.payload.radio = { target: radio.target, about: radio.about.map((d) => ({ userId: d.userId, name: radioName(d) })) };
    const claim =
      toolCall && decision !== 'deny' && repoKey
        ? await findClaimToHear(tx, { teamId: auth.teamId, sessionId, repoKey, targets, now })
        : null;
    if (claim) stored.payload.claim = { id: claim.id, name: radioName(claim) };
    // What it's building on may have moved: asked when it edits or commits, not on every read.
    const changed =
      toolCall && decision !== 'deny' && repoKey && (edited.length > 0 || commits(shell.commands))
        ? await findChangedFiles(tx, { teamId: auth.teamId, sessionId, repoKey, current: [...reads, ...(radio ? [radio.target] : [])], now })
        : null;
    if (changed) stored.payload.changed = changedView(changed);
    // The answer to a session's own `claim` call says which claims are its own.
    const claimCall = event === 'PostToolUse' ? claimCallFrom(stored.toolName ?? undefined, (payload as HookPayload<'PostToolUse'>).tool_response) : null;
    if (claimCall) await linkClaims(tx, auth.teamId, auth.userId, claimCall, sessionId);
    const eventId = await repo.insertEvent(tx, {
      teamId: auth.teamId,
      sessionId,
      type: event,
      toolName: stored.toolName,
      target: stored.target,
      repoKey,
      summary: stored.summary,
      payloadRedacted: compact(stored.payload),
      decision,
      createdAt: now,
    });
    const approvalId =
      rule && decision === 'pending' ? await insertApproval(tx, { teamId: auth.teamId, sessionId, eventId, ruleId: rule.id, now }) : null;
    return { sessionId, eventId, radio, claim, changed, approvalId };
  });

  // Tell the team's dashboards, after the data is saved. Only redacted metadata goes out.
  const session = await findSessionView(deps.db, auth.teamId, ids.sessionId);
  if (session) deps.bus.publish(auth.teamId, { type: 'session', session: serializeSession(session) });
  const publishEvent = (decision: EventDecision) =>
    deps.bus.publish(auth.teamId, {
      type: 'event',
      event: {
        id: ids.eventId,
        sessionId: ids.sessionId,
        type: event,
        toolName: stored.toolName,
        target: stored.target,
        summary: stored.summary,
        ...(writes.length > 0 ? { writes } : {}),
        ...(missed.length > 0 ? { missed } : {}),
        decision,
        createdAt: now.toISOString(),
      },
    });
  publishEvent(decision);

  // An edit may raise or extend a yellow flag on that file. A held one only counts once a lead approves it.
  const publishFlags = async () => {
    if (edited.length === 0 || !repoKey) return;
    for (const flag of await findYellowFlags(deps.db, auth.teamId, deps.now(), { repoKey, targets: edited })) {
      deps.bus.publish(auth.teamId, { type: 'flag', flag });
    }
  };
  if (decision !== 'pending') await publishFlags();

  const heardMessages: string[] = [];
  if (ids.radio && inRepo) {
    deps.bus.publish(auth.teamId, {
      type: 'radio',
      radio: {
        eventId: ids.eventId,
        sessionId: ids.sessionId,
        repoName: inRepo.name,
        target: ids.radio.target,
        about: ids.radio.about,
        createdAt: now.toISOString(),
      },
    });
    heardMessages.push(radioMessage(ids.radio.about, ids.radio.target, now));
  }

  if (ids.claim) {
    const { claim } = ids;
    deps.bus.publish(auth.teamId, {
      type: 'claim_heard',
      heard: { eventId: ids.eventId, sessionId: ids.sessionId, path: claim.path, name: radioName(claim), createdAt: now.toISOString() },
    });
    heardMessages.push(claimMessage(claim, { userId: auth.userId, sessionId: ids.sessionId }, now));
  }

  if (ids.changed) {
    deps.bus.publish(auth.teamId, {
      type: 'changed_heard',
      heard: { eventId: ids.eventId, sessionId: ids.sessionId, ...changedView(ids.changed), createdAt: now.toISOString() },
    });
    heardMessages.push(changedMessage(ids.changed, auth.userId, now));
  }
  const additionalContext = heardMessages.length > 0 ? heardMessages.join('\n') : undefined;

  if (!rule || rule.action === 'allow') return { additionalContext };
  if (!ids.approvalId) {
    const reason = evaluation.unreadable
      ? `Race Control couldn't read which files this edit changes, so it was stopped (team rule: ${rule.name}). Try again with a plain patch, one file at a time.`
      : `Blocked by team rule: ${rule.name}`;
    return { permission: { decision: 'deny', reason }, additionalContext };
  }

  // Pit lane: wait for a lead, then pass on the answer and show it on the dashboard.
  const permission = await holdForApproval(deps, {
    teamId: auth.teamId,
    approvalId: ids.approvalId,
    ruleName: rule.name,
    signal: options.signal,
  });
  publishEvent(permission.decision);
  if (permission.decision === 'allow') await publishFlags();
  return { permission, additionalContext };
}
