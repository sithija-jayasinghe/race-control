# Race Control — live oversight for teams using AI coding agents

> In Formula 1, Race Control watches every car on track, enforces the rules and decides what's allowed. Here the cars are a team's AI coding agents, and the team lead sits in Race Control.

## 1. The problem

Teams now have several developers each running AI coding agents (Claude Code and others). Existing open-source dashboards show **one developer** their **own** agents on their **own** machine. Nobody gives a **team lead** a view across the whole team:

- What is every developer's agent doing right now, on which repo?
- Did an agent touch something it shouldn't (`.env`, migrations, `rm -rf`)?
- Who is spending what, and where did the time go this week?

## 2. Who it's for

| User | Wants |
|---|---|
| **Team lead** | A live view of the team's agents, rules that stop risky actions, approvals from their phone, a weekly summary |
| **Developer** | Zero setup friction, no slowdown, and confidence their code and prompts aren't being collected |

First real user: me, on my own projects (see Week 5). Teams come after the public launch.

## 3. MVP scope

**In**
1. Team workspace with invite links and roles (`lead`, `developer`)
2. Per-developer tokens, and a copy-paste `.claude/settings.json` snippet generated for each developer
3. Event ingestion from Claude Code **hooks** (command hooks that post with `curl`)
4. **Live dashboard**: active sessions per developer, a live event feed, and per-session timelines
5. **Guardrail rules**: match a tool call, then `allow`, `block` or `ask the lead`
6. **Approvals**: a risky action pauses the agent until the lead approves or denies it in the browser (mobile-friendly)
7. A **session simulator** that replays realistic fake sessions, so the demo always works
8. **Team Radio heads-ups**: when an agent touches a file another agent on the team touched recently, Race Control tells it so (see section 12)
9. **Shadow mode** for rules: a new rule logs "would have blocked" before it is enforced

**Out (later phases)**
- Cost and token tracking (needs a small local reader for transcripts, see Phase 2)
- Weekly AI-written report
- Other agents (Cursor and so on; Codex and OpenCode came later, see section 12). The data model already records which agent a session belongs to
- Slack and email alerts, billing

## 4. How it works

```text
Developer's machine                               Race Control (cloud)
┌──────────────────────┐   hook + curl       ┌───────────────────────────────┐
│ Claude Code          │ ──────────────────► │ Ingest API  /hooks/:event     │
│ .claude/settings.json│ ◄────────────────── │  ├─ auth (Bearer dev token)   │
│  (command hooks)     │  allow/deny/ask JSON│  ├─ redact secrets            │
└──────────────────────┘                     │  ├─ guardrail engine          │
                                             │  ├─ store event (Postgres)    │
                                             │  └─ publish to team channel   │
                                             │            │                  │
Team lead's browser   ◄── WebSocket ─────────│  Realtime gateway             │
(dashboard, approvals) ── approve/deny ─────►│  Approvals service            │
                                             └───────────────────────────────┘
```

### Hook configuration a developer pastes

Hooks live in `.claude/settings.json` (project, shared via the repo), `.claude/settings.local.json` (project, git-ignored) or `~/.claude/settings.json` (all projects). Race Control generates this for each developer. Every hook is a **command hook** (`buildHookSettings` in `packages/shared/src/hooks.ts`), not an HTTP hook:

```json
{
  "hooks": {
    "SessionStart": [{ "hooks": [{ "type": "command", "command": "<session hook, below>", "timeout": 10 }] }],
    "CwdChanged":   [{ "hooks": [{ "type": "command", "command": "<session hook, below>", "timeout": 10 }] }],
    "PreToolUse":   [{ "matcher": "*", "hooks": [{ "type": "command", "command": "<decision hook, below>", "timeout": 300 }] }],
    "PostToolUse":  [{ "matcher": "*", "hooks": [{ "type": "command", "command": "<recording hook, below>", "timeout": 10 }] }],
    "PostToolUseFailure": [{ "matcher": "*", "hooks": [{ "type": "command", "command": "<recording hook, below>", "timeout": 10 }] }],
    "Stop":         [{ "hooks": [{ "type": "command", "command": "<recording hook, below>", "timeout": 10 }] }],
    "SessionEnd":   [{ "hooks": [{ "type": "command", "command": "<recording hook, below>", "timeout": 3 }] }]
  }
}
```

The token goes in the `env` block of `~/.claude/settings.json` (`{ "env": { "RACE_CONTROL_TOKEN": "rc_…" } }`), which Claude Code hands to its hooks and to the `${RACE_CONTROL_TOKEN}` in `.mcp.json` (checked with Claude Code 2.1.358 from the command line, using `--settings`; not checked in the desktop app). **Never put it in a file that is committed.** A `export` in the shell profile also works, but apps that aren't started from a shell (the Claude desktop app) may not see it.

**Why command hooks, and the base64 envelope.** Render's edge (Cloudflare) refuses some request bodies before they reach the server: in the solo trial, 14 commands containing things like `ls; curl -fsSL https://…` got a `403`. So each command hook reads the event on stdin, wraps it as `{"encoding":"base64","data":"<base64 of the event JSON>"}` and posts that with `curl --data-binary @-` (streamed, so a large event never goes through an argument). The same body, sent as base64, reached the server. The server (`apps/server/src/modules/hooks/routes.ts`, `packages/shared/src/envelope.ts`) checks the token first, then decodes when the body has an `encoding` key and no `hook_event_name`. The envelope is validated with zod; bad base64 or JSON is a `400`, and an event over 5 MB once decoded is a `413`. The body limit is raised by a third to make room. Redaction, validation, rules and team scoping run on the decoded event, exactly as for plain JSON, which still works.

- **Decision hook (`PreToolUse`):** curl waits up to 290 s (`-m`), the hook's timeout is 300 s, and the server gives up on a held approval at 4 minutes. Only a complete `200` answer is printed back for Claude Code to apply (allow, deny or extra context). Anything else (no answer, 401, 403, 5xx, a half answer) means "no decision": the call goes ahead. With **Block** the command instead writes a reason to stderr and exits 2, which blocks the call. If Claude Code gives up on a held call (Esc, timeout), it stops the command and the connection closes; the server sees that.
- **Recording hooks (`PostToolUse`, `PostToolUseFailure`, `Stop`, `SessionEnd`):** output is discarded and they always exit 0. curl waits 5 s (`SessionEnd` 2 s, because those hooks only get 1.5 s by default).
- Works with macOS and Linux `base64` (Linux wraps lines; `tr -d` removes the breaks). Needs `sh`, `curl`, `base64` and `git`.
- Measured locally against a fake server: the command adds about 4 ms per call over a plain `curl` (median 11 ms against 7 ms). Network time to the server dominates in real use.

**The session hook.** Hook inputs carry no git information, so `SessionStart` and `CwdChanged` use the session hook, a command hook (`sessionHookCommand` in `packages/shared/src/hooks.ts`). It runs in Claude Code's current folder:

1. `git rev-parse --show-toplevel` for the repo's top folder, and `git remote get-url upstream`, falling back to `origin`, for its remote (so a developer working from a fork matches the team's repo).
2. `sed` removes any `user:token@` from the remote before it leaves the machine.
3. `curl` posts the hook's JSON (as the envelope) to Race Control with both as `x-race-control-repo-root` and `x-race-control-repo-remote` headers. It always exits 0, so it never gets in the agent's way. Outside a git repo the headers are empty.
4. **Warning (Claude Code's `SessionStart` only).** If the token is missing, Race Control refuses it (401) or can't be reached (any other status, with the status shown), the hook prints `{"systemMessage": "Race Control is NOT watching this session: …"}`, which Claude Code shows to the developer and does not add to the model's context (checked with Claude Code 2.1.358: the model saw nothing). Codex and OpenCode don't warn yet.
5. **Slow answers.** `curl` waits 12 seconds (the hook's own limit is 15), because losing this event also loses which repo the session is in. After that the warning says Race Control may be waking up, not that it's down. A full Render cold start takes about a minute, so that session's start can still be missed.

It needs `sh`, `git`, `curl` and `base64`: macOS, Linux, WSL and Git Bash on Windows. Without them, or with an older snippet, Race Control falls back to the folder name. The token is passed to `curl` as an argument, so it is visible in the developer's own process list while the hook runs.

### Which repo, and which file

Two people's agents are on the same file when the **repo key** and the **path from the repo's top folder** match:

- **Repo key:** the remote, normalised so every form of it is the same (`git@github.com:Org/Api.git`, `https://user:token@github.com/org/api` and `ssh://git@github.com:22/org/api` are all `github.com/org/api`). The server drops credentials and ports again and never stores the raw remote. Without a remote, the key is `local:<top folder name>`; without the session hook, `local:<last folder of cwd>`.
- **Paths** are relative to the repo's top folder, so an agent started in `apps/web` still reports `apps/web/src/x.ts`.
- Repo headers are ignored unless the agent's folder is inside the top folder they name.
- The key is stored on each event as well as the session, because an agent can `cd` into another repo mid-session. `CwdChanged` only updates the session's repo; it isn't shown as a step. An event in a folder outside the session's repo falls back to that folder's name.
- Sessions and events from before this change keep `local:<folder>` keys.

Command hooks time out after 600 s by default. The snippet sets 300 s on `PreToolUse` so a held approval expires on Race Control's side first. The Connect panel has an **If Race Control is down: Carry on | Block** switch. Block makes the `PreToolUse` command exit 2 unless it got a complete `200` (see section 5).

> **Verify against the current docs before building**: https://code.claude.com/docs/en/hooks. Hook event names, fields and output formats change between Claude Code versions. Last checked: 2026-10-29.

### What a hook sends (the parts Race Control uses)

Every event: `session_id`, `cwd`, `hook_event_name`, and sometimes `permission_mode`, `agent_id` and `agent_type` (inside subagents). `transcript_path` is sent but never stored.

| Event | Extra fields used | Session becomes |
|---|---|---|
| `SessionStart` | `source` (startup, resume, clear, compact, fork), `model`, and the repo headers | active |
| `CwdChanged` | `new_cwd`, and the repo headers. Not stored as an event | active |
| `PreToolUse`, `PostToolUse` | `tool_name`, `tool_input`, `tool_use_id`. `tool_response` is discarded, except the paths in `bashEditDiff.changedFiles`, which are checked against the rules | active |
| `PostToolUseFailure` | as above, plus the first line of `error` and `is_interrupt` | active |
| `Stop` | none. `last_assistant_message` (Claude's reply) is discarded | idle |
| `SessionEnd` | `reason` | ended |

Other events get an empty `200` and aren't stored. A session is created by its first event, even if `SessionStart` was missed. Its repo comes from the session hook, or the last folder of `cwd` (see "Which repo, and which file"). `SessionEnd` hooks time out after 1.5 s by default, so the endpoint must answer quickly.

### How Race Control answers `PreToolUse`

The response body uses Claude Code's hook output format:

```json
{
  "hookSpecificOutput": {
    "hookEventName": "PreToolUse",
    "permissionDecision": "deny",
    "permissionDecisionReason": "Blocked by team rule: never edit .env files"
  }
}
```

- `allow`: run without asking the developer
- `deny`: block it, and the reason is shown to the agent
- `ask`: fall back to the developer's normal permission prompt
- `defer`: ends the agent's turn so the tool call can be resumed later, and only works in non-interactive (`-p`) runs. Race Control doesn't use it
- When several hooks decide, `deny` beats `defer`, which beats `ask`, which beats `allow`. The developer's own deny and ask permission rules still apply whatever a hook returns
- The reason is shown to Claude for `deny`, and in the developer's permission prompt for `ask`
- An empty `200` response means no decision, and Claude Code's normal permission flow applies

The same `hookSpecificOutput` can carry `additionalContext`, a string added to Claude's context. Team Radio uses it (section 12). It is ignored when `permissionDecision` is `defer`.

## 5. Guardrail engine

A rule:

```ts
type Rule = {
  id: string;
  teamId: string;
  name: string;                 // "Never touch .env"
  tool: string;                 // "Bash", "Edit|Write" (a list) or "*"
  pattern: string;              // wildcard pattern on the file path or command (see below)
  action: 'block' | 'approve' | 'allow';  // approve = pause and ask the team lead; allow = let through without asking a lead
  mode: 'enforce' | 'shadow';   // shadow = record "would have matched", never block
  enabled: boolean;
};
```

Evaluation in the `PreToolUse` handler:
1. Load the team's enabled rules (cached in memory, invalidated on change)
2. Build the match target: the raw `tool_input.command` for Bash (matched in memory, never stored), and the normalised repo-relative path for file tools. For Bash, also the files the command writes (see **Shell commands** below). For a Codex edit, every file in the patch (see **Codex edits** below)
3. Record every matching `shadow` rule on the event, without acting on it
4. Of the matching `enforce` rules, a block always wins. Next comes an approval, unless an `allow` rule also matches that same file or command; in a Bash chain this is checked command by command, so allowing `npm test` never lets `npm test && npm publish` through. Then an allow. Within each action the oldest rule wins:
   - `block`: respond `deny` with the rule name as the reason
   - `approve`: create an approval, push it to the lead's dashboard, and **hold the HTTP request open** until the lead decides or the wait expires
   - `allow`: respond as if no rule matched (no decision, so the developer's own Claude Code permission settings still apply), and record the rule on the event
5. No match: respond with an empty `200` (no decision), or with only a Team Radio `additionalContext`

**Patterns** are wildcards, never regular expressions, so no rule can make the hook endpoint hang (they are matched in time proportional to pattern × text):

- File paths: `*` matches within one folder, `**` across folders (`**/` also matches no folder), `?` one character. `**/.env*` matches `.env` and `apps/api/.env.local`. Paths are normalised first, so `src/../.env` is `.env`. Windows paths become `/` paths first (`C:\code\api` is `/c/code/api`, as Git Bash writes it).
- Bash: the command is split at `&&`, `||`, `;`, `|` and new lines, and each part must match as a whole. `*` matches anything. Rules are also checked against the commands the shell reader finds (see **Commands inside commands** below). `npm publish*` matches `pnpm build && npm publish --access public`, but not `echo "npm publish"`. Text that nothing runs is left out (see **Text that only mentions a command** below).
- Everything else is literal. Tool names are case-sensitive.

**Commands inside commands:** the reader that finds the files a command writes also finds the commands it runs, so `npm publish*` covers `sudo npm publish`, `NPM_TOKEN=x npm publish`, `npm run build & npm publish`, `bash -c "npm publish"`, `$(npm publish)`, `/usr/local/bin/npm publish` and `npm  "publish"`, and `git push*` covers `git -C api push`. The command as typed is always checked too, without text that nothing runs. An allow rule for the outer command (`sudo npm publish*`) lets the inner one through, never the other way round, and never a different command in the chain. What the reader works out can hold secrets, so it's matched in memory and never stored, logged or shown. Not covered: commands sent elsewhere (`ssh host '…'`, `docker exec`), arguments `xargs` reads from its input, script files, and the same thing written with other options (a rule for `npm publish*` doesn't cover `npm --tag x publish`).

**Text that only mentions a command:** a note or commit message with `npm publish` in it isn't a publish. Splitting a command at every new line and `;` would make it look like one, so `apps/server/src/lib/command-parts.ts` leaves out heredoc text and keeps quoted text in one piece, but only when nothing can run it: every program it goes to only reads, prints or saves text (`cat`, `echo`, `grep`, `git commit`, `gh pr`, `python`, `node` and a few more), and nothing else in the command could pick it up (a shell, `ssh`, `docker`, `xargs`, `make`, `eval`, a script file, `$cmd`). Text saved as a script (`*.sh`, a makefile, a git hook, shell settings, or anything that starts with `#!`) is checked when it's written, since a later command can run it. In any doubt, such as a quote that never closes, everything is split and checked as before. So `ssh host "cd app && npm publish"`, a script piped to `bash` and one that's saved and then run are still caught. Not caught: a shell command that Python or Node code starts itself, and text saved under an ordinary name (`notes.txt`) that a later command runs.

**Shell commands:** a file rule on any edit tool (or `*`) also covers files written from Bash, so an agent can't get past it with `echo x > .env`.

- **Before it runs:** the server reads the command, never runs it, and works out which files it writes, changes or deletes: redirects, `tee`, `sed -i`, `perl -i`, `cp`, `mv`, `ln`, `rm`, `touch`, `truncate`, `dd`, `curl -o`, `wget -O`, `find -delete` and `-exec`, and `git mv`, `rm`, `restore` and `checkout --`. It follows `cd`, simple variables and `for` lists, and looks inside `sudo`, `xargs`, `sh -c`, `$(…)` and similar. These paths are matched like an edit's, and stored redacted on the event (`writes`). Acting on a folder counts as acting on what's in it.
- **After it runs:** Claude Code can report the files a command changed (`tool_response.bashEditDiff`, v2.1.269+). If one is covered by a live rule and wasn't already checked, the rule is recorded as missed and shown as **Track limits**. Nothing is stopped, because the change has happened. Shadow rules are recorded as usual. The list is best effort and in beta: Claude Code only makes it in auto or bypass mode when it directs Claude to edit through Bash, or when `bashEditDiffEnabled` is on, and leaves out git-ignored files such as `.env`. Lists marked `shared`, `skipped` or `unavailable` are ignored. Its diffs hold file contents and are never read or stored.
- **Inline Python** (`python3 - <<EOF` and `python3 -c`) is read the same way, never run: `open` for writing, `Path` methods such as `write_text` and `unlink`, and `os` and `shutil` calls that delete, move or copy. Paths are worked out from literals, variables, `for` loops over lists and dicts, joins, f-strings, `glob` patterns, `sys.argv` and arguments to the script's own functions.
- **What gets past:** script files (`python fix.py`, even one written earlier in the same command), inline scripts in other languages (`node -e`), what a script does through its own modules, `subprocess` or `os.system`, and tools that generate files (`pnpm db:generate`); paths only known while the command runs (`> $(mktemp)`, `… | xargs sed -i`); variables whose name sounds secret, which are never expanded; acting on a parent folder (`rm -rf db`, `git checkout -- .`); and Claude Code's PowerShell tool. Track limits may report these for Bash.
- **How much it catches:** in one developer's session history (576 commands with a list of changed files, 2026-12-25), 80% of the 1,395 changed files were found before the command ran, up from 23% without reading Python. The reader was built against the same history, so expect somewhat less elsewhere.
- **Holding too much:** a variable stands for every value it's given, so a script can be held for a file it only reads. None were seen in a sample of that history.
- **Allowing:** a rule that allows a command by wildcard doesn't allow the files it writes, so `npm test*` never lets `npm test > .env` through. A rule for exactly that command does; "Always allow this" adds one, as a `Bash` rule. A block still always wins.

**Codex edits:** Codex changes files with `apply_patch`, which can add, edit, move and delete several files at once. A file rule on any edit tool (or `*`) covers all of them, and a moved file counts at both its old and new place. Only the file names are read; the patch text is never stored or logged.

- An allow rule lets a patch through only if every file that needs a lead is allowed. "Always allow this" is offered only for a patch of one file.
- If the file names can't be read for certain, the edit is stopped when the team has a live rule on files that blocks or needs a lead. Otherwise it goes ahead and is recorded without names.
- A patch run from the shell (`apply_patch <<EOF`) is read the same way. Codex may report it twice, as a command and as an edit, so a lead can be asked twice.

**Managing rules:** every member sees the team's rules and can try a file or command against them; only leads add, edit, switch modes or turn rules off (never delete). A team has at most 100 rules. A change through the API clears the server's rule cache at once; changes made elsewhere (the simulator) apply within 30 seconds.

New rules start in `shadow` mode, so the lead can see what a rule would catch before it blocks anyone. When a lead approves an action, they can tick "Always allow this". In the same transaction as the approval, that adds a live `allow` rule named "Allow: <target>", with the approve rule's tools (or `Bash`, for a command held by a file rule) and exactly that file or command as the pattern. It is offered only when there is one exact thing to allow: not for a target with a redacted secret, a shortened command (hidden text, or a `~`, which may have been a full path), a `*` or `?`, a chain of commands, or one longer than a pattern can hold. At the 100-rule limit the action is still approved, and the lead is told no rule was added. Rules don't name a repo, so the allow rule applies to that path or command in any of the team's repos.

**Approval wait:** keep it below the hook `timeout` (300 s in the snippet). If nobody answers, respond `deny` with "No approval within 4 minutes". This is fail-closed for actions the team flagged as risky.

**How approvals work:**

- The held event is recorded with the decision `pending`, and the approval goes out on the team's live channel straight away, so the Pit wall shows the pit lane card and the agent's driver turns blue (`PIT`).
- Every member can see approvals; only leads decide. The first answer wins: a second lead, or an answer after the wait ran out, gets `409 already_decided`.
- Leads can turn on notifications per device (Web Push). When an agent starts waiting, each of the team's current leads gets one on every device they're signed in on, and tapping it opens the approval. It carries only the person's name, the redacted action (or the file, below), the rule and the repo. Sending never delays or changes the agent's answer. Notifications are off unless the server has a VAPID key pair. iPhones need the app on the Home Screen first.
- When a shell command is held because of files it writes, the approval lists them (`files`): every file that needs a lead, the deciding rule's first, since approving lets the whole command run. Notifications and the dashboard lead with the file. The list is kept on the held event (`rule.files`), redacted like every path. It's empty when a command in the chain needs a lead too, so the command is shown instead.
- Approve answers `allow` ("Approved by a team lead in Race Control (team rule: …)"); deny answers `deny` ("Denied by a team lead …"). The developer's own deny and ask permission rules still apply after an `allow`. Reasons reach the agent, so they never include a person's name.
- The event is updated to `allow` or `deny`, and the timeline step says who decided ("Approved by Sam, rule: …").
- If the agent hangs up (the developer pressed Esc, or the hook timed out), the approval expires at once.
- A server that is asked to stop (a deploy or restart) answers every held request `deny` first and expires its approval, because a dropped connection would let the agent carry on.
- Held requests live in the server's memory, so after a crash, approvals still pending when the server starts are expired (and their events denied). Running more than one server instance would need a shared channel (for example Postgres `LISTEN/NOTIFY`) for both held requests and the live channel.
- The Approvals page shows waiting approvals and the last 24 hours of answers.

**If Race Control is down:** by default, a hook that can't get an answer lets the agent carry on (fail-open for availability). A team can choose fail-closed instead: the snippet generator makes the `PreToolUse` command write a reason to stderr and exit 2 unless Race Control gave a complete `200` (Block on the Connect panel; Carry on is the default). It also sets `"onFailure": "block"` (Claude Code 2.1.295 or later), which covers the hook itself timing out or not starting; without it Claude Code lets that call through (both checked with 2.1.358). The choice lives in the settings file the team commits, not on the server. Other events never block, so only tool calls stop. With Block, a call is blocked on a connection failure, a timeout of curl, or any answer that isn't a complete 200, including a missing or revoked token (401), a refusal by the edge (403), the rate limit (429) and server errors, so a developer whose token isn't set can't run any tool until it is. Checked with Claude Code 2.1.358 (`claude -p` running `echo`, local server, fake token): with Block and a wrong token the call was blocked and Claude said so; without Block it ran. Race Control is a team safety net, not a security boundary.

Starter rules seeded for every new team, in shadow mode (file edits means `Edit|MultiEdit|Write|NotebookEdit`):
- Approve file edits on `**/.env*`, and allow `**/.env*.example`: example files hold no secrets and agents change them often. Both need to be live, or example files wait for a lead too
- Block `Bash` matching `rm -* /`, `rm -* /?` and `rm -* / *` (deleting `/` with any options, `rm -rf /*`, and `/` followed by anything else). `?` stands for the star in `/*`, since a `*` in a pattern would match every full path
- Block `Bash` matching `git push*-f*main*`, `git push*main* --force*`, `git push*main* -f*` and `git push* +*main` (force push to main, with the flag before or after the branch, or `+main`)
- Approve file edits on `**/migrations/**`
- Approve `Bash` matching `npm publish*` and `pnpm publish*`

The simulator's Demo team enforces the migration rule and a `.env` rule that blocks instead of holding, so its race shows a blocked edit and a migration waiting for a lead.

**Public demo:** `/demo` plays a recording of that race on the real Pit wall, over and over. The recording is the live messages the server sent while the simulator ran, once with the migration approved and once denied, so each visitor can answer it. It runs entirely in the browser: no account, no requests to the API and no public way into any team's data, which a shared demo team on the server would have needed. A server test records the race again and fails if the saved copy is out of date; `pnpm record:demo` updates it.

## 6. Privacy and security

- **Redact before storing.** Two layers (`apps/server/src/lib/redact.ts`):
  1. **Allowlist per tool:** keep only what's needed to understand the call: the command for Bash (without the text written inside it, below), the file path for Edit, Write and Read, the paths a command reads or writes, the URL without its query string for WebFetch, the description for Agent, the file names in a patch for `apply_patch`. File contents, edits, prompts, replies and tool output are never stored. MCP and unknown tools keep only their name.
  2. **Scrub secrets** in what's left: Race Control `rc_` tokens, Anthropic, OpenAI, Stripe, GitHub, AWS, Slack and Google keys, JWTs, private-key blocks, credentials in URLs, `Authorization` values, and `password=` / `token:` / `--api-key`-style values all become `[REDACTED]`.

  **Text inside commands** is content, so it's cut out before anything else (`apps/server/src/lib/shorten-command.ts`) and shows as `[6 lines hidden]` or `[text hidden]`: heredoc bodies, here-strings, what `echo` and `printf` write to a file or pass to another command, and any quoted text, comment or bracketed list that has several lines or more than 120 characters. If a quote or heredoc never ends, the rest is hidden; if the command can't be read at all, only the program's name stays. **What still gets stored:** programs, options, file names and short one-line text, such as a commit message or a short `python3 -c` script. Rules match the full command in memory, so they don't change, but a rule's 7-day preview can miss what was in hidden text. A lead approving a held command sees the shortened one, with the files it writes.

  Paths are stored relative to the repo's top folder (or the session folder), or with the home folder shown as `~`, also inside commands, their descriptions and errors, so usernames aren't stored. Git remotes are reduced to host and path; credentials in them are removed on the developer's machine and again on the server.
- **Store metadata, not content.** Keep the command, file path, tool name and outcome. Don't store file contents or diffs in the MVP. Prompts (`UserPromptSubmit`) are not collected. The one exception is a note an agent chooses to leave (section 12): it's redacted and kept for a day. A claim stores only paths.
- **Tokens:** generate random tokens, store only a hash, show the token once, and allow revoking. Developer tokens look like `rc_<43 chars>` so secret scanners and our own redaction can recognise them. A token belongs to one team; developers manage their own (up to 10 active), leads can see and revoke everyone's. Removing a member deletes their tokens. `last_used_at` is updated at most every 5 minutes.
- **Team isolation:** every query is scoped by `teamId` from the authenticated token or session. Add tests that prove one team can't read another's data. In the API, a `:teamId` in the URL is only used after the user's membership is confirmed; teams you aren't in answer `404`, exactly like teams that don't exist.
- **Invites** are reusable links that expire after 7 days and can be revoked by a lead. Like magic links, the token sits in the URL fragment and only its hash is stored. A team always keeps at least one lead.
- **Rate limit** the ingest and MCP endpoints per token.
- **MCP** (`/mcp`): the token decides the team, never the agent's arguments. Requests from other sites' pages are refused, and an error inside a tool never reaches the agent, because a database error can quote its query.
- **Live channel** (`GET /teams/:teamId/live`, WebSocket): only signed-in members of the team, and only from the dashboard's own origin (`WEB_URL`), because browsers send cookies on WebSocket handshakes from any site. Each team is its own channel inside the server, and only redacted metadata is sent. Removing a member closes their connection.
- **Notification addresses** come from the browser, and the server sends requests to them, so only the known push services (Google, Apple, Mozilla, Microsoft) are accepted. A device belongs to a login: signing out removes it.
- **Agent-to-agent text is untrusted.** Anything Race Control puts into an agent's context (Team Radio) could be used for prompt injection. Heads-ups are built by the server from stored metadata (who, which file, when, which agent), never from free text another agent wrote. Free-text notes (section 12) are length-limited, redacted, clearly labelled as information rather than instructions, and a lead can turn them off. They reach an agent only when it asks. A claim's path is also chosen by an agent, so a warning names it only to an agent that opens that file or one inside that folder. This lowers the risk of prompt injection; it doesn't remove it.

## 7. Data model

```text
teams(id, name, notes_enabled, created_at)
users(id, email, name, created_at)
memberships(team_id, user_id, role: lead|developer)
dev_tokens(id, team_id, user_id, token_hash, label, last_used_at, revoked_at)
sessions(id, team_id, user_id, agent: claude_code|codex|opencode, agent_session_id, repo_name, repo_key,
         repo_root, cwd, started_at, ended_at, last_event_at, status: active|idle|ended)
events(id, team_id, session_id, type, tool_name, target, repo_key, summary, payload_redacted jsonb,
       decision: allow|deny|ask|none|pending, created_at)
rules(id, team_id, name, tool, pattern, action: block|approve, mode: enforce|shadow, enabled,
      created_by, created_at)
approvals(id, team_id, session_id, event_id, rule_id, status: pending|approved|denied|expired,
          requested_at, decided_at, decided_by)

notes(id, team_id, user_id, agent, repo_key, paths[], text, created_at, expires_at)
claims(id, team_id, user_id, agent, call_id, session_id, repo_key, path, created_at, expires_at)
invites(id, team_id, token_hash, role, created_by, expires_at, revoked_at, created_at)

-- Dashboard login (ADR 0002). Owned by people, not teams.
auth_identities(id, user_id, provider: email|github|google, provider_user_id, email, created_at)
login_tokens(id, email, token_hash, expires_at, used_at, created_at)        -- magic links
auth_sessions(id, user_id, token_hash, expires_at, last_seen_at, created_at) -- login cookies
push_devices(id, user_id, auth_session_id, endpoint, p256dh, auth, created_at) -- approval notifications
```

- `sessions.agent_session_id` is the agent's own session id (Claude Code's `session_id`). It is unique per team and agent.
- `events.type` is the hook event name. `events.target` is the normalised thing a tool acted on: a repo-relative file path for Edit and Write, the command for Bash. Guardrails, collisions and Team Radio all match on it.
- Rows that belong to a team reference other team-owned rows through `(team_id, id)` foreign keys, so the database itself rejects, for example, an event that points at another team's session. A dev token references `memberships(team_id, user_id)`, so it can only exist for a member of its team.
- Deleting a team deletes all of its data. Removing a member deletes their dev tokens, notes and claims. Deleting a rule deletes its approvals (events keep their decision), so the rules UI should disable rules rather than delete them.
- `users.email` is unique regardless of case.

Index `events(team_id, created_at desc)`, `events(session_id, created_at)` and `events(team_id, target, created_at desc)` (for overlap lookups).

## 8. Tech stack

| Part | Choice | Why |
|---|---|---|
| Language | TypeScript everywhere | One language across server, web and shared types |
| Repo | pnpm workspaces: `apps/server`, `apps/web`, `packages/shared` | Shared event and rule types |
| Server | Fastify + `@fastify/websocket` | Fast, typed, easy long-held requests for approvals |
| Database | PostgreSQL (Neon free tier) + Drizzle ORM | Relational data with JSONB for event payloads |
| MCP | `@modelcontextprotocol/server`, the official library | Serves current and older clients from one definition |
| Web | React + Vite + Tailwind CSS + TanStack Query | Fast dashboard, live updates via WebSocket |
| Auth | Users: magic link, then GitHub, Google and passkeys, all linked to one account ([ADR 0002](decisions/0002-dashboard-login.md)); a 30-day `httpOnly` cookie; sign-in emails sent with Resend. Hooks: Bearer developer tokens | No passwords to store; developers sign in the way they already do |
| Tests | Vitest, Fastify `inject` for HTTP, PGlite for database tests ([ADR 0001](decisions/0001-pglite-for-database-tests.md)); Playwright for one end-to-end flow | Confidence in the guardrail engine and team isolation |
| Deploy | One Render web service (free plan, Singapore) serving the web app, API and hooks, with Neon Postgres ([ADR 0003](decisions/0003-one-service-on-render.md)) | Free; one origin keeps the login cookie first-party and the live WebSocket working |
| CI | GitHub Actions: lint, type-check, test on every push | Same habits as errbuddy |

## 9. Build plan

**Week 1 — Foundations**
- Monorepo, TypeScript config, lint, CI
- Database schema and migrations (Drizzle), including `sessions.agent`, `events.target` and `rules.mode`
- Auth (magic link first), teams, invites, roles
- Developer tokens: create, hash, show once, revoke
- Web pages: sign in, create a team, members and invites, tokens
- Sign in with GitHub and Google (done before Week 5); passkeys moved to after the real-world test

**Week 2 — Ingestion**
- `POST /hooks/:event` with Bearer auth, validation (zod) and secret redaction
- Session tracking: create on `SessionStart`, update on events, close on `SessionEnd` or `Stop`
- Settings snippet generator page for developers
- **Session simulator** script: replays realistic sessions (edits, test runs, a blocked action) against the API

**Week 3 — Live dashboard**
- WebSocket channel per team
- Team view: who's active, on which repo, last action
- Live event feed and per-session timeline
- **Yellow flag:** highlight when two people's sessions edit the same `target` in the same repo within a time window (30 minutes)
- **Team Radio heads-ups:** reply to `PreToolUse` with `additionalContext` when an agent reads or edits a file another person edited in the same repo within 30 minutes

**Week 4 — Guardrails and approvals**
- Rules CRUD UI with the starter rules
- Rule engine in `PreToolUse` with unit tests for every rule type, including shadow mode
- Approvals: hold the request, show it live to the lead, approve or deny, expire safely
- "Always allow this" on an approval creates a rule
- Mobile-friendly approval screen

**Week 5 — Real-world test**
- Run it for a week on my own projects, with real Claude Code sessions and approvals from my phone. The planned 10-developer team trial wasn't possible
- Test what needs two people (yellow flags, Team Radio) with a second account in the same repo
- Load-test with the simulator, with the server's CPU limited like the free plan
- Fix what breaks, measure added latency per hook (target: under 50 ms when no rule matches)
- Not covered: how other people find the setup, the alerts and being watched. The write-up says so
- The first run (24 to 31 December 2026) has to be repeated: see [the results](TRIAL.md)

**Week 6 — Launch**
- A public demo at `/demo` (the site itself went live in Week 5): the simulator's race, replayed in the visitor's browser, with no sign-in. README with a GIF, architecture diagram and the honest limitations
- Write-up: "I put my own AI agents under race control for a week"
- Invite people to try it, and learn from the first real teams

## 10. Phase 2 ideas

- **Cost tracking:** a tiny local helper (`npx race-control-agent`) that reads `transcript_path` on `Stop` and reports token usage per session
- **Weekly AI report** per developer and per repo
- Slack alerts for blocked actions and pending approvals
- Policies distributed through Claude Code's managed settings for whole organisations
- **Team Radio over MCP**, so agents can ask and leave notes, and so Codex can join (section 12). Built
- **Remote approvals for developers:** answer your own agent's permission prompts from your phone, using the `PermissionRequest` hook
- **Safety car:** alert when an agent loops on the same failing command, or has waited on a permission prompt too long
- **Rules as code:** a `.racecontrol.yml` in the repo, so rule changes go through pull request review
- **Transparency page:** each developer sees exactly what their lead sees about them
- Support for more agents

## 11. Definition of done for the MVP

- A developer goes from invite to live events in under 5 minutes
- A rule blocks `.env` edits in a real Claude Code session
- A lead approves a migration edit from their phone, and the agent continues
- One team can never see another team's data (tests prove it)
- Hook overhead is under 50 ms when no rule matches
- The public demo works without any real agent, thanks to the simulator
- When two simulated developers edit the same file, the second agent receives a Team Radio heads-up (when it reads the file)

## 12. What makes Race Control different

Other tools already offer a live view, hook guardrails and approvals (see [docs/research/competitive-landscape.md](research/competitive-landscape.md)). They show agent activity to **humans**. Race Control also shares it **between agents**, and gives developers something back.

### Team Radio

In F1, the team radio keeps every driver aware of what's happening on track. Race Control already sees every agent's actions across the team, so it can tell each agent what the others are doing.

**Part 1: heads-ups (MVP, Claude Code).** When an agent is about to read or edit a `target` that another person on the same team edited in the same repo recently, Race Control answers `PreToolUse` with `additionalContext` and no `permissionDecision`:

```json
{
  "hookSpecificOutput": {
    "hookEventName": "PreToolUse",
    "additionalContext": "Race Control (team note): Nimal's Claude Code agent edited `src/auth/session.ts` 2 minutes ago in another session. Those changes may not be in your copy yet. If they aren't, `git fetch` shows them once they're pushed."
  }
}
```

- Claude Code adds `additionalContext` alongside the tool's result, after the tool runs. Claude Code reads a file before editing it, so the heads-up on the read is the one that arrives before any edit. A heads-up on an edit still tells the agent afterwards.
- The message is built only from stored metadata (developer name, agent, target, time). It never includes another agent's free text, file contents or prompts. Names keep only letters, digits, spaces and `. ' - _` (at most 40 characters); paths lose control characters, `<`, `>` and backticks (at most 200 characters). The wording is factual rather than a command, as Claude Code's docs advise. It mentions `git fetch` because an agent in its own clone otherwise re-reads its unchanged file and stops there; a fetch doesn't touch the agent's files.
- To keep noise and token cost down, only send it on overlap, at most once per target per session, within a window of 30 minutes (a lead setting later). One person's own sessions never trigger it. The event that carried a heads-up is marked, which is how "once per session" is checked and how the timeline tags it.
- The dashboard gets a `radio` live message (who heard it, about whom, which file), not the message text, and shows it as a Team Radio card.
- The same overlap check drives the lead's **yellow flag** on the dashboard.
- The developer pastes nothing extra: it reuses the `PreToolUse` hook.

**Changed after it was read (all agents with hooks).** Two agents can break each other without touching the same file: one changes an API or a table while another writes code that uses it. When an agent edits a file or runs `git commit`, and a file it read in the last 2 hours was edited by another session after that read, the same `additionalContext` says so:

> Race Control (team note): Nimal's Claude Code agent edited `routes/orders.ts` 4 minutes ago, after you read it. That change may not be in your copy yet. If it isn't, `git fetch` shows it once it's pushed.

- What counts as reading: the Read tool, and `cat`, `head`, `tail`, `nl` and `sed -n` in shell commands. Search commands such as `grep` don't count. Only the paths are stored with the event (`reads`), redacted like the files a command writes, never what was read.
- Reading or editing the file again resets the check. Calls that were blocked or still wait for a lead don't count, on either side.
- Each session hears about a file once. One message names at most 3 files and how many more there are; the next edit or commit names the rest. A file the call itself edits counts too, unless the heads-up above already names it in the same answer.
- Another session of the same developer counts here, because one person can run several agents.
- The dashboard gets a `changed_heard` live message (which files, who changed them) for the Team Radio card, and the timeline tags the step.
- It knows that a file changed, not whether the change breaks anything.

**Part 2: asking over MCP (Phase 2, in steps).** Race Control is a remote MCP server at `/mcp`, authenticated with the same developer token as the hooks, so agents from different vendors can coordinate. It speaks the current protocol (`2026-07-28`) and the 2025 versions, and keeps no session.

| Tool | State | What it does |
|---|---|---|
| `who_is_working_on(path?, repo?)` | Built | Whose agents claimed a file or folder, or changed it in the last 30 minutes, from the same stored metadata as heads-ups. The caller's own agents are included, because an MCP call doesn't say which session it comes from |
| `post_note(text, paths?, repo?)` | Built | Leaves a short note such as "refactoring src/auth, avoid until done", for the whole repo or up to 10 files or folders |
| `read_notes(path?, repo?)` | Built | The team's notes about a repo, or a file or folder in it |
| `remove_note(id)` | Built | Takes back a note one of the developer's own agents left |
| `claim(paths, repo?)` | Built | Marks up to 10 files or folders as the developer's for 2 hours. Advisory only, not enforced. Claiming again renews |
| `release(paths, repo?)` | Built | Ends the developer's own claims early |

- **Which repo:** an MCP call carries no folder or git remote, so the agent passes `repo`: a git remote (upstream first, like the session hook) or the folder name. Without it, Race Control uses the developer's active repo if there is exactly one, and otherwise asks.
- **Paths** are relative to the repo's top folder. An absolute path works when it's inside a folder the developer's agents have used for that repo.
- **Notes** follow the untrusted-text rules in section 6 and are never pushed into another agent. `who_is_working_on` says how many there are, not what they say.
  - Up to 500 characters, kept for 24 hours, at most 20 at a time for each developer.
  - Before saving: secrets and home folders are redacted, everything goes on one line, and characters nobody can see are removed (joiners that Sinhala and other scripts spell with stay). Agents get the text quoted as a JSON string, so a note can't pass as Race Control's own words.
  - Leads can delete any note and turn notes off for the team (on by default). Developers can delete their own. Turning notes off hides them; they still expire.
  - The switch covers claims too.
  - The kind of agent comes from the name its MCP client gives, so it's a label, not proof.
- **Claims** ask others to leave files alone. Nothing is locked.
  - A claim is refused, naming who has it, when a teammate holds the same path, something in it or something around it. A call claims all its paths or none. A whole repo can't be claimed, and each developer can hold 10 paths.
  - An agent with hooks is told about a claim on the first read or edit of a file it covers, once per session and claim, through the same `additionalContext` as Part 1. Agents without hooks find out when they ask or claim.
  - A developer's other agents are told too. To leave out the session that made the claim, the `claim` answer carries an id, and the `PostToolUse` hook for that call says which session got it. Only the id is read from the answer; the answer isn't stored.
  - `release` isn't marked destructive, because it only ends the developer's own claims. Codex asks a person before every destructive tool, so an agent working alone couldn't release. `remove_note` stays destructive.
  - Leads can end any claim, developers their own. A claim doesn't end when its agent closes.
- **Agents ask only when told to**, so the Connect panel has a line for `CLAUDE.md` or `AGENTS.md`.
- **Limits:** only agents that report to Race Control (Claude Code, Codex and OpenCode) show up in answers. Tried with a real Codex (0.180) on 2026-12-31: it and Claude Code see each other's notes and claims. ChatGPT in the browser needs an OAuth sign-in, which Race Control doesn't offer agents.

**Codex hooks (tried with Codex 0.180 on 2026-12-31):** the server reads Codex's hooks when the request says `x-race-control-agent: codex`, so rules, yellow flags, Team Radio and claims cover its edits. The Connect panel gives the `.codex/hooks.json` that sends them: Its hooks are the same commands as Claude Code's, run through `sh` whatever shell the developer uses, and send the same base64 envelope. Codex lets a call through when a hook fails, so **Block** makes the command itself exit 2 on anything but a complete 200 answer. A hook that times out still lets the call through. Each developer approves the hooks with `/hooks`, tied to their exact text, so changing the text means everyone approves again. Each agent app has its own translator (`apps/server/src/modules/hooks/agents/`) that turns its hooks into the ones the rest of the server knows, and the answer back.

- Codex runs commands or MCP tools as hooks, not HTTP, and each developer has to trust them.
- It accepts `deny` and `additionalContext`, but not a plain `allow`, so an approved step gets an empty answer (or only a heads-up).
- A failed command looks the same as one that worked.

**OpenCode plugin (tried with OpenCode 2.7.0 and a real AI model on 2027-01-01):** OpenCode has plugins instead of hooks. The Connect panel gives one file, `.opencode/plugins/race-control.js`, that sends its events to the same `/hooks` addresses and applies the answer, so rules, approvals, yellow flags, Team Radio and claims cover it. The server reads them when the request says `x-race-control-agent: opencode`.

- OpenCode loads the file by itself, with nothing to approve.
- It runs as a background service that can't see the shell's variables. Each developer gives it the token with `opencode service set env`, so there is one token per computer.
- With **Block**, the plugin stops the call on anything but a complete answer.

### Other differentiators

| Feature | Phase | Why it matters |
|---|---|---|
| Yellow flag (collision alerts for the lead) | MVP, Week 3 | Only makes sense for a team, and no tool we found offers it |
| Shadow mode, and "always allow" turning approvals into rules | MVP, Week 4 | Rules can be tuned without breaking anyone's flow |
| Remote approvals for developers (`PermissionRequest`) | Phase 2 | Gives developers a reason to install it, not just leads |
| Safety car, rules as code, transparency page | Phase 2 | Trust and adoption |
