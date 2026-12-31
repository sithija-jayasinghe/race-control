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

## Connect your Claude Code

Sign in, create a token in **Settings**, add its `export RACE_CONTROL_TOKEN=…` line to your shell profile, and copy the hook settings from **Connect Claude Code** into your project's `.claude/settings.json`. Your sessions then appear on the Pit wall. By default your agent carries on if Race Control is down; pick **Block** under "If Race Control is down" to stop tool calls instead (Claude Code 2.1.295+). With Block, a missing or revoked token also stops every tool call.

### Let agents ask who's working on what (optional)

Step 4 of **Connect Claude Code** has a snippet for Claude Code (`.mcp.json`) and one for Codex (`~/.codex/config.toml`), plus a line for `CLAUDE.md` or `AGENTS.md` that reminds the agent to ask, claim files and leave notes. Both use the same `RACE_CONTROL_TOKEN`. Only agents with the hooks above show up in the answers, so Codex can ask but isn't seen yet.

For Codex:

- **One project only:** put the snippet in that project's `.codex/config.toml` instead, and trust the project in Codex. Codex ignores a project's settings until you do.
- **The token** has to be in the environment Codex starts from. Start it from a terminal where `RACE_CONTROL_TOKEN` is set.
- **Approvals:** Codex asks you before it removes a note, so `codex exec` can't do that on its own.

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
