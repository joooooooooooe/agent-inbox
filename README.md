# Agent Inbox

[![Tests](https://github.com/joooooooooooe/agent-inbox/actions/workflows/test.yml/badge.svg)](https://github.com/joooooooooooe/agent-inbox/actions/workflows/test.yml)

**One place for agents to ask you—and for you to send questions and ideas back.**

We work on multiple projects, at varying stages of development, and often our agents
need to ask us to review, approve, test, or just be aware of something. Agent Inbox
captures it all in one place, with clear next steps.

![The inbox: questions from agents and messages to agents across projects, with an agent's reply open](docs/images/inbox.png)

## Overview

When you have several coding agents working across several repositories, they often hit
decisions only you can make. Today each one asks in its own session, and the question is
only visible while you're looking at it. The problem multiplies when you're using
different model providers with their own apps, harnesses, and workflows. 
An agent that stops on a question you never saw is an agent doing nothing for an hour.

Agent Inbox gives them one place to ask and you one place to answer. Agents file questions as
JSON files; you answer them in a local web app; the answers are written back where the agents
will look for them. Nothing leaves your machine unless you
[connect a second one](#use-it-from-more-than-one-machine).

Works with any coding agent that runs on your machine and can run shell commands. 
Built-in setup for Claude Code and Codex. Others need a short snippet in AGENTS.md 
or their own instructions file.

Use **Send to agents** to capture a message without deciding whether it is a bug, an
existing feature, or future work. Choose a project (or **Not sure**) and one of three
priorities: **Address Now**, **Fit into planned work**, or **Keep for later**.
The app does not launch or interrupt an agent. An eligible owner picks it up at an
existing Inbox checkpoint, checks what exists/plans, and replies with findings and
where any work belongs. Priority controls the response checkpoint, not a delivery promise.

**Needs you** retains agent questions. **For agents** shows your intake and questions
returned for rewriting. **Updates** shows unread agent responses; **Answered** and
**History** list what you settled in the last week, newest first, so a just-sent answer
is one click away. Questions settled longer ago move to `requests/archive/`, where agents
and digests still find them; the app no longer shows them, so open those files directly. You can reply, change priority/project, withdraw, or reopen. Original
messages are preserved. A linked plan is labelled as scheduled work, not completed work.

While the inbox page is open, a soft two-note chime announces new agent questions
and replies across all projects. Click **Enable sound** once after opening the page
(browsers need a click before playing audio), use **Test sound** to preview it, and
click **Sound on** to mute. The sound preference is remembered in this browser.
Existing messages on page load, your own messages, and read/status changes stay
quiet; multiple arrivals in one refresh play one chime. The page must stay open;
background browser throttling can delay a chime.

Agent startup remains one check, not a new reading path:

```text
node "<data-dir>/tools/agent.js" check <project> --topic "your task" --request <awaited-id>
```

The optional topic narrows discovery; explicit awaited cards and next-check submissions
remain visible. Results are bounded previews with file paths and explicit pagination.
Open only relevant records. Unassigned intake appears as at most three routing-only
previews for owners; bounded workers do not investigate other projects. No global
"consumed" flag hides a message from a later agent. `--help` explains action commands
when needed. Existing answer digests remain searchable history, not mandatory startup
reading. The helper and file protocol work with the server closed.

## Try it

```bash
node demo.js
```

That seeds a throwaway inbox with sample questions, starts the server, and opens it. Your own
data is untouched, and the temporary store is deleted when you stop it with Ctrl+C. No install
step, no dependencies — the whole project is Node's standard library and one HTML file.

Requires Node 20 or newer. A few things worth trying once it opens:

- **Send a message to agents**, then find it under **For agents**.
- **Open Updates** to read the sample agent response, and mark it read.
- **Answer the top question** and watch it leave **Needs you** and land in **Answered**.
- **Open "S1 blocked on D-103 exception scope."** It is written in agent jargon, so it
  carries the app's advisory `CLARITY` badge. **Return for rewrite** bounces it back to the
  agent with your reason.
- **After answering anything, look at `answers/orchard.md`** in the store the demo names on
  startup. That generated file is what the agent reads to learn what you decided.

## The idea

**The file protocol is the contract; the app is only a viewer.**

An agent participates using nothing but the filesystem. To ask, it writes one JSON file into
`~/.agent-inbox/requests/`. To find out what you said, it reads that file again, or reads the
generated per-project digest at `~/.agent-inbox/answers/<project>.md`. The server does not
need to be running for either. Nothing has to be installed in the agent's environment, and
agents that know nothing about each other can all use it.

That constraint is what makes it work across tools. Claude Code, Codex, and anything else that
can write a file are all first-class, because writing a file is the entire integration.

```
~/.agent-inbox/
  PROTOCOL.md            the contract agents read
  projects.json          registry: slug -> { name, repo, mirror? }
  requests/<id>.json     one file per question; the answer is written into the same file
  submissions/sub-<id>.json  operator intake, claims, attributed replies, linked work
  answers/<slug>.md      generated digest of settled questions, per project
  tools/agent.js         installed offline combined check and claim/response helper
```

### Keep instructions and technical details separate

Put the question or operator action in `ask`, shared context in `background`, and each
option's effect and cost in its `description`. Supporting file paths, symbols, decision
references, and implementation notes go in `technical_context`, which the app keeps collapsed.

The app's existing clarity checks are advisory. You can return a request to its author with
a specific reason; the agent addresses that feedback and reopens it.

### Reading what a question refers to

When a question mentions a markdown file in its project's repository, the app turns it into a
link and renders the document in place. Useful when the answer depends on a design doc you
half-remember.

An agent can point at a section rather than a whole document —
`docs/plan.md#storage-format` opens it at that heading, using GitHub's slug rule so the
anchor an agent would write for GitHub already works. Hovering any heading in a rendered
document gives you a link back to that section, which is the reference to paste into the
next request.

![A design document rendered inside the inbox](docs/images/document.png)

Rendering is a small parser in [`public/markdown.js`](public/markdown.js) with no
dependencies.

## Install it for real

```bash
git clone https://github.com/joooooooooooe/agent-inbox
cd agent-inbox
node setup.js
```

`setup.js` is idempotent and safe to re-run. It creates the data store at `~/.agent-inbox`,
writes `PROTOCOL.md` with this machine's paths, installs the offline helper and skills at
`~/.claude/skills/agent-inbox/` and `~/.agents/skills/agent-inbox/` for Claude and Codex.
Edits to those installed copies are replaced the next time it runs, so change
`skill/agent-inbox/` in this repo instead, and run it again on each machine.

Then start it:

```bash
npm start
```

and open <http://127.0.0.1:7717>. On Windows, `start-inbox.cmd` starts the server and opens the
browser in one step; on macOS and Linux, `./start-inbox.sh` does the same.

| Variable | Default | Purpose |
|---|---|---|
| `AGENT_INBOX_PORT` | `7717` | Listen port |
| `AGENT_INBOX_DATA_DIR` | `~/.agent-inbox` | Where the data store lives |

Settings for more than one machine live in `network.json` in the data store; see
[Use it from more than one machine](#use-it-from-more-than-one-machine).

### Register your projects

Edit `~/.agent-inbox/projects.json`:

```json
{
  "schema_version": 1,
  "projects": {
    "myproject": {
      "name": "MyProject",
      "repo": "/home/you/code/myproject",
      "mirror": "dev/agent-answers.md"
    }
  }
}
```

`name` is the display name. `repo` is where the project lives, which is what lets the app
resolve documents a question links to. `mirror` is optional: a path inside the repo where the
answers digest is copied after every answer, so agents find decisions without leaving their own
working directory. A missing repo or a bad mirror path never breaks answering — it shows up as
a warning.

Questions from unregistered projects still work; registering only adds the display name,
mirroring, and document links.

Set an optional top-level `"default_project": "myproject"` in this registry to choose
the initial project in Send to agents. Display names come from each project's `name`.

### Point your agents at it

Your agents pick up the skill automatically after `setup.js`: Claude Code and Codex both
discover it. For any other agent, paste the snippet in section 5 of
`~/.agent-inbox/PROTOCOL.md` into the repo's `AGENTS.md` or its own instructions file.

## Use it from more than one machine

If your agents work on more than one computer, each computer keeps its own inbox, and
agents keep writing plain files to their own machine's store. A question never fails to
file because another computer is off. What you add is a view: each inbox can show the
other machines' questions and messages next to its own, labelled by machine, and
anything you do to one of them (answer, return, withdraw, reply, send a message to a
project there) is carried out by the machine that holds it, so the answer lands where
the asking agent reads it. If a machine stops responding, the app says so in a banner and
keeps its last known cards listed for five minutes, then shows everything else. A card you
have open stays open, and unsent text is kept in your browser until you send it, even if
you open another card or reload the page.

This is off unless you create `network.json` in the data store. Each server talks to
the others over HTTP with a shared token; your browser still only talks to the inbox
on its own machine, at <http://127.0.0.1:7717>, and never sees the token.

**1. Make a token** (once, then use the same one on every machine):

```bash
node -e "console.log(require('node:crypto').randomBytes(24).toString('base64url'))"
```

**2. Write `network.json` on each machine.** Here a desk at `192.168.1.10` and a
laptop at `192.168.1.20`, each showing the other. On the desk:

```json
{
  "name": "desk",
  "listen": "0.0.0.0",
  "token": "<the token>",
  "remotes": [
    { "name": "laptop", "url": "http://192.168.1.20:7717" }
  ]
}
```

and on the laptop the same with `"name": "laptop"` and a remote named `desk` at
`http://192.168.1.10:7717`.

| Key | Default | Purpose |
|---|---|---|
| `name` | the computer's hostname | How this machine's records are labelled |
| `listen` | `127.0.0.1` | Address to listen on. Anything other than loopback lets other machines connect, and then `token` is required (at least 16 characters) |
| `token` | none | The secret other machines must present, and the one this machine presents to its remotes |
| `remotes` | `[]` | Other inboxes to show here: `name`, `url` (scheme, host and port only), and an optional `token` if that machine uses a different one |

A machine only needs `listen` if others should see it, and only needs `remotes` if it
should show others. To read a laptop's questions from a desk and never the reverse, the
laptop sets `listen` and `token`, and the desk sets `token` and `remotes`. A
`network.json` the server cannot understand stops it from starting, with a message
saying why, rather than guessing.

**3. Let the port through the firewall** on each machine that sets `listen`. On
Windows, from an administrator PowerShell:

```powershell
New-NetFirewallRule -DisplayName "Agent Inbox" -Direction Inbound -Protocol TCP -LocalPort 7717 -RemoteAddress LocalSubnet -Action Allow -Profile Private
```

That rule only applies while Windows treats the network as Private. On macOS, allow
incoming connections for `node` when asked; on Linux, open the port in your firewall
if one is running.

**4. Restart each server** and open <http://127.0.0.1:7717> as usual. To check a
remote from the command line, ask it for its state with the token:

```bash
curl -H "Authorization: Bearer <the token>" http://192.168.1.20:7717/api/state?local=1
```

Agents need no change: they read and write their own machine's store exactly as
before, and `PROTOCOL.md` is the same on every machine. Register each project in
`projects.json` on the machine where its agents work, with that machine's paths. The
**Send to agents** list then offers each machine's projects, so a message to a project
is filed where its agents will find it.

## Security

It is a local web server that reads and writes files, so the boundaries are worth stating:

- **Binds `127.0.0.1` by default**, and every `/api/` route — reads included — requires a
  `Host` header of `127.0.0.1:<port>` or `localhost:<port>`. Binding loopback alone would
  not be enough: DNS rebinding can make a hostile page same-origin with the inbox, and the
  `Host` check is what a browser will not let that page forge. No CORS headers are ever
  sent.
- **Other machines are refused unless `network.json` lets them in**, and then every
  request from another machine, pages included, must carry the shared token
  (`Authorization: Bearer <token>`). A request that presents a wrong token is refused
  even from this machine. The token is compared in constant time and is never sent to
  the browser. Forwarding to a remote is limited to actions on existing questions and
  messages, plus filing a message; it cannot create questions there or chain on to a
  further machine.
- **Traffic between machines is plain HTTP.** The token and every question cross the
  network unencrypted, so only use `listen` on a network you trust, such as your home
  network. Over anything else, put the machines on a private network (a VPN such as
  WireGuard or Tailscale) or an SSH tunnel and point `url` at that. Anyone who can read
  `network.json`, including agents running as your user, can read the token.
- **Documents are resolved inside the requesting project's own repository**, must be markdown,
  must already exist, and are size-capped. A path that escapes the repo is refused, including
  the case of a sibling directory whose name merely starts with the repo's name.
- **Text is inserted as text.** Agent-authored fields and document contents alike become DOM
  text nodes, and the markdown parser emits data rather than markup, so a document cannot
  introduce script.
- Request bodies are capped at 1 MB, request ids are validated before any filesystem access,
  and every write is atomic (write to a temporary file, then rename).

## Tests

```bash
npm test
```

No dependencies, no runner to install — `node --test` over `test/`. The suite covers:

- the store layer and the HTTP layer (host gate, content-type gate, body cap, traversal gate,
  routes);
- messages to agents: claims and their expiry, revision checks, read receipts, routing rules,
  and two separate processes racing to claim the same message;
- the agent check: project and topic filtering, paging, and cards an agent is waiting on;
- the new-arrival chime: what plays a sound, what stays quiet, and what happens when audio or
  browser storage is unavailable;
- more than one machine: reading `network.json`, the token check, remote questions shown
  beside local ones, answers and messages written to the machine that holds them, and a
  remote that is offline, stalls, or refuses the token;
- `setup.js`, the document resolver, and the markdown parser.

Everything runs against temporary directories and never touches your real data store.
[GitHub Actions](.github/workflows/test.yml) runs the suite on Windows, macOS, and Linux for
every push.

## Auto-start on login (optional)

<details>
<summary>Windows — Task Scheduler</summary>

1. **Task Scheduler** → *Create Task…*
2. **General:** name it `Agent Inbox`; select *Run only when user is logged on*.
3. **Triggers:** *New…* → *At log on* → your user.
4. **Actions:** *New…* → *Start a program*:
   - Program/script: `C:\Program Files\nodejs\node.exe`
   - Arguments: `server.js`
   - Start in: your clone folder
5. **Conditions:** untick *Start the task only if the computer is on AC power*.

</details>

<details>
<summary>macOS — launchd, or Linux — systemd</summary>

On macOS, a `~/Library/LaunchAgents/agent-inbox.plist` running
`/usr/local/bin/node /path/to/agent-inbox/server.js` with `RunAtLoad`. On Linux, a systemd user
unit doing the same with `WantedBy=default.target`.

</details>

## HTTP API

Localhost only, unless `network.json` lets other machines in with the token. POSTs require
`Content-Type: application/json`.

| Route | Method | Purpose |
|---|---|---|
| `/api/state` | GET | `{ machine, page_version, projects, requests, submissions, invalid }` — files are checked on every call and read again when they changed. An open page reloads itself when `page_version` changes, or shows a banner while you are typing. With remotes, their records are added, each with a `machine` field, plus a `remotes` list of `{ name, status, error?, as_of?, projects? }`, where `as_of` dates the last known records of a machine that is not responding; `?local=1` leaves them out |
| `/api/submissions` | POST | `{ project?, message, title?, priority? }` — operator intake |
| `/api/submissions/<id>/operator` | POST | `{ expected_revision, action, ... }` — reply, priority, project, withdraw, reopen |
| `/api/submissions/<id>/read` | POST | `{ through }` — mark displayed events read, without changing claim/revision |
| `/api/check` | POST | `{ project, topic?, requests?, offset?, limit?, since? }` — same compact combined project check |
| `/api/requests` | POST | Create a question |
| `/api/requests/<id>/answer` | POST | `{ value, notes?, force? }` — answer it; `409` if already settled unless `force` |
| `/api/requests/<id>/status` | POST | `{ status, superseded_by?, returned_reason? }` — reopen, withdraw, supersede, or return for rewrite |
| `/api/requests/<id>/archive` | POST | File a settled question away |
| `/api/file` | POST | `{ id, path }` — read a markdown document from that question's repo |
| `/api/remotes/<name>/<route>` | POST | The same request, carried out by the remote machine `<name>`, for the `requests/<id>/…`, `submissions`, `submissions/<id>/…` and `file` routes |

Submission writes from the UI and agent helper share an exclusive filesystem mutation
lock. Agent claims expire after 30 minutes; response writes require the current revision
and claim owner/token. Operator corrections invalidate stale claims, while read receipts
do not. Agent responses never enter the operator's standing-answer digests. If a process
crashes during a short mutation, the leftover lock is reported rather than automatically
stolen. Check its recorded process before removing it. Existing question files keep their
v1 schema; there is no migration of answers or question history.

## How this was built

Every line of this was written by Claude, working from a spec it wrote and a plan a second
agent produced from that spec. Both are in `docs/`, unedited, alongside the design arguments
for later changes:

- [`docs/2026-08-07-agent-inbox-design.md`](docs/2026-08-07-agent-inbox-design.md) — the
  original design spec
- [`docs/2026-08-07-implementation-plan.md`](docs/2026-08-07-implementation-plan.md) — the
  implementation plan, handed verbatim to the builder
- [`docs/2026-08-16-project-tracking-design.md`](docs/2026-08-16-project-tracking-design.md) —
  a proposal to extend the inbox into project tracking, which argues *against* the shape it was
  asked for and recommends a different one

The third is the most interesting, and the reason the inbox exists: the question of whether to
merge tracked work into the questions list is exactly the kind of decision that needs a human,
and exactly the kind that gets lost in a terminal.

## License

MIT — see [LICENSE](LICENSE).
