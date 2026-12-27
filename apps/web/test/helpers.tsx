import type {
  AgentSession,
  Approval,
  Claim,
  DevToken,
  Invite,
  LiveEvent,
  Member,
  Note,
  MeResponse,
  MyTeam,
  Role,
  RuleWithStats,
  YellowFlag,
} from '@race-control/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import { StrictMode } from 'react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { vi } from 'vitest';
import { ThemeProvider } from '../src/lib/theme.tsx';
import { routes } from '../src/routes.tsx';

export const TEAM = { id: '11111111-1111-4111-8111-111111111111', name: 'BuildFlow', role: 'lead' as const };
export const USER = { id: '22222222-2222-4222-8222-222222222222', email: 'lead@example.test', name: null };
export const TEAMMATE = { id: '33333333-3333-4333-8333-333333333333', email: 'dev@example.test', name: 'Nimal' };
/** A valid invite token for "Pit Crew", a team the user isn't in yet. */
export const INVITE_TOKEN = 'pit-crew-invite';
export const PIT_CREW = { id: '44444444-4444-4444-8444-444444444444', name: 'Pit Crew' };

type Reply = { status: number; body?: unknown } | 'network-error';
type Handler = (body: unknown, params: string[]) => Reply;

const ok = (body?: unknown): Reply => ({ status: body === undefined ? 204 : 200, body });
const fail = (status: number, error: string): Reply => ({ status, body: { error } });
const JOINED = '2026-10-01T09:00:00.000Z';
let nextId = 0;
const newId = () => `55555555-5555-4555-8555-${String(++nextId).padStart(12, '0')}`;

/**
 * A fake Race Control server behind `fetch`, with the same rules as the real one: sign-in, teams,
 * members (a team always keeps a lead) and invites. Signed out by default. Override any route with `on`.
 */
export function fakeServer(options: { signedIn?: boolean; teams?: MeResponse['teams']; role?: Role } = {}) {
  const myTeams: MyTeam[] = options.teams ?? [{ ...TEAM, role: options.role ?? 'lead' }];
  const state = {
    signedIn: options.signedIn ?? false,
    teams: myTeams,
    members: new Map<string, Member[]>(
      myTeams.map((t) => [
        t.id,
        [
          { userId: USER.id, email: USER.email, name: USER.name, role: t.role, joinedAt: JOINED },
          { userId: TEAMMATE.id, email: TEAMMATE.email, name: TEAMMATE.name, role: t.role === 'lead' ? 'developer' : 'lead', joinedAt: JOINED },
        ],
      ]),
    ),
    invites: new Map<string, Invite[]>(),
    tokens: new Map<string, DevToken[]>(),
    sessions: new Map<string, AgentSession[]>(),
    flags: new Map<string, YellowFlag[]>(),
    events: new Map<string, LiveEvent[]>(),
    rules: new Map<string, RuleWithStats[]>(),
    approvals: new Map<string, Approval[]>(),
    notes: new Map<string, Note[]>(),
    claims: new Map<string, Claim[]>(),
    notesEnabled: true,
  };
  const calls: Array<{ method: string; path: string; body: unknown }> = [];
  const members = (teamId: string) => state.members.get(teamId) ?? [];
  const isLastLead = (teamId: string, userId: string) => {
    const leads = members(teamId).filter((m) => m.role === 'lead');
    return leads.length === 1 && leads[0]?.userId === userId;
  };
  const inviteFor = (token: unknown) =>
    token === INVITE_TOKEN ? { team: PIT_CREW, role: 'developer' as const, expiresAt: '2026-11-05T09:00:00.000Z' } : null;

  const routes: Array<[string, RegExp, Handler]> = [
    ['GET', /^\/me$/, () => (state.signedIn ? ok({ user: USER, teams: state.teams }) : fail(401, 'unauthorized'))],
    ['POST', /^\/auth\/magic-link$/, () => ({ status: 202, body: { ok: true } })],
    ['GET', /^\/auth\/providers$/, () => ok({ providers: [] })],
    [
      'POST',
      /^\/auth\/verify$/,
      (body) => {
        if ((body as { token?: string }).token !== 'good-token') return fail(400, 'invalid_or_expired_link');
        state.signedIn = true;
        return ok({ user: USER });
      },
    ],
    [
      'POST',
      /^\/auth\/logout$/,
      () => {
        state.signedIn = false;
        return ok();
      },
    ],
    [
      'POST',
      /^\/teams$/,
      (body) => {
        const team = { id: newId(), name: (body as { name: string }).name.trim(), role: 'lead' as const };
        state.teams.push(team);
        state.members.set(team.id, [{ userId: USER.id, email: USER.email, name: null, role: 'lead', joinedAt: JOINED }]);
        return { status: 201, body: team };
      },
    ],
    ['GET', /^\/teams\/([^/]+)\/members$/, (_, [teamId]) => ok(members(teamId!))],
    [
      'PATCH',
      /^\/teams\/([^/]+)\/members\/([^/]+)$/,
      (body, [teamId, userId]) => {
        const role = (body as { role: Role }).role;
        if (role !== 'lead' && isLastLead(teamId!, userId!)) return fail(409, 'last_lead');
        const member = members(teamId!).find((m) => m.userId === userId);
        if (!member) return fail(404, 'not_found');
        member.role = role;
        if (userId === USER.id) state.teams = state.teams.map((t) => (t.id === teamId ? { ...t, role } : t));
        return ok();
      },
    ],
    [
      'DELETE',
      /^\/teams\/([^/]+)\/members\/([^/]+)$/,
      (_, [teamId, userId]) => {
        if (isLastLead(teamId!, userId!)) return fail(409, 'last_lead');
        state.members.set(teamId!, members(teamId!).filter((m) => m.userId !== userId));
        if (userId === USER.id) state.teams = state.teams.filter((t) => t.id !== teamId);
        return ok();
      },
    ],
    ['GET', /^\/teams\/([^/]+)\/invites$/, (_, [teamId]) => ok(state.invites.get(teamId!) ?? [])],
    [
      'POST',
      /^\/teams\/([^/]+)\/invites$/,
      (body, [teamId]) => {
        const invite = {
          id: newId(),
          role: (body as { role: Role }).role,
          createdAt: '2026-10-29T09:00:00.000Z',
          expiresAt: '2026-11-05T09:00:00.000Z',
        };
        state.invites.set(teamId!, [invite, ...(state.invites.get(teamId!) ?? [])]);
        return { status: 201, body: { ...invite, url: `http://web.test/invite#token=new-${invite.id}` } };
      },
    ],
    [
      'DELETE',
      /^\/teams\/([^/]+)\/invites\/([^/]+)$/,
      (_, [teamId, inviteId]) => {
        state.invites.set(teamId!, (state.invites.get(teamId!) ?? []).filter((i) => i.id !== inviteId));
        return ok();
      },
    ],
    ['GET', /^\/teams\/([^/]+)\/sessions$/, (_, [teamId]) => ok(state.sessions.get(teamId!) ?? [])],
    ['GET', /^\/teams\/([^/]+)\/events$/, (_, [teamId]) => ok(state.events.get(teamId!) ?? [])],
    ['GET', /^\/teams\/([^/]+)\/flags$/, (_, [teamId]) => ok(state.flags.get(teamId!) ?? [])],
    [
      'GET',
      /^\/teams\/([^/]+)\/sessions\/([^/]+)$/,
      (_, [teamId, sessionId]) => {
        const session = (state.sessions.get(teamId!) ?? []).find((s) => s.id === sessionId);
        if (!session) return fail(404, 'not_found');
        const events = (state.events.get(teamId!) ?? []).filter((e) => e.sessionId === sessionId);
        return ok({ session, events: events.map((e) => ({ detail: null, radio: null, ...e })), truncated: false });
      },
    ],
    ['GET', /^\/teams\/([^/]+)\/rules$/, (_, [teamId]) => ok(state.rules.get(teamId!) ?? [])],
    [
      'POST',
      /^\/teams\/([^/]+)\/rules$/,
      (body, [teamId]) => {
        const created = { ...(body as Omit<RuleWithStats, 'id'>), id: newId(), mode: 'shadow' as const, enabled: true, createdAt: new Date().toISOString() };
        state.rules.set(teamId!, [...(state.rules.get(teamId!) ?? []), { ...created, matches: [0, 0, 0, 0, 0, 0, 0] }]);
        return { status: 201, body: created };
      },
    ],
    [
      'PATCH',
      /^\/teams\/([^/]+)\/rules\/([^/]+)$/,
      (body, [teamId, ruleId]) => {
        const rules = state.rules.get(teamId!) ?? [];
        const rule = rules.find((r) => r.id === ruleId);
        if (!rule) return fail(404, 'not_found');
        Object.assign(rule, body);
        return ok({ ...rule, matches: undefined });
      },
    ],
    ['POST', /^\/teams\/([^/]+)\/rules\/test$/, () => ok({ decision: 'none', ruleId: null, shadowIds: [] })],
    ['POST', /^\/teams\/([^/]+)\/rules\/preview$/, () => ok({ count: 0, examples: [] })],
    ['GET', /^\/teams\/([^/]+)\/approvals$/, (_, [teamId]) => ok(state.approvals.get(teamId!) ?? [])],
    [
      'GET',
      /^\/teams\/([^/]+)\/approvals\/([^/]+)$/,
      (_, [teamId, approvalId]) => {
        const approval = (state.approvals.get(teamId!) ?? []).find((a) => a.id === approvalId);
        return approval ? ok(approval) : fail(404, 'not_found');
      },
    ],
    [
      'POST',
      /^\/teams\/([^/]+)\/approvals\/([^/]+)\/decision$/,
      (body, [teamId, approvalId]) => {
        if (state.teams.find((t) => t.id === teamId)?.role !== 'lead') return fail(403, 'forbidden');
        const approval = (state.approvals.get(teamId!) ?? []).find((a) => a.id === approvalId);
        if (!approval) return fail(404, 'not_found');
        if (approval.status !== 'pending') return fail(409, 'already_decided');
        const { decision, alwaysAllow } = body as { decision: string; alwaysAllow?: boolean };
        Object.assign(approval, {
          status: decision === 'approve' ? 'approved' : 'denied',
          decidedAt: new Date().toISOString(),
          decidedBy: { userId: USER.id, name: 'lead' },
        });
        const allowRule =
          decision === 'approve' && alwaysAllow ? { id: '77777777-7777-4777-8777-777777777777', name: `Allow: ${approval.target}` } : null;
        return ok({ approval, allowRule });
      },
    ],
    [
      'GET',
      /^\/teams\/([^/]+)\/notes$/,
      (_, [teamId]) =>
        ok({
          enabled: state.notesEnabled,
          notes: state.notesEnabled ? (state.notes.get(teamId!) ?? []) : [],
          claims: state.notesEnabled ? (state.claims.get(teamId!) ?? []) : [],
        }),
    ],
    [
      'PATCH',
      /^\/teams\/([^/]+)\/notes$/,
      (body) => {
        state.notesEnabled = (body as { enabled: boolean }).enabled;
        return ok();
      },
    ],
    [
      'DELETE',
      /^\/teams\/([^/]+)\/notes\/([^/]+)$/,
      (_, [teamId, noteId]) => {
        state.notes.set(teamId!, (state.notes.get(teamId!) ?? []).filter((n) => n.id !== noteId));
        return ok();
      },
    ],
    [
      'DELETE',
      /^\/teams\/([^/]+)\/claims\/([^/]+)$/,
      (_, [teamId, claimId]) => {
        state.claims.set(teamId!, (state.claims.get(teamId!) ?? []).filter((c) => c.id !== claimId));
        return ok();
      },
    ],
    ['GET', /^\/setup\/hooks$/, () => ok({ hooksUrl: 'http://api.test/hooks', mcpUrl: 'http://api.test/mcp' })],
    ['GET', /^\/teams\/([^/]+)\/tokens$/, (_, [teamId]) => ok(state.tokens.get(teamId!) ?? [])],
    [
      'POST',
      /^\/teams\/([^/]+)\/tokens$/,
      (body, [teamId]) => {
        const mine = (state.tokens.get(teamId!) ?? []).filter((t) => t.userId === USER.id);
        if (mine.length >= 10) return fail(409, 'too_many_tokens');
        const token: DevToken = {
          id: newId(),
          label: (body as { label: string }).label.trim(),
          userId: USER.id,
          userEmail: USER.email,
          createdAt: new Date().toISOString(),
          lastUsedAt: null,
        };
        state.tokens.set(teamId!, [token, ...(state.tokens.get(teamId!) ?? [])]);
        return { status: 201, body: { ...token, token: `rc_${'x'.repeat(40)}${token.id.slice(-3)}` } };
      },
    ],
    [
      'DELETE',
      /^\/teams\/([^/]+)\/tokens\/([^/]+)$/,
      (_, [teamId, tokenId]) => {
        state.tokens.set(teamId!, (state.tokens.get(teamId!) ?? []).filter((t) => t.id !== tokenId));
        return ok();
      },
    ],
    [
      'POST',
      /^\/invites\/preview$/,
      (body) => {
        const invite = inviteFor((body as { token?: string }).token);
        if (!invite) return fail(400, 'invalid_or_expired_invite');
        return ok({ teamName: invite.team.name, role: invite.role, expiresAt: invite.expiresAt });
      },
    ],
    [
      'POST',
      /^\/invites\/accept$/,
      (body) => {
        if (!state.signedIn) return fail(401, 'unauthorized');
        const invite = inviteFor((body as { token?: string }).token);
        if (!invite) return fail(400, 'invalid_or_expired_invite');
        const existing = state.teams.find((t) => t.id === invite.team.id);
        const team = existing ?? { ...invite.team, role: invite.role };
        if (!existing) state.teams.push(team);
        return ok(team);
      },
    ],
  ];
  const overrides = new Map<string, Handler>();

  vi.stubGlobal('fetch', (url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET';
    const path = url.replace(/^\/api/, '');
    const body: unknown = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
    calls.push({ method, path, body });

    let reply: Reply = fail(404, 'not_found');
    const override = overrides.get(`${method} ${path}`);
    if (override) {
      reply = override(body, []);
    } else {
      for (const [m, pattern, handler] of routes) {
        const match = m === method ? pattern.exec(path) : null;
        if (match) {
          reply = handler(body, match.slice(1));
          break;
        }
      }
    }
    if (reply === 'network-error') return Promise.reject(new TypeError('Failed to fetch'));
    return Promise.resolve(new Response(reply.body === undefined ? null : JSON.stringify(reply.body), { status: reply.status }));
  });

  return {
    state,
    calls,
    on: (route: string, handler: Handler) => overrides.set(route, handler),
    callsTo: (route: string) => calls.filter((c) => `${c.method} ${c.path}` === route),
  };
}

/** Renders the whole app at `path`, in StrictMode like `main.tsx`. */
export function renderApp(path: string) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  const view = render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <ThemeProvider>
          <RouterProvider router={router} />
        </ThemeProvider>
      </QueryClientProvider>
    </StrictMode>,
  );
  return { ...view, router, queryClient };
}

/** An agent session as the server lists it. */
export function agentSession(overrides: Partial<AgentSession> = {}): AgentSession {
  return {
    id: newId(),
    userId: USER.id,
    userEmail: USER.email,
    userName: null,
    agent: 'claude_code',
    repoName: 'buildflow-api',
    status: 'active',
    startedAt: new Date().toISOString(),
    lastEventAt: new Date().toISOString(),
    endedAt: null,
    lastAction: 'edit src/app.ts',
    toolCalls: 0,
    ...overrides,
  };
}

/** A recorded event as the server lists it. */
export function liveEvent(overrides: Partial<LiveEvent> = {}): LiveEvent {
  return {
    id: newId(),
    sessionId: newId(),
    type: 'PreToolUse',
    toolName: 'Read',
    target: 'src/app.ts',
    summary: 'read src/app.ts',
    decision: 'none',
    createdAt: new Date().toISOString(),
    ...overrides,
  };
}

/** A yellow flag on `target` for these sessions, most recent first, flying for another 20 minutes. */
export function yellowFlag(sessions: AgentSession[], target = 'src/auth/session.ts'): YellowFlag {
  const repoName = sessions[0]?.repoName ?? 'buildflow-api';
  return {
    id: `${repoName}:${target}`,
    repoName,
    target,
    drivers: sessions.map((s) => ({
      sessionId: s.id,
      userId: s.userId,
      userEmail: s.userEmail,
      userName: s.userName,
      agent: s.agent,
      lastAt: s.lastEventAt,
    })),
    expiresAt: new Date(Date.now() + 20 * 60_000).toISOString(),
  };
}

/** Amaya's agent waiting to write a migration, with 3 minutes 59 seconds left. */
export function approval(overrides: Partial<Approval> = {}): Approval {
  const requestedAt = Date.now() - 1000;
  return {
    id: newId(),
    sessionId: newId(),
    eventId: newId(),
    status: 'pending',
    ruleId: newId(),
    ruleName: 'Migrations need a lead',
    userId: TEAMMATE.id,
    userEmail: 'amaya@example.test',
    userName: 'Amaya',
    agent: 'claude_code',
    repoName: 'buildflow-api',
    toolName: 'Write',
    target: 'db/migrations/0042_users.sql',
    summary: 'write db/migrations/0042_users.sql',
    files: [],
    requestedAt: new Date(requestedAt).toISOString(),
    expiresAt: new Date(requestedAt + 4 * 60_000).toISOString(),
    decidedAt: null,
    decidedBy: null,
    ...overrides,
  };
}

/** A note Nimal's agent left 4 minutes ago. */
export function note(overrides: Partial<Note> = {}): Note {
  const createdAt = Date.now() - 4 * 60_000;
  return {
    id: newId(),
    userId: TEAMMATE.id,
    userEmail: TEAMMATE.email,
    userName: TEAMMATE.name,
    agent: 'codex',
    repoName: 'buildflow-api',
    paths: ['src/auth'],
    text: 'Moving login to sessions.',
    createdAt: new Date(createdAt).toISOString(),
    expiresAt: new Date(createdAt + 24 * 60 * 60_000).toISOString(),
    ...overrides,
  };
}

/** Nimal's agent claimed a folder and has 1 h 42 min left. */
export function claim(overrides: Partial<Claim> = {}): Claim {
  return {
    id: newId(),
    userId: TEAMMATE.id,
    userEmail: TEAMMATE.email,
    userName: TEAMMATE.name,
    agent: 'codex',
    repoName: 'buildflow-api',
    path: 'src/auth',
    createdAt: new Date(Date.now() - 18 * 60_000).toISOString(),
    expiresAt: new Date(Date.now() + 102 * 60_000).toISOString(),
    ...overrides,
  };
}

/** A rule as the Rules page lists it. */
export function rule(overrides: Partial<RuleWithStats> = {}): RuleWithStats {
  return {
    id: newId(),
    name: 'Never touch .env files',
    tool: 'Edit|MultiEdit|Write|NotebookEdit',
    pattern: '**/.env*',
    action: 'block',
    mode: 'shadow',
    enabled: true,
    createdAt: new Date().toISOString(),
    matches: [0, 1, 0, 0, 2, 0, 1],
    ...overrides,
  };
}
