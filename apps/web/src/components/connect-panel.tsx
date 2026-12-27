import { buildClaudeMcpSettings, buildCodexMcpSettings, buildHookSettings, MCP_AGENT_NOTE, TOKEN_ENV_VAR } from '@race-control/shared';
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

const AGENTS = {
  claude: {
    label: 'Claude Code',
    file: '.mcp.json',
    noteFile: 'CLAUDE.md',
    note: 'In the project folder. You can commit it. Claude Code asks you to approve it once.',
  },
  codex: {
    label: 'Codex',
    file: '~/.codex/config.toml',
    noteFile: 'AGENTS.md',
    note: "In your home folder. Codex can ask about your team, but its own edits don't show up here yet.",
  },
} as const;
const AGENT_LABELS = { claude: AGENTS.claude.label, codex: AGENTS.codex.label };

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
      <div className="absolute top-2 right-2">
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

/** How to connect Claude Code: token in the shell, hooks in settings.json, then start a session. */
export function ConnectPanel({ teamId, myUserId }: { teamId: string; myUserId: string }) {
  const setup = useHookSetup();
  const tokens = useTokens(teamId);
  const sessions = useSessions(teamId);
  const [location, setLocation] = useState<keyof typeof LOCATIONS>('project');
  const [whenDown, setWhenDown] = useState<keyof typeof DOWN_LABELS>('open');

  const hasToken = (tokens.data ?? []).some((t) => t.userId === myUserId);
  const mySession = (sessions.data ?? []).find((s) => s.userId === myUserId);
  const snippet = setup.data ? JSON.stringify(buildHookSettings(setup.data.hooksUrl, { failClosed: whenDown === 'closed' }), null, 2) : '';
  const where = LOCATIONS[location];
  const [agent, setAgent] = useState<keyof typeof AGENTS>('claude');
  const asking = AGENTS[agent];
  const mcpUrl = setup.data?.mcpUrl;
  const mcpSnippet = !mcpUrl ? '' : agent === 'claude' ? JSON.stringify(buildClaudeMcpSettings(mcpUrl), null, 2) : buildCodexMcpSettings(mcpUrl);

  return (
    <Panel title="Connect Claude Code">
      <ol id="connect" className="scroll-mt-24 space-y-5 p-4">
        <Step number={1} done={hasToken} title="Put your token in your shell">
          <p className="text-sm text-muted-foreground">
            Create a token above, add its <code className="font-mono text-xs">export {TOKEN_ENV_VAR}=…</code> line to
            your shell profile, then open a new terminal.
          </p>
        </Step>

        <Step number={2} done={Boolean(mySession)} title="Add Race Control's hooks">
          <Choice label="Where to add the hooks" options={LOCATION_LABELS} value={location} onChange={setLocation} />
          <p className="text-sm text-muted-foreground">
            Add this to <code className="font-mono text-xs text-foreground">{where.file}</code>. {where.note} If the file
            already has settings, add the <code className="font-mono text-xs">hooks</code> part to it. When a session starts,
            it asks <code className="font-mono text-xs">git</code> which repo you're in, so it needs git and curl (macOS,
            Linux, WSL or Git Bash).
          </p>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <span className="text-sm text-muted-foreground">If Race Control is down</span>
            <Choice label="If Race Control is down" options={DOWN_LABELS} value={whenDown} onChange={setWhenDown} />
          </div>
          <p className="text-xs text-muted-foreground">
            {whenDown === 'open'
              ? 'Agents carry on unchecked until it’s back.'
              : 'Every tool call is blocked until it’s back, and while a token is missing or revoked. Needs Claude Code 2.1.295 or later.'}
          </p>
          {setup.isError && (
            <p role="alert" className="text-sm text-flag-red">
              Couldn't load the settings. Reload the page to try again.
            </p>
          )}
          {snippet && (
            <Snippet label="Hook settings" text={snippet} />
          )}
        </Step>

        <Step number={3} done={Boolean(mySession)} title="Start Claude Code in that project">
          <p className="text-sm text-muted-foreground">
            {mySession
              ? `Connected. Your last activity arrived ${timeAgo(mySession.lastEventAt)}.`
              : "You'll appear on the Pit wall within seconds of your first action."}
          </p>
        </Step>

        <Step number={4} done={false} title="Let agents ask who's working on what (optional)">
          <Choice label="Which agent" options={AGENT_LABELS} value={agent} onChange={setAgent} />
          <p className="text-sm text-muted-foreground">
            Add this to <code className="font-mono text-xs text-foreground">{asking.file}</code>. {asking.note}
          </p>
          {mcpSnippet && <Snippet label="Connection settings" text={mcpSnippet} />}
          <p className="text-sm text-muted-foreground">
            Then add this line to <code className="font-mono text-xs text-foreground">{asking.noteFile}</code>, so your agent remembers to ask.
          </p>
          <Snippet label="Agent note" text={MCP_AGENT_NOTE} wrap />
        </Step>
      </ol>
    </Panel>
  );
}
