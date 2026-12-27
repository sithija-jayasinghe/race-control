import {
  AGENTS,
  APPROVAL_STATUSES,
  AUTH_PROVIDERS,
  EVENT_DECISIONS,
  ROLES,
  RULE_ACTIONS,
  RULE_MODES,
  SESSION_STATUSES,
} from '@race-control/shared';
import { sql } from 'drizzle-orm';
import {
  boolean,
  foreignKey,
  index,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

// Data model from docs/SPEC.md section 7.
//
// Team isolation: every team-owned table has `team_id`, and rows that point at
// other team-owned rows do so through `(team_id, id)` foreign keys. The database
// therefore rejects, for example, an event in team A that references a session in team B.

export const roleEnum = pgEnum('role', ROLES);
export const agentEnum = pgEnum('agent', AGENTS);
export const sessionStatusEnum = pgEnum('session_status', SESSION_STATUSES);
export const eventDecisionEnum = pgEnum('event_decision', EVENT_DECISIONS);
export const ruleActionEnum = pgEnum('rule_action', RULE_ACTIONS);
export const ruleModeEnum = pgEnum('rule_mode', RULE_MODES);
export const approvalStatusEnum = pgEnum('approval_status', APPROVAL_STATUSES);
export const authProviderEnum = pgEnum('auth_provider', AUTH_PROVIDERS);

const id = () => uuid('id').primaryKey().defaultRandom();
const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();

export const teams = pgTable('teams', {
  id: id(),
  name: text('name').notNull(),
  // Whether agents can leave each other notes and claim files. Leads decide.
  notesEnabled: boolean('notes_enabled').notNull().default(true),
  createdAt: createdAt(),
});

export const users = pgTable(
  'users',
  {
    id: id(),
    email: text('email').notNull(),
    name: text('name'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('users_email_lower_key').on(sql`lower(${t.email})`)],
);

export const memberships = pgTable(
  'memberships',
  {
    teamId: uuid('team_id')
      .notNull()
      .references(() => teams.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: roleEnum('role').notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.teamId, t.userId] }), index('memberships_user_idx').on(t.userId)],
);

export const devTokens = pgTable(
  'dev_tokens',
  {
    id: id(),
    teamId: uuid('team_id').notNull(),
    userId: uuid('user_id').notNull(),
    // SHA-256 of the token. The token itself is shown once and never stored.
    tokenHash: text('token_hash').notNull().unique(),
    label: text('label').notNull(),
    createdAt: createdAt(),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
  },
  (t) => [
    // A token can only exist for a member of its team; removing the member removes their tokens.
    foreignKey({
      name: 'dev_tokens_membership_fk',
      columns: [t.teamId, t.userId],
      foreignColumns: [memberships.teamId, memberships.userId],
    }).onDelete('cascade'),
    // Listing a team's or a member's tokens, and cascading member removal.
    index('dev_tokens_team_user_idx').on(t.teamId, t.userId),
  ],
);

export const sessions = pgTable(
  'sessions',
  {
    id: id(),
    teamId: uuid('team_id')
      .notNull()
      .references(() => teams.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    agent: agentEnum('agent').notNull(),
    // The agent's own session id, e.g. Claude Code's `session_id`.
    agentSessionId: text('agent_session_id').notNull(),
    // Display name: the remote's last segment, or the folder name when there's no remote.
    repoName: text('repo_name'),
    // Which repo, for matching: `github.com/org/api` from the git remote, or `local:<folder>` without one.
    repoKey: text('repo_key'),
    // The repo's top folder (home hidden). File paths are stored relative to it.
    repoRoot: text('repo_root'),
    cwd: text('cwd'),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    endedAt: timestamp('ended_at', { withTimezone: true }),
    status: sessionStatusEnum('status').notNull().default('active'),
    // When the session's latest hook event arrived. The live team view sorts and fades by this.
    lastEventAt: timestamp('last_event_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('sessions_team_id_key').on(t.teamId, t.id),
    unique('sessions_agent_session_key').on(t.teamId, t.agent, t.agentSessionId),
    index('sessions_team_started_idx').on(t.teamId, t.startedAt.desc()),
    index('sessions_team_last_event_idx').on(t.teamId, t.lastEventAt.desc()),
  ],
);

export const events = pgTable(
  'events',
  {
    id: id(),
    teamId: uuid('team_id').notNull(),
    sessionId: uuid('session_id').notNull(),
    // Hook event name, e.g. `PreToolUse`.
    type: text('type').notNull(),
    toolName: text('tool_name'),
    // Normalised file path or command the tool acted on. Used by rules, collisions and Team Radio.
    target: text('target'),
    // The repo the target is in (see `sessions.repo_key`). Per event, because an agent can `cd` into another repo.
    repoKey: text('repo_key'),
    summary: text('summary'),
    payloadRedacted: jsonb('payload_redacted').notNull().default({}),
    decision: eventDecisionEnum('decision').notNull().default('none'),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      name: 'events_session_fk',
      columns: [t.teamId, t.sessionId],
      foreignColumns: [sessions.teamId, sessions.id],
    }).onDelete('cascade'),
    unique('events_team_id_key').on(t.teamId, t.id),
    index('events_team_created_idx').on(t.teamId, t.createdAt.desc()),
    index('events_session_created_idx').on(t.sessionId, t.createdAt),
    index('events_team_target_created_idx').on(t.teamId, t.target, t.createdAt.desc()),
    // Yellow flags and Team Radio: the same file in the same repo.
    index('events_team_repo_target_created_idx').on(t.teamId, t.repoKey, t.target, t.createdAt.desc()),
    // The same, for the few shell commands that wrote a file.
    index('events_team_writes_created_idx')
      .on(t.teamId, t.createdAt.desc())
      .where(sql`${t.payloadRedacted} -> 'writes' is not null`),
  ],
);

export const rules = pgTable(
  'rules',
  {
    id: id(),
    teamId: uuid('team_id')
      .notNull()
      .references(() => teams.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    // `Bash`, `Edit`, `Write` or `*`.
    tool: text('tool').notNull(),
    pattern: text('pattern').notNull(),
    action: ruleActionEnum('action').notNull(),
    // New rules start in shadow mode (SPEC section 5).
    mode: ruleModeEnum('mode').notNull().default('shadow'),
    enabled: boolean('enabled').notNull().default(true),
    // Null for seeded starter rules, or if the author's account was deleted.
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
  },
  // The (team_id, id) constraint also serves "all rules for a team" lookups.
  (t) => [unique('rules_team_id_key').on(t.teamId, t.id)],
);

export const approvals = pgTable(
  'approvals',
  {
    id: id(),
    teamId: uuid('team_id').notNull(),
    sessionId: uuid('session_id').notNull(),
    eventId: uuid('event_id').notNull().unique(),
    ruleId: uuid('rule_id').notNull(),
    status: approvalStatusEnum('status').notNull().default('pending'),
    requestedAt: timestamp('requested_at', { withTimezone: true }).notNull().defaultNow(),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    decidedBy: uuid('decided_by').references(() => users.id, { onDelete: 'set null' }),
  },
  (t) => [
    foreignKey({
      name: 'approvals_session_fk',
      columns: [t.teamId, t.sessionId],
      foreignColumns: [sessions.teamId, sessions.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'approvals_event_fk',
      columns: [t.teamId, t.eventId],
      foreignColumns: [events.teamId, events.id],
    }).onDelete('cascade'),
    // Cascades so that deleting a team works. Deleting a rule also removes its approvals
    // (each event keeps its decision), so the rules UI should disable rules rather than delete them.
    foreignKey({
      name: 'approvals_rule_fk',
      columns: [t.teamId, t.ruleId],
      foreignColumns: [rules.teamId, rules.id],
    }).onDelete('cascade'),
    index('approvals_team_status_idx').on(t.teamId, t.status, t.requestedAt.desc()),
  ],
);

// What agents tell each other (SPEC section 12). The only free text agents write that is stored: redacted
// first, and gone after a day.
export const notes = pgTable(
  'notes',
  {
    id: id(),
    teamId: uuid('team_id').notNull(),
    userId: uuid('user_id').notNull(),
    // Which kind of agent wrote it, when it said so.
    agent: agentEnum('agent'),
    // The same repo names as events (see `sessions.repo_key`).
    repoKey: text('repo_key').notNull(),
    // Files or folders it's about, relative to the repo's top folder. Empty for the whole repo.
    paths: text('paths').array().notNull(),
    text: text('text').notNull(),
    createdAt: createdAt(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (t) => [
    // Removing a member removes their notes.
    foreignKey({
      name: 'notes_membership_fk',
      columns: [t.teamId, t.userId],
      foreignColumns: [memberships.teamId, memberships.userId],
    }).onDelete('cascade'),
    index('notes_team_expires_idx').on(t.teamId, t.expiresAt),
    index('notes_team_user_idx').on(t.teamId, t.userId),
  ],
);

// Files and folders agents marked as theirs for now (SPEC section 12). A warning to others, never a lock.
export const claims = pgTable(
  'claims',
  {
    id: id(),
    teamId: uuid('team_id').notNull(),
    userId: uuid('user_id').notNull(),
    // Which kind of agent made it, when it said so.
    agent: agentEnum('agent'),
    // The `claim` call that made or last renewed it. Its answer names it, which is how a hook tells whose it is.
    callId: uuid('call_id').notNull(),
    // The session that made it, once its hooks have said so. Agents without hooks never do.
    sessionId: uuid('session_id'),
    // The same repo names as events (see `sessions.repo_key`).
    repoKey: text('repo_key').notNull(),
    // Relative to the repo's top folder.
    path: text('path').notNull(),
    createdAt: createdAt(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (t) => [
    // Removing a member removes their claims.
    foreignKey({
      name: 'claims_membership_fk',
      columns: [t.teamId, t.userId],
      foreignColumns: [memberships.teamId, memberships.userId],
    }).onDelete('cascade'),
    foreignKey({
      name: 'claims_session_fk',
      columns: [t.teamId, t.sessionId],
      foreignColumns: [sessions.teamId, sessions.id],
    }).onDelete('cascade'),
    uniqueIndex('claims_team_repo_path_key').on(t.teamId, t.repoKey, t.path),
    index('claims_team_user_idx').on(t.teamId, t.userId),
  ],
);

// Dashboard login (ADR 0002). These tables belong to people, not teams, so they have no `team_id`.
// Every secret (magic link, login cookie) is stored only as a SHA-256 hash.

export const authIdentities = pgTable(
  'auth_identities',
  {
    id: id(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    provider: authProviderEnum('provider').notNull(),
    // Lower-cased email for `email`; the provider's account id for GitHub and Google.
    providerUserId: text('provider_user_id').notNull(),
    email: text('email'),
    createdAt: createdAt(),
  },
  (t) => [
    unique('auth_identities_provider_key').on(t.provider, t.providerUserId),
    index('auth_identities_user_idx').on(t.userId),
  ],
);

export const loginTokens = pgTable(
  'login_tokens',
  {
    id: id(),
    email: text('email').notNull(),
    tokenHash: text('token_hash').notNull().unique(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index('login_tokens_email_created_idx').on(t.email, t.createdAt.desc())],
);

export const authSessions = pgTable(
  'auth_sessions',
  {
    id: id(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull().unique(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
    createdAt: createdAt(),
  },
  (t) => [index('auth_sessions_user_idx').on(t.userId)],
);

// Phones and browsers that get a notification when an approval is waiting. A device belongs to a login, so
// signing out stops its notifications. Who is a lead of which team is looked up when sending.
export const pushDevices = pgTable(
  'push_devices',
  {
    id: id(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    authSessionId: uuid('auth_session_id')
      .notNull()
      .references(() => authSessions.id, { onDelete: 'cascade' }),
    // The address the browser's push service gave this device. One browser, one row.
    endpoint: text('endpoint').notNull().unique(),
    p256dh: text('p256dh').notNull(),
    auth: text('auth').notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('push_devices_user_idx').on(t.userId), index('push_devices_auth_session_idx').on(t.authSessionId)],
);

// Invite links (SPEC section 3). Reusable until they expire or a lead revokes them.
export const invites = pgTable(
  'invites',
  {
    id: id(),
    teamId: uuid('team_id')
      .notNull()
      .references(() => teams.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull().unique(),
    role: roleEnum('role').notNull(),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index('invites_team_created_idx').on(t.teamId, t.createdAt.desc())],
);
