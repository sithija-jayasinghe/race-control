# Changelog

All notable changes to Race Control are recorded here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added
- Team Radio warns an agent when a file it read has changed since: on its next edit or `git commit`, it hears which files another agent edited after it read them, once per file. This helps when two agents work in different files that depend on each other. Files read with `cat`, `head`, `tail`, `nl` or `sed -n` count too. The Pit wall shows the warning as a Team Radio card and the timeline tags the step. Nothing to set up again.

### Changed
- Team Radio messages about someone else's change now say that `git fetch` shows it once it's pushed, for agents working in their own clone.

## [0.8.2] - 2027-01-01

0.8.1 was never released: its tag was put on an earlier commit by mistake. Everything meant for it is here.

**To get these fixes, copy the new hook settings** from **Connect your agent** in Settings. **Codex users must approve the new hooks again with `/hooks`.** OpenCode users save the new plugin file.

### Fixed
- Commands such as `ls; curl -fsSL https://…` are no longer refused on Render. Hook events are now sent as base64, and Race Control decodes them after checking your token. Plain events still work.
- The token was only in the shell profile, which apps not started from a shell (likely the cause in the Claude desktop app) may not see. The Connect panel and Settings now tell Claude Code users to put it in the `env` block of `~/.claude/settings.json`, never in a committed file.
- The Connect panel says how to add the settings to a file you already have, and to replace older Race Control hooks.

### Changed
- Claude Code's hooks are now commands that post with `curl` (they need `sh`, `curl`, `base64` and `git`) instead of HTTP hooks. **Block** now makes the command exit 2, and `onFailure` still covers a hook that times out or can't start. About 4 ms more per call in a local test.
- Codex's hooks and the OpenCode plugin send the same base64 events.

### Added
- Claude Code shows "Race Control is NOT watching this session" when a session starts and the token is missing or refused, or Race Control can't be reached. If Race Control is only slow, it says it may be waking up. Codex and OpenCode don't warn yet.

### Known limits
- Team Radio notes that contain such commands can still be refused by Render, because the agent app sends them, not the hooks.
- Tried with Claude Code 2.1.358 on macOS from the command line. Not tried in the Claude desktop app or on Windows.

### Documentation
- The results of the solo trial are in `docs/TRIAL.md`. The README now lists two problems it found: the Claude desktop app may not have your token, and on Render some commands aren't checked.

## [0.8.0] - 2027-01-01

Codex and OpenCode join Claude Code on the Pit wall.

**To use it with Codex or OpenCode:** pick your app in **Connect your agent** in Settings and follow the steps. If you use Claude Code, your settings stay the same.

### Added
- **Codex shows up on the Pit wall.** Your rules, approvals, yellow flags, Team Radio and claims now cover its edits and commands, next to Claude Code's.
- The Connect panel has a switch between Claude Code, Codex and OpenCode, and shows which of yours are connected. For Codex it gives a `.codex/hooks.json` you can commit. Each person approves the hooks once with `/hooks` in Codex; until then Codex skips them. This was tried with a real Codex on a local server, not on the live site yet.
- **OpenCode 2 shows up on the Pit wall too**, with the same rules, approvals, yellow flags, Team Radio and claims. The Connect panel gives a plugin file you can commit, and two commands that hand OpenCode your token. Tried on the live site with OpenCode 2.7.0 and a real AI model, on macOS.

### Changed
- Codex's connection for asking who's working on what now goes in the project's `.codex/config.toml` instead of your home folder. One you already added keeps working.

### Fixed
- A command with a very long unbroken word, such as encoded data, no longer holds up the server for several seconds.
- Code in the Connect panel no longer shows through the Copy button.

## [0.7.1] - 2026-12-31

Codex can release its own claims.

### Fixed
- Codex no longer needs a person's approval to release files it claimed. Before, a Codex working alone couldn't release them, so its claims stayed for the full 2 hours. It still asks before removing a note.

### Documentation
- Tried with a real Codex: it and Claude Code see each other's notes and claims. The setup guide now says how to connect Codex to a single project.

## [0.7.0] - 2026-12-27

Agents can claim files, so others know to leave them alone for now.

**To use it:** copy the new line for `CLAUDE.md` or `AGENTS.md` from step 4 of the Connect panel. If you haven't connected your project to `/mcp` yet, copy the settings from the same step. Your hook settings stay the same.

### Added
- **Agents can claim files** before longer work on them. Two new tools at `/mcp`: `claim` marks up to 10 files or folders as yours for 2 hours, and `release` ends that early. A claim is refused when a teammate's agent already has the file, and `who_is_working_on` lists claims. It's a request to others, not a lock. Not tried with a real Codex.
- Claude Code is told who claimed a file the first time it opens or edits it. Your hook settings stay the same.
- The Pit wall shows claims and their time left above the notes, and a Team Radio card when an agent opens a claimed file. Leads can end any claim; developers can end their own. The switch for notes now covers claims too.

### Changed
- The line for `CLAUDE.md` or `AGENTS.md` in step 4 of the Connect panel now mentions claims. Copy it again to use them.

## [0.6.1] - 2026-12-27

Long file names in notes are readable.

### Fixed
- Long file paths in a note no longer break in the middle of a name on the Pit wall. A note shows its first two files, with the rest behind "+n more".

## [0.6.0] - 2026-12-27

Agents can leave each other notes.

**To use it:** copy the new line for `CLAUDE.md` or `AGENTS.md` from step 4 of the Connect panel. If you haven't connected your project to `/mcp` yet, copy the settings from the same step. Your hook settings stay the same.

### Added
- **Agents can leave each other notes**, such as "Moving login to sessions, leave src/auth alone until I'm done". Three new tools at `/mcp`: `post_note`, `read_notes` and `remove_note`. `who_is_working_on` also says when there are notes about a file. Notes last 24 hours, secrets are removed before saving, and agents see one only when they ask. Not tried with a real Codex.
- The Pit wall shows the notes under the timing tower. Leads can delete any note or turn notes off for the team; developers can delete their own.

## [0.5.0] - 2026-12-27

Agents can ask Race Control who is working on a file before they change it.

**To use it:** copy the settings from step 4 of the Connect panel into your project. It's optional, and your hook settings stay the same.

### Added
- Agents can ask who is working on a file or folder before they change it. Race Control is now an MCP server at `/mcp`, with one tool, `who_is_working_on`, that says whose agents changed it in the last 30 minutes. The Connect panel has the settings for Claude Code and Codex. Codex can ask, but its own edits aren't seen yet, and it hasn't been tried with a real Codex.

### Changed
- New teams start with "Env files need a lead" and "Example env files are fine" instead of "Never touch .env files", so agents can edit `.env.example` freely and a real `.env` waits for a lead. Both start in shadow; turn both on together. Existing teams keep their rules.

### Fixed
- The Rules page's test box no longer says "needs a lead" twice.

## [0.4.2] - 2026-12-27

Notes and commit messages no longer set off command rules.

### Fixed
- Command rules no longer stop an agent for text that only mentions a command, such as a note or commit message with `npm publish` in it. Text that could be run, like a script sent to `bash` or `ssh`, is still checked.

### Known limits
- Command rules don't see a command that Python or Node code starts itself, or text saved under an ordinary name (such as `notes.txt`) that a later command runs. Text saved as a script, such as `deploy.sh` or a git hook, is checked when it's written.

## [0.4.1] - 2026-12-27

Scripts and notes written inside shell commands are no longer stored.

**When you update:** text inside commands you already stored is removed too, once, when the new version starts. This can't be undone, and older commands are cut shorter than new ones.

### Changed
- The Pit wall and timeline leave out the `cd …` a command starts with, so the useful part shows.
- "Always allow this" isn't offered for a command that was shortened, because the rule would never match the real one.

### Security
- **Text written inside a shell command is no longer stored or shown to the team.** Scripts, notes and file contents in a command now show as `[6 lines hidden]`. Short one-line text, such as a commit message, stays. Rules still check the full command.
- Home folders inside commands, their descriptions and errors show as `~`, so usernames stay private.

## [0.4.0] - 2026-12-26

Anyone can now [watch a race](https://race-control.onrender.com/demo) on the real Pit wall without signing in.

**When you update:** nothing to change. Your own server gets the demo at `/demo` too.

### Added
- **A public demo:** `/demo` plays a recorded race on the real Pit wall, with no sign-in. Visitors see a yellow flag, a stopped `.env` edit and a Team Radio message, and can approve or deny a migration themselves. It runs in the browser and never touches a team's data. The sign-in page links to it.

### Changed
- "Watch a demo race" on an empty Pit wall opens the same demo, instead of a still picture with sample drivers.

### Fixed
- Checking a command with a very long chain of wrappers (thousands of `sudo` in a row) no longer slows the hook down. Which commands your rules catch hasn't changed.

## [0.3.0] - 2026-12-26

Command rules now catch commands hidden behind others, such as `sudo npm publish`, and a restart no longer lets a waiting action through.

**When you update:** command rules that are already live will stop and hold more than before. Existing teams don't get the new starter rules by themselves; the entries below say how to add them. If you start the server with your own command, put `exec` before `node`, as in `render.yaml`: without it, the server may not hear the stop signal, and a restart can still let a waiting action through. There are no new environment variables.

### Changed
- **Command rules see through wrappers.** A rule for `npm publish*` now also covers `sudo npm publish`, `NPM_TOKEN=x npm publish`, `npm run build & npm publish`, `bash -c "npm publish"`, `$(npm publish)` and `/usr/local/bin/npm publish`. Before, anything in front of a command got it past the rule. Existing rules cover this without changes, and the test lane and new-rule preview show it.
- **Approvals name the file:** when a shell command is held because of a file it writes, the notification and the approval show that file and the rule, instead of only a long command. The phone screen lists every such file above the command. "Always allow this" reads "Always allow this command" there, since that is what it allows.
- Every approval notification now says which rule held the action.
- **Starter rules catch more spellings:** deleting `/` in any form (`rm -fr /`, `rm -r -f /`, `rm -rf /*`, `rm -rf / --no-preserve-root`), force pushes written as `git push origin +main`, and `pnpm publish`. New teams get them. Existing teams keep the rules they have. To add these, make rules for `Bash` on the Rules page: Stop with the patterns `rm -* /`, `rm -* /?`, `rm -* / *` and `git push* +*main`, and Pit with `pnpm publish*`.

### Fixed
- **A restart no longer lets a waiting action through.** When the server stops, for example for a deploy, every action waiting for a lead is now denied and the agent is told to try again. Before, the connection dropped and the agent carried on.
- Rules no longer miss a long command or description that has an emoji exactly where Race Control shortens it. The hook failed there, so the action went ahead unchecked.
- **File rules work on Windows.** Paths like `C:\code\api\.env` never matched, so rules on files did nothing there. Windows and Mac agents now also share yellow flags and Team Radio. Tested with Windows-style paths, not yet on a Windows computer.
- Yellow flags and Team Radio no longer count edits that never happened: ones a rule blocked, a lead denied or nobody answered. A held edit counts once it's approved.
- Someone removed from a team stops getting its live updates right away. Before, a page they already had open kept showing them.
- The Pit wall catches up after the connection drops, and loads earlier activity when you come to it from another page. Before, the map could miss both until you reloaded.
- **Force pushes with the flag at the end** (`git push origin main --force` or `-f`) are now covered by two more starter rules. New teams get them. Existing teams keep the rules they have: to add these, make two Stop rules for `Bash` on the Rules page, with the patterns `git push*main* --force*` and `git push*main* -f*`.

### Security
- Updated `ws`, `semver` and `minimatch`, which had published security advisories. The one in `ws`, which runs the live channel, could let someone use up the server's memory.

### Known limits
- Command rules match what's written, so other spellings need their own rule: `npm --tag x publish`, `pnpm -r publish`, `yarn publish`, `rm -rf ~`. Commands run on another machine or in a container (`ssh`, `docker exec`) and script files aren't read.

## [0.2.0] - 2026-12-26

Approvals now reach your phone as notifications, and file rules also cover files changed from the shell.

**When you update:** notifications stay off until the server has `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY` (`pnpm push:keys` makes them). File rules that are already live will block and hold more than before.

### Added
- **Notifications for approvals:** leads can have their phone or browser tell them when an agent is waiting, even with Race Control closed. Turn it on in Settings or on the Approvals page, on each device. On an iPhone, add Race Control to the Home Screen first.
- **File rules cover shell commands:** a command that writes, moves or deletes a protected file (`echo … > .env`, `sed -i`, `rm`) is now blocked or held like an edit. Before, an agent could get past a file rule by using the shell. Existing rules cover this without changes.
- **File rules read inline Python:** `python3 - <<EOF` and `python3 -c` scripts are read for the files they write, delete or move, and blocked or held like an edit. Agents often edit files this way.
- **Track limits:** when a command changes a protected file in a way Race Control couldn't see coming, such as running a script file, the Pit wall and the timeline say so. The change has already happened by then. It needs Claude Code to report which files the command changed (2.1.269 or later), which it doesn't always do.
- Yellow flags and Team Radio count files edited from the shell, except in `node_modules`, `dist` and `coverage`.
- An app icon, so Race Control can go on a phone's Home Screen.

### Fixed
- After creating a token, the main copy button now copies the whole `export` line. The token alone is under "Just the token".
- Signing in over an existing login now ends the old one, instead of leaving it valid for up to 30 days.

### Known limits
- File rules can't see inside script files (`python fix.py`), inline scripts in other languages (`node -e`) or tools that generate files. Track limits reports some of these afterwards.

## [0.1.0] - 2026-12-24

The first version: a live view of a team's Claude Code agents, rules that stop or hold risky actions, and approvals from a phone.

### Added

**Watching agents**
- **Pit wall:** a live 3D map of the codebase with an orb for each agent and a timing tower. New activity appears the moment an agent reports it, and the page reconnects by itself if the connection drops. "Watch a demo race" shows it with sample drivers.
- **Sessions:** the team's latest 50 sessions, each with a step-by-step timeline of tool calls, failures, blocks and approvals.
- **Yellow flags:** a warning when two people's agents edit the same file in the same repo within 30 minutes. Repos are matched by their git remote, so differently named clones still count.
- **Team Radio:** an agent about to read or edit a file someone else just edited is told who changed it and when.

**Guardrails and approvals**
- **Rules** that stop a tool call, hold it for a lead or let it through, matched on a file path or command. Five starter rules cover `.env` files, `rm -rf /`, force pushes to main, migrations and `npm publish`.
- **Shadow mode:** a rule can record what it would have caught without stopping anyone. Starter rules begin this way. A test lane shows what the rules would do with any file or command.
- **Approvals:** a held agent waits up to 4 minutes while a lead approves or denies it from the dashboard or a phone. No answer means no. "Always allow this" adds a rule for exactly that file or command.
- **If Race Control is down,** agents carry on, or stop if you choose Block (Claude Code 2.1.295 or later).

**Teams and sign-in**
- Sign in with an email link, GitHub or Google, all joined to one account through a verified email.
- Teams with leads and developers, invite links that expire after 7 days, and agent tokens you can revoke one machine at a time.
- Connect Claude Code: copy the hook settings for one project or all of yours. The token stays in your shell, so the file is safe to commit.

**Running it**
- One server for the dashboard, API and hooks, with a `render.yaml` for Render's free plan and Neon Postgres ([ADR 0003](docs/decisions/0003-one-service-on-render.md)). Database migrations run on every start.
- `pnpm simulate` replays a race of five demo drivers through the real hook endpoint.
- Hook replies carry the server's own time in a `Server-Timing` header, so a slow network can be told apart from a slow server.

### Security
- Only the command, file path or URL of a tool call is stored, with API keys, tokens and passwords replaced by `[REDACTED]`. Prompts, replies, file contents and tool output are never kept.
- Every query is scoped to one team, and a team you're not in answers as if it doesn't exist.
- Login sessions, sign-in links and agent tokens are stored as hashes. Sign-in and hook requests are rate-limited, and logs leave out query strings and error details that could hold personal data.

### Known limits
- Works with Claude Code only.
- Meant for one server: live updates and waiting approvals are kept in its memory, so a restart ends any approval that's waiting.
- On Render's free plan, expect it to suit a handful of active developers. Beyond that, use a paid plan.

[Unreleased]: https://github.com/sithija-jayasinghe/race-control/compare/v0.8.2...HEAD
[0.8.2]: https://github.com/sithija-jayasinghe/race-control/compare/v0.8.0...v0.8.2
[0.8.0]: https://github.com/sithija-jayasinghe/race-control/compare/v0.7.1...v0.8.0
[0.7.1]: https://github.com/sithija-jayasinghe/race-control/compare/v0.7.0...v0.7.1
[0.7.0]: https://github.com/sithija-jayasinghe/race-control/compare/v0.6.1...v0.7.0
[0.6.1]: https://github.com/sithija-jayasinghe/race-control/compare/v0.6.0...v0.6.1
[0.6.0]: https://github.com/sithija-jayasinghe/race-control/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/sithija-jayasinghe/race-control/compare/v0.4.2...v0.5.0
[0.4.2]: https://github.com/sithija-jayasinghe/race-control/compare/v0.4.1...v0.4.2
[0.4.1]: https://github.com/sithija-jayasinghe/race-control/compare/v0.4.0...v0.4.1
[0.4.0]: https://github.com/sithija-jayasinghe/race-control/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/sithija-jayasinghe/race-control/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/sithija-jayasinghe/race-control/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/sithija-jayasinghe/race-control/releases/tag/v0.1.0
