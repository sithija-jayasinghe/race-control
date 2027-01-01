# The solo trial, 24 to 31 December 2026

**Result: the trial has to be run again.** Race Control was connected to two of my projects, but it didn't watch any real work that I can confirm. On 25 and 26 December, every hook call from my main project was refused, and I didn't notice until I checked the records on 1 January 2027.

The separate tests did work, and they led to most of the fixes in v0.2.0 to v0.4.2.

## The plan

Run Race Control for a week on my own projects, with real Claude Code sessions and approvals from my phone ([build plan, Week 5](SPEC.md#9-build-plan)). It was a solo trial, because no team could take part.

## What happened in real work

The numbers come from Claude Code's own session records on my Mac, with each call counted once.

| Project | Connected | Real work after that | What Race Control saw |
|---|---|---|---|
| recoverproof | 24 December | 417 tool calls on 25 and 26 December | Nothing: every call was refused |
| portfolio-v3 | 27 December | None, only short tests | The tests |

In recoverproof, 878 hook calls failed over those two days: 417 before a tool ran, 415 after one and 46 at the end of a turn. The rules checked none of that work. For the rest of 24 December the records show no failures, but they don't show that the calls arrived either.

### Problem 1: the Claude desktop app most likely didn't have my token

847 of the failed calls got a 401, which means the token was missing or wrong.

The setup says to add the token to the shell profile. A terminal reads that file, so sessions started from a terminal work. I do my real work in the Claude desktop app, which may not have it. I can't check what the app had on those days, but when I looked on 1 January, the variable was missing. A test session without the token got the same 401, and its command still ran.

It doesn't fail every time: short desktop sessions in portfolio-v3 on 27 December did connect. I don't know yet what made the difference.

### Problem 2: some commands are refused before they reach Race Control

The other 31 failed calls got a 403. Race Control's hook address never answers with that. The block page came from Render's edge, which runs on Cloudflare, before the request reached my server. I don't know exactly what triggers it.

It stopped the rule check for 14 of the 417 tool calls (3%), all shell commands. For those 14 and 3 more, the record sent afterwards was blocked too. I sent the 14 commands again without a token, and all of them were blocked again. Fixing the token won't fix this.

### Why nobody noticed

- By default, an agent carries on when a hook call fails. That is a choice, and it kept my work going.
- Race Control can't show a call it refused or never received. To me, the Pit wall just looked quiet.
- My first check was one short session started from a shell that had the token, which worked. I never checked a session in the desktop app.

## What worked in tests

These used the live site, in small test folders:

- A rule held a migration edit, I approved it from my phone, and the agent carried on.
- A phone notification arrived for a held edit, and approving it let the agent continue.
- With a second account in the same repo, yellow flags and Team Radio heads-ups worked.
- Claude Code and Codex saw each other's notes and claims.
- OpenCode asked who was working on a file, and waited for approval before it created a `.env` file.

In a load test on my Mac, with the CPU limited like Render's free plan, no calls failed with up to 50 simulated developers. Around 5 active developers is where the 50 ms target gets tight.

## What the tests changed

- The first phone test sent no notification, because the agent edited the file from the shell. File rules now cover shell commands and inline Python ([#43](https://github.com/sithija-jayasinghe/race-control/pull/43), [#44](https://github.com/sithija-jayasinghe/race-control/pull/44)).
- Approvals now name the file and the rule, not a long command ([#46](https://github.com/sithija-jayasinghe/race-control/pull/46)).
- Text written inside a command is no longer stored or read as a command ([#55](https://github.com/sithija-jayasinghe/race-control/pull/55), [#57](https://github.com/sithija-jayasinghe/race-control/pull/57)).

## What is still unknown

- Whether the rules get in the way, or hold too much, over a week of real work.
- How much time the hooks add on the live site.
- How other people find the setup, the alerts and being watched.

## Before running it again

1. Give the desktop app its token, and explain how in the Connect panel and the setup guide.
2. Make a broken connection easy to see, so a quiet Pit wall can't hide one.
3. Stop Render's edge from blocking ordinary commands, or at least show when it happens. Blocking when Race Control can't answer is safer, but would stop those commands.
4. Start the week only after a desktop session in each project shows on the Pit wall, and check again every day.
