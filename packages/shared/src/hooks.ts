import { z } from 'zod';
import { agentSchema, type Agent } from './enums.ts';

// Claude Code HTTP hook payloads (https://code.claude.com/docs/en/hooks, checked 2026-10-29).
// Lenient on purpose: unknown fields are allowed, because Claude Code adds fields between versions.

/** The hook events Race Control records. Others are accepted and ignored. */
export const INGESTED_HOOK_EVENTS = [
  'SessionStart',
  'CwdChanged',
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
  'Stop',
  'SessionEnd',
] as const;
export type IngestedHookEvent = (typeof INGESTED_HOOK_EVENTS)[number];

export function isIngestedHookEvent(name: string): name is IngestedHookEvent {
  return (INGESTED_HOOK_EVENTS as readonly string[]).includes(name);
}

const common = {
  session_id: z.string().min(1).max(200),
  hook_event_name: z.string().min(1).max(100),
  cwd: z.string().max(4096).optional(),
  permission_mode: z.string().max(50).optional(),
  /** Set when the hook fires inside a subagent. */
  agent_id: z.string().max(200).optional(),
  agent_type: z.string().max(200).optional(),
};

const toolCall = {
  tool_name: z.string().min(1).max(200),
  tool_input: z.record(z.string(), z.unknown()).default({}),
  tool_use_id: z.string().max(200).optional(),
};

export const hookPayloadSchemas = {
  SessionStart: z.looseObject({ ...common, source: z.string().max(50).optional(), model: z.string().max(200).optional() }),
  // Only updates which repo the session is in; not shown as a step.
  CwdChanged: z.looseObject({ ...common, old_cwd: z.string().max(4096).optional(), new_cwd: z.string().max(4096).optional() }),
  PreToolUse: z.looseObject({ ...common, ...toolCall }),
  // `tool_response` holds the tool's output, which is never stored. See `bashChangesSchema`.
  PostToolUse: z.looseObject({ ...common, ...toolCall, tool_response: z.unknown().optional() }),
  PostToolUseFailure: z.looseObject({
    ...common,
    ...toolCall,
    error: z.string().optional(),
    is_interrupt: z.boolean().optional(),
    duration_ms: z.number().optional(),
  }),
  Stop: z.looseObject({ ...common, stop_hook_active: z.boolean().optional() }),
  SessionEnd: z.looseObject({ ...common, reason: z.string().max(100).optional() }),
} satisfies Record<IngestedHookEvent, z.ZodType>;

/**
 * The files a finished Bash command changed, when Claude Code recorded them (`tool_response.bashEditDiff`,
 * v2.1.269+, public beta, best effort). Its diffs hold file contents, so only the paths are ever read.
 */
export const bashChangesSchema = z.object({
  bashEditDiff: z.object({
    changedFiles: z.array(z.string().max(4096)).max(1000).default([]),
    /** Incomplete, a Git command that moved the working tree, or mixed up with another command's changes. */
    unavailable: z.boolean().optional(),
    skipped: z.boolean().optional(),
    shared: z.boolean().optional(),
  }),
});

export type HookPayload<E extends IngestedHookEvent> = z.infer<(typeof hookPayloadSchemas)[E]>;

/**
 * Sent by the session hook (SessionStart and CwdChanged), which asks git where the repo is: its top folder
 * and its remote, with any credentials removed on the developer's machine. Empty when it isn't a git repo.
 */
export const REPO_ROOT_HEADER = 'x-race-control-repo-root';
export const REPO_REMOTE_HEADER = 'x-race-control-repo-remote';

export const repoHeadersSchema = z.object({
  [REPO_ROOT_HEADER]: z.string().max(4096).optional().catch(undefined),
  [REPO_REMOTE_HEADER]: z.string().max(2000).optional().catch(undefined),
});

/**
 * Which agent app is sending the event. Claude Code's settings don't send it, so without one it's Claude
 * Code. Session ids are only unique within one app.
 */
export const AGENT_HEADER = 'x-race-control-agent';
export const agentHeaderSchema = agentSchema.default('claude_code');

/** The environment variable that holds a developer's token on their machine. */
export const TOKEN_ENV_VAR = 'RACE_CONTROL_TOKEN';

/** Single-quotes a value for `sh`. */
const shellQuote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

/**
 * What a hook command says when Race Control gave no usable answer and the developer chose Block. Also the
 * reason Codex and OpenCode show.
 */
export const BLOCKED_REASON =
  'Race Control could not check this call, so it was blocked. Either Race Control is down, or RACE_CONTROL_TOKEN is missing or revoked. Tell the user.';

/**
 * Writes the hook's JSON (its standard input) as an envelope (`envelope.ts`): `base64` makes it one line of
 * plain characters, and `tr` removes the line breaks that Linux's `base64` adds and macOS's doesn't. It
 * streams, so a large tool result never passes through an argument or a variable.
 */
const ENCODED_BODY = `{ printf '{"encoding":"base64","data":"'; base64 | tr -d '\\n\\r'; printf '"}'; }`;

/** The `curl` that posts the encoded body. `output` decides what happens to the answer. */
function encodedPost(url: string, seconds: number, output: string, headers: string[] = []): string {
  return [
    `${ENCODED_BODY} | curl -s -m ${seconds} ${output} -X POST`,
    `-H "Authorization: Bearer $${TOKEN_ENV_VAR}"`,
    "-H 'Content-Type: application/json'",
    ...headers,
    `--data-binary @- ${/^[\w:/.-]+$/.test(url) ? url : shellQuote(url)}`,
  ].join(' ');
}

const agentHeaders = (agent?: Agent) => (agent ? [`-H '${AGENT_HEADER}: ${agent}'`] : []);

/** Records an event. The answer is discarded and it always exits 0, so it can't get in the agent's way. */
export function recordHookCommand(url: string, seconds: number, agent?: Agent): string {
  return `${encodedPost(url, seconds, '-o /dev/null', agentHeaders(agent))} >/dev/null 2>&1; exit 0`;
}

/**
 * Asks Race Control about a tool call and prints its answer, but only a complete one with status 200 (curl
 * adds the status after the body). Anything else lets the call go ahead, or with `failClosed` blocks it
 * (exit 2, with the reason on stderr).
 */
export function decisionHookCommand(url: string, options: { failClosed?: boolean; agent?: Agent } = {}): string {
  // The server gives up on an approval after 4 minutes, curl after 290 s, and the agent after 300 s. The
  // order matters: the agent lets the call go ahead when the hook itself times out.
  const ask = encodedPost(url, 290, '--connect-timeout 5 -w "%{http_code}"', agentHeaders(options.agent));
  const otherwise = options.failClosed ? `echo "${BLOCKED_REASON}" >&2; exit 2` : 'exit 0';
  return `if o=$(${ask} 2>/dev/null) && [ "\${o%200}" != "$o" ]; then printf %s "\${o%200}"; else ${otherwise}; fi`;
}

/**
 * How long the session hook waits for an answer. Losing this event also loses which repo the session is in,
 * so it gets longer than the others, but the developer waits for it before the first prompt.
 */
const SESSION_SECONDS = 12;
/** The agent's own limit: room for git, and for curl to give up first and print the warning. */
const SESSION_TIMEOUT = 15;

/** What the session hook tells the developer (Claude Code shows `systemMessage` to them, not to the model). */
export const TOKEN_MISSING_WARNING =
  'Race Control is NOT watching this session: RACE_CONTROL_TOKEN is not set. Add it to the env block of ~/.claude/settings.json (see the Connect panel), then restart Claude Code.';
export const TOKEN_REFUSED_WARNING =
  'Race Control is NOT watching this session: it refused the token in RACE_CONTROL_TOKEN (revoked or mistyped). Make a new token, put it in the env block of ~/.claude/settings.json, then restart Claude Code.';
export const UNREACHABLE_WARNING =
  'Race Control is NOT watching this session: it could not be reached or gave an unexpected answer (status STATUS). Check the address in your hooks and that Race Control is up.';
/** Too slow is not the same as down: a free Render service takes about a minute to wake up. */
export const TOO_SLOW_WARNING =
  `Race Control did not answer within ${SESSION_SECONDS} seconds, so it may not be watching this session yet. It may be waking up: wait a minute, then start a new session.`;

/**
 * The session hook's command: asks git for the repo's top folder and remote (`upstream` first, so forks
 * match the team's repo), removes any `user:token@` from the remote, and posts the hook's JSON to Race
 * Control with both as headers. Output is discarded (SessionStart output would reach Claude) and it always
 * exits 0, so it can never get in the agent's way. Runs in the agent's current folder. `agent` is only
 * needed for apps other than Claude Code.
 *
 * With `warn` (Claude Code's SessionStart), a missing or refused token, or a Race Control that can't be
 * reached or is too slow (curl's exit code 28), prints a JSON `systemMessage`: a warning that Claude Code shows to the developer. Nothing else
 * is ever printed, so it is not added to the model's context.
 */
export function sessionHookCommand(url: string, agent?: Agent, options: { warn?: boolean } = {}): string {
  const repo = [
    'r=$(git rev-parse --show-toplevel 2>/dev/null)',
    'u=$(git remote get-url upstream 2>/dev/null || git remote get-url origin 2>/dev/null)',
    `u=$(printf '%s' "$u" | sed -E 's#://[^/@]*@#://#')`,
  ];
  const headers = [...agentHeaders(agent), `-H "${REPO_ROOT_HEADER}: $r"`, `-H "${REPO_REMOTE_HEADER}: $u"`];
  if (!options.warn) return [...repo, `${encodedPost(url, SESSION_SECONDS, '-o /dev/null', headers)} >/dev/null 2>&1`, 'exit 0'].join('; ');

  const say = (message: string) => `printf '{"systemMessage":"%s"}' ${shellQuote(message)}`;
  const sayStatus = `printf '{"systemMessage":"%s"}' "${UNREACHABLE_WARNING.replace('STATUS', '$c')}"`;
  return [
    ...repo,
    `if [ -z "$${TOKEN_ENV_VAR}" ]; then ${say(TOKEN_MISSING_WARNING)}; exit 0; fi`,
    `c=$(${encodedPost(url, SESSION_SECONDS, '-o /dev/null -w "%{http_code}"', headers)} 2>/dev/null)`,
    `if [ $? = 28 ]; then ${say(TOO_SLOW_WARNING)}; exit 0; fi`,
    `case "$c" in 200) ;; 401) ${say(TOKEN_REFUSED_WARNING)};; *) ${sayStatus};; esac`,
    'exit 0',
  ].join('; ');
}

/**
 * The `hooks` block of `.claude/settings.json` that sends a developer's agent activity to Race Control
 * (SPEC section 4). The token is read from the environment, never written into the file, so the file
 * can be committed and shared by the whole team.
 *
 * Every hook is a command, because Render's edge refuses some requests with shell commands in a plain JSON
 * body, and only a command can encode it (see `envelope.ts`).
 *
 * By default a tool call goes ahead when Race Control can't be reached (fail-open). `failClosed` blocks it
 * instead, on `PreToolUse` only: a connection failure, a timeout or any answer other than a complete 200,
 * including a missing or revoked token, then stops every tool call.
 */
export function buildHookSettings(hooksUrl: string, options: { failClosed?: boolean } = {}) {
  const base = hooksUrl.replace(/\/+$/, '');
  const command = (command: string, timeout: number) => ({ type: 'command' as const, command, timeout });
  // SessionEnd hooks are given 1.5 s unless they ask for more.
  const record = (event: IngestedHookEvent, seconds: number, timeout: number) =>
    command(recordHookCommand(`${base}/${event}`, seconds), timeout);
  const toolHooks = (event: 'PostToolUse' | 'PostToolUseFailure') => [{ matcher: '*', hooks: [record(event, 5, 10)] }];
  return {
    hooks: {
      SessionStart: [{ hooks: [command(sessionHookCommand(`${base}/SessionStart`, undefined, { warn: true }), SESSION_TIMEOUT)] }],
      CwdChanged: [{ hooks: [command(sessionHookCommand(`${base}/CwdChanged`), SESSION_TIMEOUT)] }],
      // 300 s leaves room for a lead to answer an approval, which Race Control gives up on after 4 minutes.
      PreToolUse: [
        {
          matcher: '*',
          hooks: [
            {
              ...command(decisionHookCommand(`${base}/PreToolUse`, { failClosed: options.failClosed }), 300),
              // The command blocks by itself (exit 2); this covers it never finishing or not starting at all.
              ...(options.failClosed && { onFailure: 'block' as const }),
            },
          ],
        },
      ],
      PostToolUse: toolHooks('PostToolUse'),
      PostToolUseFailure: toolHooks('PostToolUseFailure'),
      Stop: [{ hooks: [record('Stop', 5, 10)] }],
      SessionEnd: [{ hooks: [record('SessionEnd', 2, 3)] }],
    },
  };
}

/** What Codex shows its agent when a call is blocked because Race Control gave no usable answer. */
export const CODEX_BLOCKED_REASON = BLOCKED_REASON;

/**
 * Codex runs a hook in the developer's own shell, which may not be a POSIX one (fish). A command it can't
 * parse would let the call through, so `sh` always runs it.
 */
const inSh = (script: string) => `sh -c ${shellQuote(script)}`;

/**
 * Codex's `.codex/hooks.json` (https://learn.chatgpt.com/docs/hooks, checked 2026-12-31). Codex has no HTTP
 * hooks, so curl sends them. Like Claude Code's settings it only names the token's environment variable, so
 * it can be committed. Each developer approves the hooks once with `/hooks`, and again whenever a command
 * here changes: until then Codex skips them silently. So don't change these commands without a good reason.
 *
 * With `failClosed`, a tool call is blocked when Race Control can't be reached or doesn't accept the token.
 */
export function buildCodexHookSettings(hooksUrl: string, options: { failClosed?: boolean } = {}) {
  const base = hooksUrl.replace(/\/+$/, '');
  const hook = (command: string, timeout: number) => [{ hooks: [{ type: 'command' as const, command, timeout }] }];
  return {
    hooks: {
      SessionStart: hook(inSh(sessionHookCommand(`${base}/SessionStart`, 'codex')), SESSION_TIMEOUT),
      PreToolUse: hook(inSh(decisionHookCommand(`${base}/PreToolUse`, { failClosed: options.failClosed, agent: 'codex' })), 300),
      PostToolUse: hook(inSh(recordHookCommand(`${base}/PostToolUse`, 5, 'codex')), 10),
      Stop: hook(inSh(recordHookCommand(`${base}/Stop`, 5, 'codex')), 10),
      // Codex allows at most 3 seconds here.
      SessionEnd: hook(inSh(recordHookCommand(`${base}/SessionEnd`, 2, 'codex')), 3),
    },
  };
}
