import {
  buildClaudeMcpSettings,
  buildCodexHookSettings,
  buildCodexMcpSettings,
  buildHookSettings,
  buildOpenCodeMcpSettings,
  buildOpenCodePlugin,
  MCP_AGENT_NOTE,
  TOKEN_ENV_VAR,
  type Agent,
} from '@race-control/shared';
import { Check } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { CopyButton } from '@/components/copy-button';
import { Panel } from '@/components/panel';
import { useHookSetup, useSessions } from '@/lib/sessions';
import { timeAgo } from '@/lib/time';
import { useTokens } from '@/lib/tokens';
import { cn } from '@/lib/utils';

const LOCATIONS = {
  project: {
    label: 'This project',
    file: '.claude/settings.json',
    note: 'In the project folder. Commit it and everyone on the team gets the hooks; each person uses their own token.',
  },
  user: {
    label: 'All my projects',
    file: '~/.claude/settings.json',
    note: 'In your home folder. Every project you open sends activity, under your token.',
  },
} as const;

/** A small two- or three-way switch, like the tabs on a pit board. */
function Choice<K extends string>({ label, options, value, onChange }: { label: string; options: Record<K, string>; value: K; onChange: (key: K) => void }) {
  return (
    <div role="radiogroup" aria-label={label} className="flex w-fit rounded-xl border border-glass-line p-1">
      {(Object.keys(options) as K[]).map((key) => (
        <button
          key={key}
          type="button"
          role="radio"
          aria-checked={value === key}
          onClick={() => onChange(key)}
          className={cn('h-8 rounded-lg px-3 text-sm text-muted-foreground', value === key && 'bg-white/10 text-foreground')}
        >
          {options[key]}
        </button>
      ))}
    </div>
  );
}

const LOCATION_LABELS = { project: LOCATIONS.project.label, user: LOCATIONS.user.label };
const DOWN_LABELS = { open: 'Carry on', closed: 'Block' };

/** What differs between the agent apps: which files the settings go in, and what to know about each. */
const APPS = {
  claude_code: {
    name: 'Claude Code',
    hooksTitle: "Add Race Control's hooks",
    needs: 'macOS, Linux, WSL or Git Bash',
    blockNote: 'Needs Claude Code 2.1.295 or later.',
    start: 'Start Claude Code in that project',
    ask: {
      file: '.mcp.json',
      note: 'In the project folder. You can commit it. Claude Code asks you to approve it once.',
      noteFile: 'CLAUDE.md',
    },
    hooks: (url: string, failClosed: boolean) => JSON.stringify(buildHookSettings(url, { failClosed }), null, 2),
    connection: (url: string) => JSON.stringify(buildClaudeMcpSettings(url), null, 2),
  },
  codex: {
    name: 'Codex',
    hooksTitle: "Add Race Control's hooks",
    needs: 'macOS, Linux or WSL',
    blockNote: 'If Codex itself gives up waiting, the call still goes through.',
    start: 'Start Codex and approve the hooks',
    ask: {
      file: '.codex/config.toml',
      note: "In the project folder. You can commit it; there's no token in it.",
      noteFile: 'AGENTS.md',
    },
    hooks: (url: string, failClosed: boolean) => JSON.stringify(buildCodexHookSettings(url, { failClosed }), null, 2),
    connection: buildCodexMcpSettings,
  },
  opencode: {
    name: 'OpenCode',
    hooksTitle: "Add Race Control's plugin",
    needs: 'OpenCode 2 and git',
    blockNote: '',
    start: 'Start OpenCode in that project',
    ask: {
      file: 'opencode.jsonc',
      note: "In the project folder. You can commit it; there's no token in it.",
      noteFile: 'AGENTS.md',
    },
    hooks: (url: string, failClosed: boolean) => buildOpenCodePlugin(url, { failClosed }),
    connection: (url: string) => JSON.stringify(buildOpenCodeMcpSettings(url), null, 2),
  },
} as const;
type App = Extract<Agent, keyof typeof APPS>;

const CODEX_HOOKS = {
  file: '.codex/hooks.json',
  note: "In the project folder. You can commit it; there's no token in it.",
};

/** Claude Code's `env` block reaches its hooks in the terminal and the desktop app, unlike a shell profile. */
const CLAUDE_TOKEN_SETTINGS = JSON.stringify({ env: { [TOKEN_ENV_VAR]: 'rc_…' } }, null, 2);

const OPENCODE_PLUGIN_FILE = '.opencode/plugins/race-control.js';

/** OpenCode runs in the background, where a shell's variables don't reach it. */
const OPENCODE_TOKEN_COMMANDS = `opencode service set env ${TOKEN_ENV_VAR} "$${TOKEN_ENV_VAR}"\nopencode service restart`;

/** The apps side by side, like cars on a grid. Everything below the switch is for the chosen one. */
function AppSwitch({ value, connected, onChange }: { value: App; connected: Record<App, boolean>; onChange: (app: App) => void }) {
  return (
    <div role="radiogroup" aria-label="Agent app" className="grid grid-cols-3 border-b border-glass-line">
      {(Object.keys(APPS) as App[]).map((app) => (
        <button
          key={app}
          type="button"
          role="radio"
          aria-checked={value === app}
          onClick={() => onChange(app)}
          className={cn(
            'flex min-h-14 flex-col justify-center gap-x-3 border-b-2 sm:flex-row sm:items-center sm:justify-between border-transparent px-3 py-2 text-left sm:px-4 text-muted-foreground hover:text-foreground',
            value === app && 'border-f1 bg-white/5 text-foreground',
          )}
        >
          <span className="broadcast text-xs whitespace-nowrap sm:text-base">{APPS[app].name}</span>{' '}
          <span className={cn('text-xs text-muted-foreground', connected[app] && 'text-flag-green')}>
            {connected[app] ? 'Connected' : 'Not yet'}
          </span>
        </button>
      ))}
    </div>
  );
}

/** Text to copy into a file, with its button. */
function Snippet({ label, text, wrap }: { label: string; text: string; wrap?: boolean }) {
  return (
    <div className="relative">
      <pre
        aria-label={label}
        className={cn('max-h-64 overflow-auto rounded-xl bg-black/40 p-3 pr-24 font-mono text-[11px] leading-relaxed', wrap && 'min-h-13 whitespace-pre-wrap')}
      >
        {text}
      </pre>
      <div className="absolute top-2 right-2 rounded-lg bg-background">
        <CopyButton text={text} label={label.toLowerCase()} />
      </div>
    </div>
  );
}

function Step({ number, done, title, children }: { number: number; done: boolean; title: string; children: ReactNode }) {
  return (
    <li className="flex gap-3">
      <span
        className={cn(
          'broadcast grid size-7 shrink-0 place-items-center rounded-full border border-glass-line text-xs tracking-normal',
          done && 'border-flag-green bg-flag-green/15 text-flag-green',
        )}
      >
        {done ? <Check className="size-3.5" aria-label="Done" /> : number}
      </span>
      <div className="min-w-0 flex-1 space-y-2">
        <p className="text-sm font-medium">{title}</p>
        {children}
      </div>
    </li>
  );
}

/** How to connect each agent app: token in the shell, hooks or a plugin in the project, then start a session. */
export function ConnectPanel({ teamId, myUserId }: { teamId: string; myUserId: string }) {
  const setup = useHookSetup();
  const tokens = useTokens(teamId);
  const sessions = useSessions(teamId);
  const [selected, setSelected] = useState<App>('claude_code');
  const [location, setLocation] = useState<keyof typeof LOCATIONS>('project');
  const [whenDown, setWhenDown] = useState<keyof typeof DOWN_LABELS>('open');

  const app = APPS[selected];
  const isClaude = selected === 'claude_code';
  const isCodex = selected === 'codex';
  const isOpenCode = selected === 'opencode';
  const hasToken = (tokens.data ?? []).some((t) => t.userId === myUserId);
  const mySessionIn = (agent: App) => (sessions.data ?? []).find((s) => s.userId === myUserId && s.agent === agent);
  const mySession = mySessionIn(selected);
  const connected = {
    claude_code: Boolean(mySessionIn('claude_code')),
    codex: Boolean(mySessionIn('codex')),
    opencode: Boolean(mySessionIn('opencode')),
  };
  const where = isCodex ? CODEX_HOOKS : LOCATIONS[location];
  const hookSnippet = setup.data ? app.hooks(setup.data.hooksUrl, whenDown === 'closed') : '';
  const mcpSnippet = setup.data ? app.connection(setup.data.mcpUrl) : '';

  return (
    <Panel title="Connect your agent">
      <div id="connect" className="scroll-mt-24">
        <AppSwitch value={selected} connected={connected} onChange={setSelected} />
        <ol aria-label={`Connect ${app.name}`} className="space-y-5 p-4">
          <Step number={1} done={hasToken} title={isClaude ? "Put your token in Claude Code's settings" : 'Put your token in your shell'}>
            {isClaude ? (
              <>
                <p className="text-sm text-muted-foreground">
                  Create a token above, then add it to the <code className="font-mono text-xs">env</code> block of{' '}
                  <code className="font-mono text-xs text-foreground">~/.claude/settings.json</code> in your home folder. Claude
                  Code reads it from there in the terminal and in the desktop app. Restart Claude Code afterwards.
                </p>
                <Snippet label="Token setting" text={CLAUDE_TOKEN_SETTINGS} />
                <p className="text-sm text-muted-foreground">
                  Already have this file? Keep everything in it: add <code className="font-mono text-xs">env</code> next to
                  your other settings, or just the token line if there's an <code className="font-mono text-xs">env</code>{' '}
                  block. Never put the token in a project file that gets committed.
                </p>
              </>
            ) : (
              <p className="text-sm text-muted-foreground">
                Create a token above, add its <code className="font-mono text-xs">export {TOKEN_ENV_VAR}=…</code> line to
                your shell profile, then open a new terminal.
              </p>
            )}
            {isOpenCode && (
              <>
                <p className="text-sm text-muted-foreground">
                  OpenCode works in the background and can't see your shell, so hand it the token there:
                </p>
                <Snippet label="Token commands" text={OPENCODE_TOKEN_COMMANDS} wrap />
              </>
            )}
          </Step>

          <Step number={2} done={connected[selected]} title={app.hooksTitle}>
            {isClaude && <Choice label="Where to add the hooks" options={LOCATION_LABELS} value={location} onChange={setLocation} />}
            {isOpenCode ? (
              <p className="text-sm text-muted-foreground">
                Save this as <code className="font-mono text-xs text-foreground">{OPENCODE_PLUGIN_FILE}</code> in the project
                folder. You can commit it; there's no token in it. Needs {app.needs}.
              </p>
            ) : (
              <p className="text-sm text-muted-foreground">
                Add this to <code className="font-mono text-xs text-foreground">{where.file}</code>. {where.note} When a session
                starts, it asks <code className="font-mono text-xs">git</code> which repo you're in, so it needs git, curl
                and base64 ({app.needs}).
              </p>
            )}
            {!isOpenCode && (
              <p className="text-sm text-muted-foreground">
                Already have this file? Keep your other settings. If it has a{' '}
                <code className="font-mono text-xs">hooks</code> block, merge these into it, event by event; don't paste a
                second block. Replace any older Race Control hooks.
              </p>
            )}
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <span className="text-sm text-muted-foreground">If Race Control is down</span>
              <Choice label="If Race Control is down" options={DOWN_LABELS} value={whenDown} onChange={setWhenDown} />
            </div>
            <p className="text-xs text-muted-foreground">
              {whenDown === 'open'
                ? 'Agents carry on unchecked until it’s back.'
                : `Every tool call is blocked until it’s back, and while a token is missing or revoked. ${app.blockNote}`.trimEnd()}
            </p>
            {setup.isError && (
              <p role="alert" className="text-sm text-flag-red">
                Couldn't load the settings. Reload the page to try again.
              </p>
            )}
            {hookSnippet && <Snippet label={isOpenCode ? 'Plugin file' : 'Hook settings'} text={hookSnippet} />}
          </Step>

          <Step number={3} done={connected[selected]} title={app.start}>
            {isCodex && (
              <p className="text-sm text-muted-foreground">
                Start it from that terminal and trust the project. Then type{' '}
                <code className="font-mono text-xs text-foreground">/hooks</code> and approve Race Control's. Until you do,
                Codex skips them without telling you. Do it again if they change.
              </p>
            )}
            <p className="text-sm text-muted-foreground">
              {mySession
                ? `Connected. Your last activity arrived ${timeAgo(mySession.lastEventAt)}.`
                : "You'll appear on the Pit wall within seconds of your first action."}
            </p>
          </Step>

          <Step number={4} done={false} title="Let it ask who's working on what (optional)">
            <p className="text-sm text-muted-foreground">
              Add this to <code className="font-mono text-xs text-foreground">{app.ask.file}</code>. {app.ask.note}
            </p>
            {mcpSnippet && <Snippet label="Connection settings" text={mcpSnippet} />}
            <p className="text-sm text-muted-foreground">
              Then add this line to <code className="font-mono text-xs text-foreground">{app.ask.noteFile}</code>, so your
              agent remembers to ask.
            </p>
            <Snippet label="Agent note" text={MCP_AGENT_NOTE} wrap />
          </Step>
        </ol>
      </div>
    </Panel>
  );
}
