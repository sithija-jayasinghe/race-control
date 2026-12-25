<div align="center">

# 🏁 Race Control

**Live oversight for teams using AI coding agents.**

See what every developer's agent is doing, stop risky actions with team rules, and approve sensitive changes from your phone.

[![CI](https://github.com/sithija-jayasinghe/race-control/actions/workflows/ci.yml/badge.svg)](https://github.com/sithija-jayasinghe/race-control/actions/workflows/ci.yml)
![Status](https://img.shields.io/badge/status-in%20development-orange)
![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

</div>

> 🚧 **Race Control is in active development.** Follow the [roadmap](#roadmap) below, or read the full [design spec](docs/SPEC.md).

## Why

Teams now run AI coding agents across many developers and repos. Existing dashboards show **one developer** their **own** agents. Nobody gives a **team lead** the full picture:

- What is each developer's agent doing right now, and on which repo?
- Did an agent touch something it shouldn't, like `.env` files, database migrations or `git push --force`?
- Who should approve a risky change before it happens?

In Formula 1, Race Control watches every car, enforces the rules and decides what's allowed. Race Control does the same for your team's AI agents.

## Features (MVP)

| | Feature | What it does |
|---|---|---|
| 📡 | **Live team view** | Every active agent session across the team, with a real-time event feed and per-session timelines |
| 🚩 | **Guardrail rules** | Team rules such as "never edit `.env`" or "no force-push to `main`" that block the agent instantly |
| ✋ | **Approvals** | Risky actions pause the agent until a team lead approves or denies them, from desktop or phone |
| ⚡ | **Zero install** | Developers paste a settings snippet. Claude Code's hooks send events directly (a one-line command asks git which repo it is), so there's nothing to install |
| 🔒 | **Privacy first** | Secrets are redacted before storage. Commands and file paths are kept, but file contents and prompts are not |
| 🎬 | **Simulator** | Replays realistic agent sessions, so the demo works without running real agents |
| 📻 | **Team Radio** | Agents learn what other agents on the team are doing. If another agent just edited a file, yours gets a heads-up before touching it |
| 🟨 | **Yellow flag** | Leads see when two developers' agents work on the same file at the same time |
| 🏁 | **Shell-aware** | File rules also cover shell commands that write files, and report the ones that got past |
| 👻 | **Shadow mode** | Try a new rule safely: see what it would block before it blocks anyone |

## How it works

```text
Developer's machine                          Race Control
┌──────────────────────┐  HTTP hook   ┌──────────────────────────────┐
│ Claude Code          │ ───────────► │ Ingest API                   │
│ (.claude/settings)   │ ◄─────────── │  auth · redact · rules · log │
└──────────────────────┘ allow / deny └──────────────┬───────────────┘
                                                     │ WebSocket
                                      ┌──────────────▼───────────────┐
                                      │ Team lead's dashboard        │
                                      │ live feed · approvals        │
                                      └──────────────────────────────┘
```

1. A developer adds Race Control's hooks to `.claude/settings.json` and sets their personal token.
2. Each agent action (session start, tool call, finish) is sent to Race Control.
3. Before a tool runs, Race Control checks the team's rules and answers **allow**, **deny**, or holds the action for **approval**.
4. Team leads watch everything live and decide on approvals.

See [docs/SPEC.md](docs/SPEC.md) for the full design: data model, guardrail engine, security model and build plan.

## Tech stack

**TypeScript** monorepo (pnpm workspaces) · **Fastify** + WebSockets · **PostgreSQL** + Drizzle ORM · **React** + Vite + Tailwind CSS · **Vitest** and Playwright · **GitHub Actions**

## Roadmap

- [x] **Week 1 — Foundations:** monorepo, database schema, sign-in (email link, GitHub, Google), teams and developer tokens
- [x] **Week 2 — Ingestion:** hook endpoints, secret redaction, session tracking and the simulator
- [x] **Week 3 — Live dashboard:** WebSocket feed, team view, session timelines, yellow flags and Team Radio heads-ups
- [x] **Week 4 — Guardrails and approvals:** rules engine with shadow mode, approval flow, "always allow" and mobile approval screen
- [ ] **Week 5 — Real-world test:** a week of real use on my own projects, plus a load test
- [ ] **Week 6 — Launch:** public demo and write-up

## Getting started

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

**Sign in with GitHub or Google (optional).** Each shows on the sign-in page once both of its values are in `.env`:

- **GitHub:** create an OAuth app under *Settings → Developer settings → OAuth Apps*. Homepage URL: your `WEB_URL`. Callback URL: `WEB_URL/api/auth/github/callback` (`http://localhost:5173/api/auth/github/callback` in development). Set `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET`.
- **Google:** in Google Cloud Console, create an OAuth client ID (*Web application*) with the redirect URI `WEB_URL/api/auth/google/callback`. Set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`.

An account is joined only through a verified email, so a GitHub account with someone else's unverified address can't take over their account.

**Approval notifications (optional).** Run `pnpm push:keys` once and put both lines in `.env`. Leads can then turn on notifications in **Settings**, per phone or browser. On an iPhone, add Race Control to the Home Screen first and open it from there.

To connect your own Claude Code: sign in, create a token in **Settings**, add its `export RACE_CONTROL_TOKEN=…` line to your shell profile, and copy the hook settings from **Connect Claude Code** into your project's `.claude/settings.json`. Your sessions then appear on the Pit wall. By default your agent carries on if Race Control is down; pick **Block** under "If Race Control is down" to stop tool calls instead (Claude Code 2.1.295+). With Block, a missing or revoked token also stops every tool call.

| Command | What it does |
|---|---|
| `pnpm lint` / `pnpm typecheck` / `pnpm test` | The checks CI runs. Tests need no database: they use an in-memory Postgres ([why](docs/decisions/0001-pglite-for-database-tests.md)) |
| `pnpm --filter @race-control/server db:generate` | Create a new SQL migration after changing `apps/server/src/db/schema.ts` |
| `pnpm --filter @race-control/server db:migrate` | Apply migrations to the Postgres in `DATABASE_URL` (Neon, Postgres.app or Docker) |
| `pnpm simulate --viewer you@example.com` | With `pnpm dev` running: five demo drivers race through the real hook endpoint in a "Demo team" you can watch. Add `--loop` to keep going, `--speed 4` to play faster |
| `pnpm push:keys` | Print a new key pair for approval notifications |
| `pnpm simulate --reset` | Delete the Demo team, its sessions and the demo users |

## Deploy

Race Control runs as **one free Render web service** (the dashboard, its API and the hooks on one address) with a **free Neon Postgres**, both in Singapore. Why: [ADR 0003](docs/decisions/0003-one-service-on-render.md). `render.yaml` describes the service.

1. **Database:** create a [Neon](https://neon.com) project in *AWS Asia Pacific (Singapore)* and copy its connection string.
2. **Service:** in [Render](https://render.com), *New → Blueprint*, pick this repo. Render reads `render.yaml` and asks for:
   - `DATABASE_URL`: the Neon connection string
   - `RESEND_API_KEY` and `EMAIL_FROM`: required in production
   - `GITHUB_CLIENT_ID`/`SECRET` and `GOOGLE_CLIENT_ID`/`SECRET`: optional, leave a pair empty to turn it off
   - `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY`: optional, for approval notifications. Make a pair with `pnpm push:keys`, and keep it: new keys turn notifications off on every device

   Every merge to `main` deploys once CI passes. Each deploy builds the web app, runs the database migrations and starts the server. The site's address (`https://<name>.onrender.com`) is used for magic links, OAuth callbacks and the hook settings automatically; for a custom domain, set `WEB_URL` and `PUBLIC_URL` to it.
3. **Keep it awake:** a free service sleeps after 15 minutes without traffic, and waking takes about a minute, which stalls agents' hooks. Add a free uptime check (for example [cron-job.org](https://cron-job.org)) that calls `https://<name>.onrender.com/health` every 10 minutes.
4. **Sign-in providers:** add `https://<name>.onrender.com/api/auth/github/callback` to the GitHub OAuth app and `https://<name>.onrender.com/api/auth/google/callback` to the Google OAuth client. To email sign-in links to anyone but yourself, verify a domain in Resend and use it in `EMAIL_FROM`.

The free plan has a tenth of a CPU. If hooks get slow, Render's Starter plan removes that limit and the need for the uptime check.

## Contributing

Ideas and feedback are welcome. Open an [issue](https://github.com/sithija-jayasinghe/race-control/issues) or read [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE) © Sithija Harshana Jayasinghe
