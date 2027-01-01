import { z } from 'zod';
import { approvalSchema } from './approvals.ts';
import { claimHeardSchema } from './claims.ts';
import { noteSchema } from './notes.ts';
import { agentSchema, eventDecisionSchema, sessionStatusSchema } from './enums.ts';

/** An agent session as listed to team members. */
export const agentSessionSchema = z.object({
  id: z.uuid(),
  userId: z.uuid(),
  userEmail: z.string(),
  userName: z.string().nullable(),
  agent: agentSchema,
  repoName: z.string().nullable(),
  status: sessionStatusSchema,
  startedAt: z.iso.datetime(),
  lastEventAt: z.iso.datetime(),
  endedAt: z.iso.datetime().nullable(),
  /** The latest event's one-line summary, e.g. "edit src/app.ts". */
  lastAction: z.string().nullable(),
  /** Tool calls so far (PreToolUse events): the session's "laps" on the timing tower. */
  toolCalls: z.number().int().nonnegative(),
});
export type AgentSession = z.infer<typeof agentSessionSchema>;

export const hookSetupSchema = z.object({
  /** Where agents send hooks, e.g. `https://racecontrol.example/hooks`. */
  hooksUrl: z.url(),
  /** Where agents ask about their team over MCP, e.g. `https://racecontrol.example/mcp`. */
  mcpUrl: z.url(),
});
export type HookSetup = z.infer<typeof hookSetupSchema>;

/** A live rule on a file that a shell command changed without the rule being checked first. */
export const missedRuleSchema = z.object({ rule: z.string(), file: z.string() });
export type MissedRule = z.infer<typeof missedRuleSchema>;

/** One recorded hook event, as the live feed and timelines show it. Only redacted metadata. */
export const liveEventSchema = z.object({
  id: z.uuid(),
  sessionId: z.uuid(),
  /** Hook event name, e.g. `PreToolUse`. */
  type: z.string(),
  toolName: z.string().nullable(),
  target: z.string().nullable(),
  /** The files a shell command or a patch writes, when it writes any. */
  writes: z.array(z.string()).optional(),
  /** On a finished shell command: the rules it got past. */
  missed: z.array(missedRuleSchema).optional(),
  summary: z.string().nullable(),
  decision: eventDecisionSchema,
  createdAt: z.iso.datetime(),
});
export type LiveEvent = z.infer<typeof liveEventSchema>;

/** Edit tools: two people editing the same file is a yellow flag. Reads never are. */
export const EDIT_TOOLS = ['Edit', 'MultiEdit', 'Write', 'NotebookEdit'] as const;

/** Codex's edit tool. One call can change several files, listed in the event's `writes`. */
export const PATCH_TOOL = 'apply_patch';

/** A person in a yellow flag: their latest session on the file, and when it last edited it. */
export const flagDriverSchema = z.object({
  sessionId: z.uuid(),
  userId: z.uuid(),
  userEmail: z.string(),
  userName: z.string().nullable(),
  agent: agentSchema,
  lastAt: z.iso.datetime(),
});

/** Two or more people on a team edited the same file in the same repo recently. */
export const yellowFlagSchema = z.object({
  /** Stable per file: `repo:path`. */
  id: z.string(),
  repoName: z.string(),
  target: z.string(),
  /** Most recent edit first. */
  drivers: z.array(flagDriverSchema).min(2),
  /** When the flag clears unless someone edits the file again. */
  expiresAt: z.iso.datetime(),
});
export type YellowFlag = z.infer<typeof yellowFlagSchema>;

/** Race Control told an agent that other people recently edited the file it's working on. */
export const teamRadioSchema = z.object({
  /** The tool call that carried the heads-up. */
  eventId: z.uuid(),
  /** The session that heard it. */
  sessionId: z.uuid(),
  repoName: z.string(),
  target: z.string(),
  /** Who edited the file, most recent first. */
  about: z.array(flagDriverSchema).min(1),
  createdAt: z.iso.datetime(),
});
export type TeamRadio = z.infer<typeof teamRadioSchema>;

/** Files an agent read that another agent changed afterwards, as its next edit or commit was told. */
export const changedFilesSchema = z.object({
  /** Latest change first, with who made it. */
  files: z.array(z.object({ target: z.string(), name: z.string() })).min(1),
  /** How many more there are. */
  more: z.number().int().nonnegative(),
});
export type ChangedFilesView = z.infer<typeof changedFilesSchema>;

export const changedHeardSchema = changedFilesSchema.extend({
  /** The tool call that carried the warning. */
  eventId: z.uuid(),
  /** The session that heard it. */
  sessionId: z.uuid(),
  createdAt: z.iso.datetime(),
});
export type ChangedHeard = z.infer<typeof changedHeardSchema>;

/** The WebSocket close code that tells a dashboard its user is no longer in the team, so it shouldn't reconnect. */
export const LIVE_REMOVED_CODE = 4403;

/** Messages on a team's live channel (`/teams/:teamId/live`). */
export const liveMessageSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('hello'), teamId: z.uuid() }),
  z.object({ type: z.literal('session'), session: agentSessionSchema }),
  z.object({ type: z.literal('event'), event: liveEventSchema }),
  z.object({ type: z.literal('flag'), flag: yellowFlagSchema }),
  z.object({ type: z.literal('radio'), radio: teamRadioSchema }),
  /** An agent was told that a file it opened is claimed. */
  z.object({ type: z.literal('claim_heard'), heard: claimHeardSchema }),
  /** An agent was told that files it read have changed since. */
  z.object({ type: z.literal('changed_heard'), heard: changedHeardSchema }),
  /** An agent left a note. */
  z.object({ type: z.literal('note'), note: noteSchema }),
  /** Claims changed, a note was removed, or both were turned on or off: ask for them again. */
  z.object({ type: z.literal('notes_changed') }),
  /** An approval was requested, decided or expired. */
  z.object({ type: z.literal('approval'), approval: approvalSchema }),
]);
export type LiveMessage = z.infer<typeof liveMessageSchema>;

/** A timeline step: an event plus one short, already-redacted detail (an error's first line, a session's end reason). */
export const timelineEventSchema = liveEventSchema.extend({
  detail: z.string().nullable(),
  /** Names of the people a Team Radio heads-up on this step was about, if it carried one. */
  radio: z.array(z.string()).nullable(),
  /** Who had claimed the file, if this step carried that warning. */
  claimedBy: z.string().optional(),
  /** Files it had read that changed since, if this step carried that warning. */
  changed: changedFilesSchema.optional(),
});
export type TimelineEvent = z.infer<typeof timelineEventSchema>;

export const sessionParamsSchema = z.object({ teamId: z.uuid(), sessionId: z.uuid() });

export const sessionTimelineSchema = z.object({
  session: agentSessionSchema,
  events: z.array(timelineEventSchema),
  /** True when the session has more events than were returned (only the latest are sent). */
  truncated: z.boolean(),
});
export type SessionTimeline = z.infer<typeof sessionTimelineSchema>;
