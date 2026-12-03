# Satchel plugin for Claude Code

Connects Claude Code to a Satchel memory server so the agent uses it without being told to.

- **MCP server** `satchel` at `$SATCHEL_URL/mcp`. Authentication is the server's OAuth
  (Cloudflare Managed OAuth in production): run `/mcp` once and sign in.
- **SessionStart hook**: tells the agent to call `brief` with the current context (the
  project id), thread (the branch), host (this machine's short hostname) and the work the
  repository involves: its main file
  types, the tag `code` when they include code, and tags from top-level dependencies
  (`package.json`, `requirements.txt`). The rules for that work then load with the brief.
  Prints the HEAD commit so the agent can judge the checkpoint, and says when a memory
  belongs to this machine only. After compaction or `/clear` it runs again, and the brief
  reloads the rules.
- **PreToolUse hook** on `brief`, `recall` and `checkpoint`: fills `context`, `thread`,
  `commit` and `host` and, for the main agent's `brief`, the work's `filetypes` and `tags`
  when the agent leaves them out, so names always match. It records what each agent loads. It
  never touches `memorize` or `save_reference`: tying a memory to a machine or to some work
  is the agent's decision.
- **PostToolUse hook** on `brief`: records which file types and tags have rules, from the
  brief's `Tags:` and `File types:` lines.
- **PreToolUse hook** on Write, Edit, MultiEdit and NotebookEdit: before an agent's first
  edit of a file type whose rules it has not loaded, refuses the edit once, saying which
  `recall` loads them. The retry goes through regardless. This is how a subagent, or the main
  agent editing a file type outside the repository's main ones, gets the rules.
- **SubagentStart hook**: tells each subagent Satchel is available and where it is working.
- **PostToolUse hook** on `git commit`: asks the agent to record a hash-only checkpoint
  (`context`, `thread`, `commit`, no summary), once per new commit.
- **Session log** (Stop, SessionEnd and SessionStart hooks): records what each session was for, so a later
  session can find it with `find_sessions` before reading any transcript. See "Session log"
  below.
- **Skill** `satchel`: when to `recall`, `memorize`, `save_reference`, `save_technique` and
  `checkpoint`, and to read a technique before the task it is for.

## Why the hooks only prompt

The hooks never call the server. The OAuth login belongs to Claude Code's MCP connection, and
a shell hook cannot use it. Claude Code's own `mcp_tool` hooks do use that connection, but
they are skipped on `SessionStart` at launch and can only pass fields of the hook's JSON
input, which has no git origin or branch. So the hooks work out the git facts locally and the
agent makes the calls; the PreToolUse hook makes the arguments exact. See
`docs/plugin-oauth.md` for the test results and the fully automatic options left for later.

The hooks need `sh`, `git` and `jq`. Without `jq` the session-start, commit and subagent
hooks still work; the argument filling, the label recording, the first-edit check and the
session log do nothing, and the agent's own arguments are used. The hooks make no network
calls and print nothing when `SATCHEL_URL` is unset. The session log reaches the server
through a `claude -p` run, which uses Claude Code's connection.

They keep small state files per session and agent under `CLAUDE_PLUGIN_DATA` (or a
`satchel-plugin` directory in the temp directory): which labels have rules, which ones each
agent has loaded, and which first edits it has already been asked about. The session log
keeps its own (see "Session log").

## Session log

After a session goes quiet or ends, a background job summarises its transcript and records
it with the `log_session` tool: purpose, main ideas, topics, related PRs, issues and commits, plus the
session id, machine, context, branch, transcript path and times.

- **Stop hook**: after every turn it starts the job with a delay (`SATCHEL_SESSION_LOG_IDLE`,
  600 seconds). When the delay ends the job quits if the transcript changed meanwhile, so
  only the job after the last turn before a quiet spell runs.
- **SessionStart hook**: also starts the sweep (below), detached, at most once an hour per
  machine. It makes no network call and returns at once.
- **SessionEnd hook**: starts the job at once. Both hooks start it fully detached
  (`setsid nohup`) and return immediately.
- **The job** (`scripts/session-log-job.sh`) trims the part of the transcript after the last
  summarised line to the user's prompts, the assistant's text and the names of the tools it
  called (tool output and thinking are dropped), then runs `claude -p` with
  `SATCHEL_SESSION_LOG_MODEL` (`claude-haiku-5-5`), a short system prompt and the previous
  summary. That run is meant to use only ToolSearch and `log_session`:
  `--permission-mode dontAsk` denies every tool that is not allowed, and Satchel's other
  writing tools (`memorize`, `forget`, `save_reference`, `save_technique`, `checkpoint`) are disallowed
  outright. It is stopped after `SATCHEL_SESSION_LOG_TIMEOUT` (300 seconds; needs the
  `timeout` command, which stock macOS lacks). It saves no transcript of its own
  (`--no-session-persistence`) and
  has `SATCHEL_SESSION_LOG_JOB=1` set, which makes every Satchel hook do nothing. Its own
  hooks (`scripts/session-log-tool-hook.sh`, passed with `--settings`) fill the session's
  facts into the call, so ids and paths are exact whatever the model writes, and record the
  result. Only then does the job move its position forward; a failed run leaves it where it
  was, and the sweep retries it (see below). One run per session at a time:
  a later job waits for the lock up to `SATCHEL_SESSION_LOG_LOCK_WAIT` (600 seconds), then
  gives up.
- **Your permission rules apply to the job.** dontAsk still honours `permissions.allow`
  rules in your settings and PreToolUse hooks that approve calls. The transcript it reads is
  untrusted text, so a broad allow rule (`mcp__*`, or another server's write tools) lets an
  instruction planted in a transcript reach those tools. Keep allow rules narrow.
- Subagent transcripts are skipped, and so is a session whose trimmed transcript is shorter
  than `SATCHEL_SESSION_LOG_MIN_BYTES` (1,500) until it grows.
- It uses Claude Code's own login and MCP connection: no network calls from the hooks, and
  no credential of its own. It needs `jq` and `claude` on the `PATH`.

State lives under `$XDG_STATE_HOME/satchel-plugin/session-log/` (default
`~/.local/state/...`), one directory per session: `position` (transcript lines summarised),
`summary.json`, `retry-after` and `failures` after a failed run, the last run's output (`last-run.json` has the cost; the prompt, a copy of
the trimmed transcript, is deleted after each run), and `sweep-last` and a shared `job.log`. The sweep drops
state not touched for 30 days and keeps `job.log` under about 1 MB. Not under `CLAUDE_PLUGIN_DATA`, because the sweep runs outside Claude Code.

**Sweep** (catches up on jobs that failed or never ran, such as sessions from before the
plugin had a Stop hook): `scripts/session-log-sweep.sh [--days 2] [--limit 20] [--dry-run]`
logs every main transcript modified in the last days, quiet for `SATCHEL_SESSION_LOG_IDLE`,
that has lines past its last summary (and past where the job last found it too short).
`--dry-run` lists them and writes nothing. No cron is needed: every SessionStart starts it
detached, and a timestamp file `sweep-last` in the state folder (taken atomically, so
sessions starting together run one sweep) holds that to once per `SATCHEL_SESSION_LOG_SWEEP`
seconds (3600). `SATCHEL_SESSION_LOG_SWEEP=off` turns the automatic sweep off; you can still
run the script by hand or from cron. It never runs inside the summary run, or when the
session log is off.

A failed run is retried by the sweep, not hammered:

- **Usage or rate limit** (the run returns an API 429): the job records `retry-after` in the
  session's state, the moment the limit lifts when its message says it ("resets 9pm
  (America/Toronto)"; reading it needs GNU `date`), else an hour from now. The sweep skips
  the session until then and stops at the first limit it hits, since every later run would
  hit it too. Limits do not count as failures.
- **Any other failure** (including a timeout): `retry-after` is an hour after the first,
  two after the second, and so on. After `SATCHEL_SESSION_LOG_MAX_FAILURES` (5) in a row the
  sweep leaves the session alone until its transcript grows.

| Setting | Default | Meaning |
|---|---|---|
| `SATCHEL_SESSION_LOG` | on | `off` turns the session log off |
| `SATCHEL_SESSION_LOG_SWEEP` | `3600` | Seconds between the sweeps SessionStart starts; `off` or `0` turns them off |
| `SATCHEL_SESSION_LOG_MAX_FAILURES` | `5` | Failed runs in a row before the sweep stops retrying a session until it grows |
| `SATCHEL_SESSION_LOG_IDLE` | `600` | Seconds a session must be quiet before it is logged |
| `SATCHEL_SESSION_LOG_MODEL` | `claude-haiku-5-5` | Model of the summary run |
| `SATCHEL_SESSION_LOG_MIN_BYTES` | `1500` | A session shorter than this (trimmed) is not logged yet |
| `SATCHEL_SESSION_LOG_MAX_BYTES` | `60000` | The trimmed text sent is cut to this, keeping its start and end |
| `SATCHEL_SESSION_LOG_TIMEOUT` | `300` | Seconds the summary run may take |
| `SATCHEL_SESSION_LOG_LOCK_WAIT` | `600` | Seconds a job waits for another run of the same session |
| `SATCHEL_SESSION_LOG_CLAUDE` | `claude` | The command run as `claude -p` (tests use a fake) |
| `SATCHEL_SESSION_LOG_STATE` | see above | Where the job keeps its state |

Set them like `SATCHEL_URL`, in the shell or under `env` in `~/.claude/settings.json`.

## Install

From a local clone:

```
/plugin marketplace add /path/to/satchel
/plugin install satchel@satchel-plugins
```

From git (replace with the real URL):

```
/plugin marketplace add <git-url-or-owner/repo>
/plugin install satchel@satchel-plugins
```

Shell equivalents: `claude plugin marketplace add <path-or-url>` and
`claude plugin install satchel@satchel-plugins`. Restart Claude Code afterwards.

## Configuration

Set `SATCHEL_URL` in the shell that starts Claude Code (or under `env` in
`~/.claude/settings.json`): the base URL of the server, no trailing path, e.g.
`https://satchel.example.com`. Then run `/mcp`, select `satchel` and sign in.

If the same server is already configured elsewhere (user, project or managed MCP config),
Claude Code connects that definition and skips the plugin's duplicate; the hooks work with
either, as long as `SATCHEL_URL` is set.

Local development against a server started with `SATCHEL_TOKEN=dev` has no OAuth. Add the
server yourself with the token as a header; it takes precedence over the plugin's copy:

```bash
claude mcp add --transport http satchel http://127.0.0.1:8787/mcp --header "Authorization: Bearer dev"
export SATCHEL_URL=http://127.0.0.1:8787
```

## Turning off built-in auto memory (optional, later)

Once you trust Satchel, you can stop Claude Code writing its own memory files so there is
one store. In `~/.claude/settings.json`:

```json
{ "autoMemoryEnabled": false }
```

Leave this for later; the two can run side by side. The setting is documented on
https://code.claude.com/docs/en/memory.md, which also gives `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`
as the environment-variable form.

## Notes

- The context is the project id: the `origin` remote reduced to `host/owner/repo`,
  lower-cased, without `.git`; with no remote it is the directory name. The thread is the
  branch.
- The PreToolUse hook fills arguments only for the local context. A call that names another
  context (a `checkpoint` for work outside the repository, say) is left as written, and so
  is a call that already has every argument.
- When it rewrites a call it also approves it, so `brief` and `checkpoint` run without a
  permission prompt. A call it leaves alone goes through the normal permission rules.
- On a detached HEAD the commit hook stays silent, and the brief covers all checkpoints of
  the context.
- The commit hook reads the Bash command itself rather than trusting the `if` filter, which
  also lets through commands Claude Code cannot analyse (a `~` in an assignment,
  `${VAR:-x}`). It finds the repository from the command's `cd <dir>` and `git -C <dir>`,
  since the hook's `cwd` is the session's directory, not one the command moved into, and
  accepts `git -c key=value commit`. It stays silent when HEAD is more than 10 minutes old
  (the commit failed) and for a commit it already asked about. A path built from a shell
  variable cannot be resolved, so that commit is left to the agent's own `checkpoint` at
  the end of work.
