# Setting up Race Control

## Run it on your machine

You need Node 22 (see `.nvmrc`) and pnpm via Corepack:

```bash
corepack enable
git clone https://github.com/sithija-jayasinghe/race-control.git
cd race-control
cp .env.example .env    # then point DATABASE_URL at your Postgres
pnpm install
pnpm --filter @race-control/server db:migrate
pnpm dev        # server on :4000, web app on :5173
```

Any Postgres works: [Postgres.app](https://postgresapp.com) on a Mac, Docker, or a free Neon database. Without an email service, **sign-in links are printed in the server's console**, which is fine on your own machine. To email them, create a [Resend](https://resend.com) API key, verify a sending domain, and set `RESEND_API_KEY` and `EMAIL_FROM` in `.env` (until a domain is verified, Resend only delivers to your own address). Production refuses to start without them.

## Sign in with GitHub or Google (optional)

Each shows on the sign-in page once both of its values are in `.env`:

- **GitHub:** create an OAuth app under *Settings → Developer settings → OAuth Apps*. Homepage URL: your `WEB_URL`. Callback URL: `WEB_URL/api/auth/github/callback` (`http://localhost:5173/api/auth/github/callback` in development). Set `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET`.
- **Google:** in Google Cloud Console, create an OAuth client ID (*Web application*) with the redirect URI `WEB_URL/api/auth/google/callback`. Set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`.

An account is joined only through a verified email, so a GitHub account with someone else's unverified address can't take over their account.

## Approval notifications (optional)

Run `pnpm push:keys` once and put both lines in `.env`. Leads can then turn on notifications in **Settings**, per phone or browser. On an iPhone, add Race Control to the Home Screen first and open it from there.

## Connect your agent

Sign in, create a token in **Settings**, then pick your agent app in **Connect your agent** and follow its steps. Your sessions appear on the Pit wall.

By default your agent carries on if Race Control is down. Pick **Block** under "If Race Control is down" to stop tool calls instead. With Block, a missing or revoked token also stops every tool call.

### Claude Code

1. Put your token in Claude Code's own settings, in the `env` block of `~/.claude/settings.json`: `{ "env": { "RACE_CONTROL_TOKEN": "rc_…" } }`. Claude Code then passes it to Race Control's hooks and its MCP connection without needing your shell profile. **Never put the token in a file that is committed**, such as the project's `.claude/settings.json`.
2. Copy the hook settings into your project's `.claude/settings.json`. You can commit it; there's no token in it.

If you already have either file, keep what's in it: add `env` and `hooks` next to your other settings. If there is already a `hooks` block, merge ours into it event by event, adding to an event's list if it's already there. A second `hooks` key would silently switch one of them off.

If you used an older snippet, replace those Race Control hooks with the new ones: the hooks are now commands that post with `curl` and need `sh`, `curl`, `base64` and `git`. If the token is missing or refused, or Race Control can't be reached, Claude Code shows a "Race Control is NOT watching this session" warning when a session starts. If Race Control takes more than 12 seconds to answer, it says so instead: a free Render service takes about a minute to wake up, so wait and start a new session.

This was tried with Claude Code 2.1.358 on macOS from the command line. It hasn't been tried in the Claude desktop app or on Windows.

### Codex

The token goes in your shell profile: add `export RACE_CONTROL_TOKEN=…` to it.

1. Copy the hook settings into your project's `.codex/hooks.json`. You can commit it; there's no token in it.
2. Start Codex from a terminal where `RACE_CONTROL_TOKEN` is set, and trust the project. Codex ignores a project's settings until you do.
3. Type `/hooks` and approve Race Control's. **Until you do, Codex skips them without telling you.** Each person approves them once, and again whenever they change. **If you set Codex up before, approve again: the hooks changed.**

Good to know:

- If the hook itself times out in Codex (after 5 minutes), the tool call goes through, even with Block.
- Race Control can't tell when a Codex command failed, so it looks like any other.
- The hooks need `sh`, `curl` and `git`. They haven't been tried on Windows without WSL, or in the Codex desktop app.

### OpenCode

Needs OpenCode 2 and git. If you saved the plugin before, save the new one.

1. OpenCode works in the background and can't see your shell, so hand it the token: `opencode service set env RACE_CONTROL_TOKEN "$RACE_CONTROL_TOKEN"`, then `opencode service restart`. Do both again whenever you change the token.
2. Save the plugin as `.opencode/plugins/race-control.js` in your project. You can commit it; there's no token in it.
3. Start OpenCode in that project.

Good to know:

- OpenCode uses one token for the whole computer, and keeps it in its own settings.
- It has been tried with OpenCode 2.7.0 on macOS, with a real AI model and `opencode run`. It hasn't been tried on Windows or in OpenCode's full-screen app.

### Let agents ask who's working on what (optional)

Step 4 has a snippet for Claude Code (`.mcp.json`), Codex (`.codex/config.toml`) or OpenCode (`opencode.jsonc`), plus a line for `CLAUDE.md` or `AGENTS.md` that reminds the agent to ask, claim files and leave notes. They all use the same `RACE_CONTROL_TOKEN`. Only agents set up as above show up in the answers.

Codex asks you before it removes a note, so `codex exec` can't do that on its own.

## Commands

| Command | What it does |
|---|---|
| `pnpm lint` / `pnpm typecheck` / `pnpm test` | The checks CI runs. Tests need no database: they use an in-memory Postgres ([why](decisions/0001-pglite-for-database-tests.md)) |
| `pnpm --filter @race-control/server db:generate` | Create a new SQL migration after changing `apps/server/src/db/schema.ts` |
| `pnpm --filter @race-control/server db:migrate` | Apply migrations to the Postgres in `DATABASE_URL` (Neon, Postgres.app or Docker) |
| `pnpm simulate --viewer you@example.com` | With `pnpm dev` running: five demo drivers race through the real hook endpoint in a "Demo team" you can watch. Add `--loop` to keep going, `--speed 4` to play faster |
| `pnpm record:demo` | Record the race for the public demo (`/demo`) again, after changing the simulator, the rules or the live messages |
| `pnpm push:keys` | Print a new key pair for approval notifications |
| `pnpm simulate --reset` | Delete the Demo team, its sessions and the demo users |

To put it online for your team, see [DEPLOY.md](DEPLOY.md).
