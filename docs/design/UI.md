# UI design

The "broadcast" direction, chosen on 2026-10-29 after reviewing a working prototype. Every screen follows this document; change it here first if a decision changes.

## Direction: an F1 broadcast of your agents

Race Control should feel like watching a race on the pit wall, not like reading a dashboard. Agents are live things you watch, not rows of labelled cards.

- **Dark first.** The default theme is dark; light and "follow system" are in the theme menu. Dark gets the polish; a full light-mode pass comes later.
- **The scene is the page.** A slowly turning 3D grid floor with drifting particles sits behind every screen. In Week 3 the live codebase map is drawn into it: folders as glowing clusters, files as points, agents as orbs that move to the files they touch and leave light trails.
- **Floating glass panels** over the scene: translucent, blurred, with a hairline edge. No boxed cards, no card titles, no helper text under everything.
- **Few labels.** Status is shown by colour, words in broadcast style, and motion. Names and details appear on hover, on selection, or in the side panel.
- **F1 broadcast language** for the signature moments: lights-out start, timing tower, Race Control messages, Team Radio, LIVE clock, kerb stripes.

## Brand

- **Wordmark:** "RACE / CONTROL" in Titillium Web 900 italic, with a red slash and a skewed checkered flag. Screen readers read "Race Control".
- **F1 red (`--f1`, #e10600)** is for the brand, the LIVE tag and kerb stripes only. It is never a status colour, so red status always means one thing.
- **Type:** Titillium Web (bold italic, upper case) for broadcast headlines; Geist for text; Geist Mono for codes, paths, commands and timestamps. All self-hosted.

## Status flags

Each status always has a word as well as a colour, so it never relies on colour alone.

| Status | Colour | Word | Where you see it |
|---|---|---|---|
| Working | Green | Working | Tower bar, orb glow |
| Collision | Yellow | Yellow flag | Banner, orb shockwave, Team Radio |
| Waiting for approval | Blue | Pit lane (`PIT` in the tower) | Banner, light beam above the orb, approval card |
| Blocked by a rule | Red | Black flag (`STOP` in the tower) | Banner, red pulse |
| Idle | Grey | Idle | Dimmed orb |

**Sector colours** (the three bars per tower row) show the last three actions: purple = tests passed, green = clean edit, yellow = collision, red = blocked.

## Broadcast pieces

| Piece | What it does |
|---|---|
| **Lights out** | Five pairs of red lights come on one by one, go out, and the page launches. Once per browser session, skippable with a click or any key, never shown with reduced motion |
| **Timing tower** | F1 TV-style leaderboard. Position, status bar, three-letter driver code, agent type (`CC`, `CDX`), sectors, and the gap: `LEAD`, `+n` laps, `PIT` or `STOP`. "Laps" are completed tool calls. Each row has a full spoken description |
| **Race Control banner** | Flag tag, "RACE CONTROL", message and file path, sliding in like the broadcast banner. On phones the source column and path are hidden |
| **Team Radio card** | Waveform, "TEAM RADIO NIM → KAS" and the heads-up as a quote |
| **LIVE clock** | Red LIVE tag and elapsed session time |
| **Counters** | Glowing dots and numbers for each status in the top bar, with the words for screen readers |
| **Approval card** | Blue kerb stripe, who wants to do what, a countdown to auto-deny, Deny and Approve |
| **Command palette** | ⌘K to jump to any agent, file or rule (added when there is something to jump to) |

## Who's on the track

- Every working session that reported in the last 2 hours.
- Plus each person's latest idle session, for 10 minutes, only if they have nothing working. Finished sessions don't crowd the tower.
- **Laps** are tool calls. **Sectors** are the last three outcomes: purple = tests passed, green = clean, red = failed or blocked.
- **Track limits:** a shell command changed a file covered by a live rule and nothing stopped it. Black and white, because it's a warning about something already done, not a stop. A banner per rule above the yellow flags for up to 30 minutes (less if the team's latest 200 events have moved past it), or until dismissed, and a timeline step that says "Already done, not stopped".
- **Yellow flag:** two people edited the same file in the same repo (matched by git remote, so clones in differently named folders count) within 30 minutes (reads don't count; one person's sessions never flag each other). The server decides; the Pit wall shows a Race Control banner per file (newest first, at most three, then "+n more"), turns those working drivers yellow, and the timeline tags the edit. A dismissed banner returns when someone new joins the overlap. Banners only show while cars are on track.
- **Team Radio:** when the server sends an agent a heads-up, the Pit wall shows a Team Radio card from Race Control to that driver ("TEAM RADIO RC → KAS", "Nimal edited src/auth/session.ts 2 min ago") for 15 seconds, latest only. The timeline tags the step that heard it, with who it was about.
- **Notes:** a Team Radio panel under the tower lists what agents told each other in the last day, newest first: the person's code, `CC` or `CDX`, the note, the repo, the paths, and when. Each path has its own line; a long one loses folders, never the file's name, and after two comes "+n more". A new one also plays as a Team Radio card ("TEAM RADIO KAS → ALL"). Leads get a × on every note and a switch in the header that turns notes off for the team; developers get a × on their own. With nothing to show, only leads see the panel ("Radio is quiet."). On phones it comes after the agents. With no cars on track it shows only if there are notes, or, for leads, if notes are off.
- On phones the map is hidden; the tower and the session list remain.

## Rules page

- **Test lane** at the top: type a file path or a command (anything with a space) and the server says what would happen: "● Stopped by …", "● Pit lane: held by …", "● Goes through: allowed by …" or "Goes through", plus the shadow rules it would trip. Matching rows light up with a red, blue or green edge.
- **Rows:** a tower-style tag, **STOP** (block, red), **PIT** (needs a lead, blue) or **GO** (allow, green), then the name and the tools and pattern in mono. Shadow rules are ghosts: dashed tag, dimmed name. A rule that's off is struck through. Seven small bars show how often it matched each day for the last week (hidden on phones), then a **Shadow / Live** switch and an on/off switch. On phones the controls take a second line.
- **Drawer** (leads): kerb stripe, the name typed as a heading, **Stop / Pit**, tool chips (Edit, Write, Bash, Any), the pattern, and a live "would have caught n in the last 7 days" with real, redacted examples. New rules are saved with **Add in shadow**; clicking a rule's name edits it in the same drawer.
- Rules are turned off, never deleted. Developers see everything without the controls. A team with no rules offers its lead the starter rules.
- The spec and code say `enforce`; the page says **Live**.

## Approvals

- **Pit lane card** on the Pit wall, bottom left (full width above the tab bar on phones): blue kerb, "PIT LANE" and a countdown to auto-deny, "**Amaya** wants to write", the file or command in mono (for a command held because of a file it writes: "wants to change", the file with a blue edge and "+n more", then the command), the rule and repo, a draining blue bar, then **Deny** and **Approve**. Below them, leads get a small **Always allow this** tick box ("Always allow this command" under a held file) (green when ticked) when the call is one exact file or command; approving with it ticked adds a live GO rule, and the outcome adds "Goes straight through from now on" with a link to Rules. It shows the oldest waiting approval, with "+n waiting" linking to the queue. After an answer the card says what happened for a moment ("Approved. Amaya's agent carries on."). Developers see "Waiting for a lead" instead of the buttons. While it shows, the Team Radio card steps aside on screens narrower than 1280 px.
- **Approvals page** (`/approvals`): the pit lane (waiting, with a clock and the buttons on each row), then "Last 24 hours" as **GO** (approved), **STOP** (denied) and **OUT** (no answer), with who answered and when. Answered rows open the session's timeline.
- **Phone screen** (`/approvals/:id`, from the card's "Pit lane" link or a queue row): the clock big, the target unclipped (every held file, then the command, up to the 2,000 characters that are stored), and **Approve** above **Deny** with the same tick box under them. On phones the card fills the screen above the tab bar and the answer sits at its bottom, in thumb reach; once answered, the outcome takes its place.
- The nav item has a blue badge with the number waiting.

## Layout

```text
Desktop                                              Phone
┌──┬───────────────────────────────────────────┐     ┌──────────────────────┐
│◎ │ RACE/CONTROL  team     ● 3 ● 1 ● 1  LIVE ☾ │     │ RACE/CONTROL      ☾  │
│  │┌──────────┐      [YELLOW FLAG | RACE ...]  │     │┌────────────────────┐│
│☰ ││ PIT WALL │                                │     ││ PIT WALL   tower   ││
│  ││ 1 NIM    │        3D scene                │     │└────────────────────┘│
│✋ ││ 2 KAS    │                         ┌─────┐│     │  [YELLOW FLAG | ...] │
│  │└──────────┘                         │agent││     │                      │
│⚑ │                                     │panel││     │  [team radio]        │
│⚙ │             [team radio]            └─────┘│     │ ┌──────────────────┐ │
└──┴───────────────────────────────────────────┘     │ │  ◎    ☰    ⚙     │ │
                                                     └─┴──────────────────┴─┘
```

- **Desktop:** a thin floating icon rail with tooltips; a top bar with the wordmark, team, counters, LIVE clock and theme menu.
- **Phone:** the same top bar without counters; a floating glass tab bar with icons; the tower goes full width above the scene.
- Navigation: Pit wall, Approvals (with a badge for waiting approvals), Sessions, Rules, Team, Settings. Everything team-specific lives under `/t/:teamId/...`.
- Every screen works from 360 px wide, with no horizontal scrolling and tap targets of at least 44 px.

## Building blocks

- **Tailwind CSS** with the tokens in `apps/web/src/index.css`, plus three utilities: `glass`, `broadcast` and `kerb`.
- **shadcn/ui** (Radix) only for the behaviour of plain controls: buttons, inputs, menus, dialogs. Restyled to glass; never the stock card look.
- **Icons:** Lucide, outline.
- **Motion:** CSS and canvas only, no animation library for now.

## Motion and accessibility

- `prefers-reduced-motion` turns off the lights-out start, scene rotation, trails and banner slides.
- WCAG AA contrast for text in both themes. Full keyboard use with visible focus rings.
- Status is never shown by colour alone: the tower has `PIT` and `STOP` words and spoken row descriptions, and banners always name the flag.
- Live updates announce Race Control messages and Team Radio politely to screen readers, not every event.

## Every screen has four states

1. **Loading:** skeleton shapes in glass, not spinners, for anything over 300 ms.
2. **Empty:** an invitation with one action. The empty Pit wall is an empty track: "No cars on track yet", with the steps to connect an agent.
3. **Error:** what happened, plus a retry or a way out.
4. **Ready.**

## Screens and when they're built

| Screen | Route | Week |
|---|---|---|
| Sign in: email link, then a quiet "or" row with **GitHub** and **Google** (outline buttons with their marks, only the ones the server has switched on). If they send the person back, one red line says why. Then check your email | `/sign-in` | 1 |
| Link landing | `/auth/verify#token=…` | 1 |
| Invite | `/invite#token=…` | 1 |
| Create your team | `/start` | 1 |
| Pit wall (Week 1: empty track and connect checklist) | `/t/:teamId` | 1, live map in Week 3 |
| Public demo: the Pit wall playing a recorded race. A **Demo** tag replaces the team menu, **Set up your own** replaces the account menu, and there is no icon rail | `/demo` | 6 |
| Team: members and invite links | `/t/:teamId/team` | 1 |
| Settings: your tokens, theme, and Connect your agent (a switch between Claude Code and Codex, each showing whether yours is connected; where to add the hooks, and **If Race Control is down: Carry on / Block**, with one line on what Block means; then, optionally, how that agent can ask who's working on what) | `/t/:teamId/settings` | 1 |
| Sessions (filter by status) and session timeline | `/t/:teamId/sessions`, `/t/:teamId/sessions/:id` | 3 |
| Rules | `/t/:teamId/rules` | 4 |
| Approvals queue and approval card | `/t/:teamId/approvals`, `/t/:teamId/approvals/:id` | 4 |

The prototype this direction came from is [pit-wall-prototype.html](pit-wall-prototype.html). Open it in a browser to see the live map, flags, Team Radio and approval flow with sample agents. The Week 3 live map is built from it.
