<div align="center">

# Race Control

**See what your team's AI coding agents are doing, and stop the risky things before they happen.**

[![CI](https://github.com/sithija-jayasinghe/race-control/actions/workflows/ci.yml/badge.svg)](https://github.com/sithija-jayasinghe/race-control/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/sithija-jayasinghe/race-control)](https://github.com/sithija-jayasinghe/race-control/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

<img src="docs/images/demo-race.webp" width="900" alt="The Pit wall during a demo race: five agents move between folders, two of them edit the same file and raise a yellow flag, an edit to .env is stopped, and a lead approves a database migration.">

<sub>The Pit wall, with five made-up drivers from the simulator.</sub>

**[Watch the demo race](https://race-control.onrender.com/demo)** in your browser, no sign-in needed.

</div>

## Why

One developer can keep an eye on their own agent. A team lead can't see any of them: what each one is working on, whether one just edited `.env`, or who said yes to that database migration.

In Formula 1, Race Control watches every car and enforces the rules. This does the same for your team's agents.

## What it does

- **Shows every agent live.** Who is working, in which repo and on which file, with a timeline for each session.
- **Stops what your rules forbid.** "Never touch `.env`" or "no force-push to `main`". File rules cover many shell commands too, not only edits.
- **Asks a lead first.** A risky action waits while the lead gets a notification and answers from a phone or the dashboard.
- **Tells agents about each other.** If a teammate's agent just edited a file, yours hears about it when it opens that file. If both edit it, the lead sees a yellow flag.
- **Lets you try a rule safely.** New rules start in shadow mode: you see what they would have stopped before they stop anyone.
- **Keeps your code private.** Secrets are removed before anything is saved. Commands and file paths are kept; file contents and prompts are not.

Developers install nothing. They set a personal token and paste a settings snippet into their project.

## How it works

<img src="docs/images/how-it-works.svg" width="820" alt="Claude Code sends each action to Race Control, which removes secrets, checks the team's rules and answers go or stop. When a rule needs a lead, it waits for a yes or no from their phone or the dashboard.">

Race Control uses the hooks of [Claude Code](https://code.claude.com/docs/en/hooks) and [Codex](https://learn.chatgpt.com/docs/hooks), and a plugin for OpenCode, which report each action before it runs. The full design is in [docs/SPEC.md](docs/SPEC.md).

## Try it on your machine

You need Node 22, pnpm (through Corepack) and an empty Postgres database.

```bash
corepack enable
git clone https://github.com/sithija-jayasinghe/race-control.git
cd race-control
cp .env.example .env    # then point DATABASE_URL at your database
pnpm install
pnpm --filter @race-control/server db:migrate
pnpm dev
```

Open http://localhost:5173 and sign in with any email address. The sign-in link is printed in the terminal.

Then start the race from the recording in a second terminal, using that same address, and switch to "Demo team" in the dashboard:

```bash
pnpm simulate --viewer you@example.com
```

To watch your own agent instead, follow [Connect your agent](docs/SETUP.md#connect-your-agent).

## What it can't do yet

- **It is a safety net, not a security wall.** File rules can't see inside script files (`python fix.py`) or tools that generate files. A developer can also remove the hooks from their own settings.
- **By default, agents carry on if Race Control is down.** You can choose to block them instead.
- **Only Claude Code, Codex and OpenCode 2 are watched.** Codex support is new: it skips the hooks until each person approves them, and it lets a call through if a hook times out. OpenCode support is newer still: it has been tried with one AI model, on macOS. Cursor and others haven't been tried.
- **One server.** Restarting it denies any approval that is waiting.
- **The Claude desktop app may not have your token** unless it's in the `env` block of `~/.claude/settings.json` (see `docs/SETUP.md`). That setup was checked from the command line only, not in the desktop app. Check that its sessions show on the Pit wall.
- **On Render, Team Radio notes that contain some shell commands can still be refused.** Hook events now go as base64 so the edge lets them through, but a note is sent by the agent app itself, not by Race Control's hooks, and can still get a 403.
- **No full week of real use yet.** [My solo trial](docs/TRIAL.md) has to be run again because of those two problems. No other team has tried it yet.

## More

- [Setup](docs/SETUP.md): sign-in with GitHub or Google, notifications, connecting Claude Code, Codex or OpenCode, all commands
- [Deploy](docs/DEPLOY.md): put it online for free with Render and Neon
- [Changelog](CHANGELOG.md) and [build plan](docs/SPEC.md#9-build-plan)
- [Contributing](CONTRIBUTING.md): ideas, bug reports and feedback are welcome

Built with TypeScript, Fastify, PostgreSQL and React.

[MIT](LICENSE) © Sithija Harshana Jayasinghe
