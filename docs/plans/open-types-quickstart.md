# Sketch: Satchel quick start under open types

Status: a sketch for the open idea in `open-types.md`, written as the documentation would
read if that idea were built. Nothing here exists yet. It has three parts: the quick-start
page, the tool list, and a full example configuration file.

---

## Part 1: Quick start

### What Satchel is

Satchel is a notebook that your AI agents keep for you. It runs as one small server that
every agent you use can reach (Claude Code, the Claude apps, anything that speaks MCP, the
Model Context Protocol that agents use to call outside tools). Agents save what they learn
into it, and when a new conversation starts, Satchel hands the agent the part of the
notebook that matters for the work at hand, without the agent having to think of looking.

Each note is a plain Markdown file in a git repository on your server. The fields at the
top of the file (the frontmatter) hold the note's structured data, and the text below them
is the note itself. You can open, edit and back up these files like any others. Every
change an agent makes is one git commit, so you can see what changed and undo it.

### The five ideas

**1. Every note has a type.** A type says what fields a note has, which values they
accept, when an agent should save one, and how the note looks in a list. Satchel ships
with five types:

- `memory`: one fact, rule or preference ("Jasper's time zone is America/Toronto").
- `technique`: your steps for one kind of task, meant to be followed (how you outline).
- `reference`: material kept word for word, such as a config file or a template.
- `checkpoint`: where work stopped on one branch or undertaking.
- `session`: a summary of one past conversation and where its transcript is.

You add your own types, such as a task, a decision, a person or an apartment listing, in
one file called `satchel.yaml`. The built-in types are written in the same language, so
anything they do, your types can do too.

**2. Every note knows where it applies.** Some fields belong to every note whatever its
type:

- `scope`: whether the note applies everywhere (`global`), only inside one *context*
  (a repository, or an undertaking with no code, such as "apartment-search"), or only on
  one machine (`host`).
- `about`: the people, places and things the note concerns, written `person:alice` or
  `place:lisbon`.
- `filetypes` and `tags`: labels that say which work a rule is for, such as `ts` files or
  the `svelte` library.
- `origin`: whether you said it yourself (`stated`), an agent concluded it (`inferred`),
  or it came from somewhere else (`imported`). Agents only say "you told me" of stated
  notes.
- `expires`: when the note stops applying. Expired notes disappear from every result.

**3. The brief is built from views.** At the start of each conversation an agent calls
`brief`, which returns a fixed-size digest of the notebook. The brief is a list of
*views*. A view is a saved search with a size budget: "open tasks in this context, most
urgent first, at most 1,500 characters". Satchel runs the views in order and cuts each one
cleanly at its budget, with a line saying what was left out and how to get the rest.
Agents act on what the brief puts in front of them far more dependably than they search,
so a view in the brief is how you make sure a kind of note gets used.

**4. Agents search with filters.** `recall` searches by meaning and by words, and it also
accepts a filter written in MongoDB's query syntax, a JSON format for describing which
records to match that most models already know well:

```json
{ "type": "task", "where": { "status": { "$in": ["open", "blocked"] }, "due": { "$lte": "2026-12-31" } } }
```

Satchel adds its own conditions to every filter, so an agent never sees notes scoped to a
context or machine it did not name. When a filter names a field the type lacks or a value
it does not allow, the error lists the real fields and values, so the agent can fix its
filter on the next try.

**5. Notes link to each other.** A link comes from a link field (`supersedes: d_7k2m9qxa`),
from an `about` entity, or from a wikilink in the text (`[[d_7k2m9qxa]]`). Links name ids,
so renaming a note breaks nothing, and Satchel shows them with the note's title. Satchel
tracks links in both directions: `read` ends with the notes that link to this one, and the
`links` tool walks them.

### Run it

```sh
docker run -d -p 8787:8787 -v satchel-data:/data -e SATCHEL_TOKEN=change-me \
  ghcr.io/wellcaffeinated/satchel
```

Point your agent's MCP settings at `http://localhost:8787/mcp` with that token. With no
`satchel.yaml`, Satchel behaves as an agent memory with the five built-in types and the
default brief. Everything below is optional.

### Add your first type

Suppose you want agents to keep a list of tasks for each project. Create `satchel.yaml`
at the top of the data repository (`/data/repo/satchel.yaml` in the container) and add:

```yaml
types:
  task:
    id_prefix: k
    when_to_save: when the user asks to note something to do later, or work is left unfinished
    fields:
      title:    { type: text, max: 120, required: true }
      status:   { type: choice, of: [open, blocked, done], default: open }
      priority: { type: choice, of: [low, normal, high], default: normal }
      due:      { type: date }
    scopes: [context]
    line: "{priority} {title} ({status}{, due {due}})"
```

Save the file. Satchel notices the change, checks it, and applies it; if the file has a
mistake, Satchel keeps the previous version and the `review` tool names the error. From
now on the `save` tool lists `task` among the types it accepts, with your `when_to_save`
line as the guidance an agent uses to choose it. Ask an agent to "note that the export
script needs a retry" and it saves a file like this:

```markdown
---
id: k_3qm8x2va
type: task
scope: context
context: github.com/me/app
title: Add retries to the export script
status: open
priority: normal
origin: stated
created: 2026-12-05T15:02:00Z
updated: 2026-12-05T15:02:00Z
rev: 1
source: claude-code
---
The nightly export fails about once a week on a dropped connection.
```

### Put it in the brief

A saved task is only found when an agent thinks to search for it. To have open tasks
appear at the start of every conversation in that project, add a view and name it in the
brief:

```yaml
views:
  open-tasks:
    title: Open tasks
    from: task
    where: { status: { $in: [open, blocked] }, context: $context }
    sort: [-priority, due]
    budget: 1500

brief:
  sections: [core, techniques, map, open-tasks, loaded-for-work, checkpoint, recent-sessions]
```

`$context` is the context the agent passed to `brief`. When a brief has no context, a
view that needs one is left out. Agents can also run a view by name at any time with
`recall` and `view: "open-tasks"`, which fetches the part the budget cut.

### Change a type later

Adding a field, a choice or a view takes effect as soon as you save. Renaming a field or
narrowing a choice would leave existing notes invalid, so Satchel refuses that edit and
tells you to run a migration instead:

```sh
satchel migrate rename-field task.priority importance
satchel migrate rename-choice task.status blocked waiting
```

A migration rewrites every affected note and `satchel.yaml` together, in one git commit.

### What stays fixed

Some behaviour belongs to every type, and configuration cannot turn it off:

- Visibility: an agent only sees context-scoped and host-scoped notes for the context and
  machine it names.
- Whole-note checks: an update is checked as a complete note, so a partial change can never
  leave a note that a fresh save would have refused.
- Version checks: every note carries a revision number (`rev`). An update may name the
  revision it read, and if another agent changed the note in between, Satchel refuses the
  update and returns the current note instead of overwriting it silently.
- Provenance: `origin`, `source` (which agent wrote it), and the dates are always kept.
- History: every write is a git commit.

---

## Part 2: Tools

Satchel's tool list is partly fixed and partly generated from `satchel.yaml`. A type or a
view can ask for a tool of its own (`tool:` in its definition), which gives it a precise
description and input schema, and lets a client allow or deny that one tool by name. Types
without their own tool are saved through `save`, whose description lists each type with
its `when_to_save` line. When `satchel.yaml` changes, the server tells connected clients
that the tool list changed.

Always present:

| Tool | Description |
|---|---|
| `brief` | Load the start-of-conversation digest: the views in the brief, run for this context, thread, machine, work labels and entities. |
| `recall` | Find notes of any type by meaning, by words, by a filter in MongoDB query syntax, or by running a named view, a page at a time. |
| `read` | Return one note in full, with its outgoing links and the notes that link to it. |
| `save` | Create a note of any type, or update one by id, checked as a whole against its type and refused if it changed since you read it. |
| `links` | List the notes linked to or from a note, grouped by relation, up to two steps away. |
| `describe` | Show a type's fields, allowed values and save guidance, or a view's filter and the arguments it needs. |
| `forget` | Delete a note by id, and name any notes left linking to nothing. |
| `review` | Report upkeep work: near-duplicates, notes no agent has read in months, broken links, expiring notes and errors in `satchel.yaml`. |

Generated from the built-in definitions (each is an ordinary type or view that asks for its
own tool):

| Tool | From | Description |
|---|---|---|
| `memorize` | type `memory` | Save one fact, rule or preference the user stated or that would save time later. |
| `save_technique` | type `technique` | Save the user's own steps for one kind of task, to be followed the next time that task comes up. |
| `save_reference` | type `reference` | Save material to keep word for word, such as a config file, a template or a checklist. |
| `checkpoint` | type `checkpoint` | Record where work stopped on one thread of a context, replacing the previous checkpoint for that thread. |
| `log_session` | type `session` | Create or update the summary of one conversation, with where its transcript is. |
| `find_sessions` | view `sessions` | Find earlier conversations by topic, context, machine or branch, newest first. |

Generated from the example configuration in Part 3:

| Tool | From | Description |
|---|---|---|
| `add_task` | type `task` | Note something to do later in this context, or work left unfinished. |
| `upcoming` | view `upcoming` | List events and due tasks in the next 14 days. |

---

## Part 3: Example `satchel.yaml`

```yaml
# satchel.yaml: the owner's types, views and brief.
#
# Lives at the top of the data repository (repo/satchel.yaml). Satchel reads it at start-up
# and whenever it changes. A version with an error is not applied: the previous one stays
# in force, and `review` names the error.
#
# The built-in types (memory, technique, reference, checkpoint, session) and views come
# first. Entries here with a new name add to them; entries with a built-in's name change
# only the settings they give.

# ─────────────────────────────────────────────────────────────────────────────
# Types
#
# Every note, whatever its type, also has: id, type, scope, context, host, about,
# filetypes, tags, origin, expires, created, updated, rev and source. A type lists only
# its own fields.
#
# Field types:
#   text        a single line; `max` sets the length
#   number
#   boolean
#   date        YYYY-MM-DD or a full timestamp; `default: today` is allowed
#   choice      one value from `of`
#   link        the id of another note; `to` limits it to one type
#   entity      an `about`-style value such as person:alice
#   topic       a name from topics.yaml (agents may add one with a trigger line)
#   url
# Add `many: true` for a list, `required: true` when a save must give it, and
# `default:` for the value used when it is left out.
# ─────────────────────────────────────────────────────────────────────────────
types:

  task:
    id_prefix: k                       # ids look like k_3qm8x2va; must not clash
    tool:                              # own tool, so the description is precise and a
      name: add_task                   # client can deny it alone; without `tool` tasks
                                       # are saved through `save`
      description: Note something to do later in this context, or work left unfinished.
    when_to_save: >-
      when the user asks to note something to do later, or work is left unfinished at
      the end of a session
    fields:
      title:      { type: text, max: 120, required: true }
      status:     { type: choice, of: [open, blocked, done, dropped], default: open }
      priority:   { type: choice, of: [low, normal, high], default: normal }
      due:        { type: date }
      blocked_by: { type: link, to: task, many: true }
    body: { max: 3000 }                # optional; the details
    scopes: [context]                  # a task always belongs to one context
    status_changes:                    # allowed moves; anything else is refused
      open:    [blocked, done, dropped]
      blocked: [open, done, dropped]
      done:    [open]
    expire:                            # finished tasks drop out after a month
      when: { status: { $in: [done, dropped] } }
      after: 30d
    line: "{priority} {title} ({status}{, due {due}})"   # {, due {due}} shows only when due is set
    search: [title, body]              # matched by words
    embed: [title]                     # matched by meaning

  decision:
    id_prefix: d
    when_to_save: >-
      when the user settles a choice that later work must respect: a design, a tool, a
      policy. Not for preferences (memorize) or for steps (save_technique).
    fields:
      title:      { type: text, max: 120, required: true }
      status:     { type: choice, of: [proposed, accepted, superseded], default: accepted }
      decided:    { type: date, default: today }
      supersedes: { type: link, to: decision, many: true }
    body: { required: true, max: 4000 }   # first paragraph: the decision; then the reasons
    scopes: [global, context]
    line: "{title} ({status}, {decided})"
    search: [title, body]
    embed: [title, body.lead]          # body.lead is the first paragraph

  person:
    id_prefix: p
    when_to_save: >-
      when the user introduces someone who will come up again: a colleague, a client, a
      friend. Facts about them go in memories with `about: [person:<handle>]`.
    entity: person                     # `about: [person:alice]` on any note links here,
    key: handle                        # matched on this field; at most one person per handle
    fields:
      handle:   { type: text, max: 48, required: true, pattern: kebab-case }
      name:     { type: text, max: 120, required: true }
      relation: { type: text, max: 120 }       # "client at Neptune Studios"
      contact:  { type: text, max: 200 }
    body: { max: 2000 }
    scopes: [global]
    line: "{name} ({relation})"
    search: [name, handle, relation, body]
    embed: [name, relation]

  listing:                             # an apartment considered in the apartment search
    id_prefix: a
    when_to_save: when the user looks at, shortlists or rules out a rental listing
    fields:
      address:  { type: text, max: 200, required: true }
      url:      { type: url }
      rent:     { type: number, required: true }     # dollars per month
      bedrooms: { type: number }
      area:     { type: entity, kind: place }        # place:east-york
      status:   { type: choice, of: [found, shortlisted, viewing, applied, rejected], default: found }
      viewing:  { type: date }
    body: { max: 3000 }                # impressions, pros and cons
    scopes: [context]
    path: listings/{status}/{slug}-{id}.md   # files move between folders as status changes
    line: "${rent} {bedrooms}br {address} ({status}{, viewing {viewing}})"
    search: [address, body]
    embed: [body.lead]

  # Changing a built-in: give only the settings to change.
  memory:
    fields:
      confidence: { type: choice, of: [low, medium, high] }   # a new optional field

# ─────────────────────────────────────────────────────────────────────────────
# Views
#
# A view is a saved search with a size budget. It can be a section of the brief, be run
# by name through `recall` (view: "<name>"), or get a tool of its own.
#
# `where` uses MongoDB filter syntax. Operators: $eq $ne $in $nin $gt $gte $lt $lte
# $exists $all $and $or $not. Variables come from the call:
#   $context $thread $host $filetypes $tags $about   as passed to brief or recall
#   $today $now                                      in SATCHEL_TIMEZONE; $today+14d works
# A view that uses a variable the call did not give is left out of the brief.
#
# show: line (the type's `line`), lead (first paragraph) or full.
# budget: characters. Notes are never cut in half: the view stops before the first note
# that does not fit, and ends with a line saying how many were left out and how to get them.
# ─────────────────────────────────────────────────────────────────────────────
views:

  open-tasks:
    title: Open tasks
    from: task
    where:
      status: { $in: [open, blocked] }
      context: $context
    sort: [-priority, due, created]    # a leading minus means descending
    show: line
    budget: 1500

  upcoming:
    title: Next two weeks
    from: [memory, task, listing]      # several types; a field a type lacks never matches
    where:
      $or:
        - { kind: event, date: { $gte: $today, $lte: $today+14d } }
        - { due: { $gte: $today, $lte: $today+14d }, status: { $ne: done } }
        - { viewing: { $gte: $today, $lte: $today+14d } }
    sort: [date, due, viewing]
    show: line
    budget: 1200
    tool:
      name: upcoming
      description: List events and due tasks in the next 14 days.

  recent-decisions:
    title: Decisions in force
    from: decision
    where: { status: accepted, context: { $in: [$context, null] } }   # this context's and global ones
    sort: [-decided]
    show: lead
    budget: 2500

  shortlist:
    title: Apartment shortlist
    from: listing
    where:
      context: apartment-search
      status: { $in: [shortlisted, viewing, applied] }
    brief_when: { context: apartment-search }   # in the brief only for this context
    sort: [rent]
    show: line
    budget: 1500

  # Changing a built-in view: give only the settings to change.
  core:
    budget: 5000

# ─────────────────────────────────────────────────────────────────────────────
# The brief
#
# The sections run in this order. Each is cut at its own budget; if the whole brief would
# pass `budget`, the last sections shrink to one line each naming the view to call.
#
# Built-in sections:
#   core              core.md, then memories pinned with `core: true`
#   techniques        every technique's `when` line
#   map               topics with their triggers, and the labels and entities in use
#   loaded-for-work   memories whose filetypes and tags match the work, in full
#   loaded-about      notes about the entities passed in `about`, and their entity notes
#   checkpoint        the checkpoint for this context and thread
#   recent-sessions   the latest three sessions in this context
# ─────────────────────────────────────────────────────────────────────────────
brief:
  budget: 48000
  sections:
    - core
    - techniques
    - map
    - upcoming
    - open-tasks
    - recent-decisions
    - shortlist
    - loaded-for-work
    - loaded-about
    - checkpoint
    - recent-sessions
```

### Appendix: two built-in types written in the same language

The design holds only if the built-in types fit the same format. These two show the parts
that are hardest to express: a memory's topic, required date and duplicate check, and a
checkpoint's one-note-per-thread rule.

```yaml
types:
  memory:
    id_prefix: m
    tool: { name: memorize, description: "Save one fact, rule or preference ..." }
    when_to_save: >-
      when the user asks you to remember something, states a preference, or you learn a
      non-obvious fact that would have saved time
    fields:
      topic: { type: topic, required: true }
      kind:  { type: choice, of: [rule, fact, event, preference], default: fact }
      date:  { type: date, required_when: { kind: event } }
      core:  { type: boolean, default: false }
    body: { required: true, max: 6000 }     # first paragraph: the fact, 1 to 5 sentences
    scopes: [global, context, host]
    path: memories/{topic}/{slug}-{id}.md
    line: "{body.lead}"
    search: [body]
    embed: [body.lead]
    similar: { on: body.lead, show: 3 }     # a save returns up to 3 near-duplicates

  checkpoint:
    id_prefix: c
    tool: { name: checkpoint, description: "Record where work stopped ..." }
    key: [context, thread]                  # one note per pair: a save replaces it
    fields:
      thread: { type: text, max: 200, default: main }
      commit: { type: text, max: 64 }
    body: { max: 3000 }
    scopes: [context]
    path: checkpoints/{context}/{thread}.md
    line: "{context} @ {thread} ({commit}, {updated}): {body.lead}"
```

### Questions this sketch raises

- `required_when`, `key`, `entity`, `similar` and `status_changes` are each a small
  special feature. Are five enough to express all the built-ins, or will each new type need
  another?
- The checkpoint tool's `done: true` deletes the note. Should deletion on a condition be a
  type setting, or stay a feature of that one tool?
- `brief_when` and "a view that uses a missing variable is left out" are two ways of saying
  when a view belongs in the brief. One may be enough.
- Should `save`'s description list every type, or should the brief carry a short "Types
  you can save" section instead, to keep tool descriptions short?
