# Open types, views, queries and links

Status: open idea, not scheduled. Needs more thought before any of it is built.

## Goal

Satchel should let the owner define their own kinds of notes, and decide how each kind is
saved, found and shown to agents. Satchel would become a general notebook for agents that
stays separate from the owner's own Obsidian vault, without losing what makes it useful to
agents now: it chooses what an agent sees at the start of the work, within a fixed size
budget, so the agent does not have to think of searching.

A query tool alone would not do that. Agents use what is put in front of them far more
dependably than they search, so each part below should also say how its results reach the
agent unasked.

## Ideas

### Types that carry behaviour

A type should be a file in the repository (`types/decision.yaml`) that the owner writes. It
should declare:

- **Fields:** name, value type (text, one of a fixed list, date, entity, link to another
  note, list), whether required, and a default.
- **When to save one:** a line of guidance for agents, doing the job a topic trigger or a
  tool description does today. Without it, one generic save tool gives agents no way to
  choose a type.
- **When it loads:** always, when its labels match the work, when the conversation is about
  an entity it names, when the context matches, or only by search.
- **How it renders:** a one-line template for listings, and the full form for `read`.
- **What is searched and embedded:** for example the title and first paragraph only.
- **Lifecycle:** expiry, and the allowed changes of status (a task going from open to done).
- **Who may write it:** a host should be able to refuse a type to agents it trusts less, as
  it can refuse `save_technique` today.

```yaml
# types/decision.yaml
title: Decision
when_to_save: "when the user settles a design choice that later work must respect"
fields:
  status: { type: choice, of: [proposed, accepted, superseded], default: accepted }
  supersedes: { type: link, to: decision, optional: true }
  decided: { type: date }
loads: { on: context }
line: "{status} {title} ({decided})"
search: [title, body.lead]
```

The test of the design: memories, techniques, references, checkpoints and session log
entries should all be expressible as type definitions. The built-in kinds would then be
default definitions rather than special cases.

Every type should keep what agents need and Obsidian lacks: origin (stated, inferred,
imported), source, the recall log, expiry, whole-note validation of a patch, and a version
check on writes so two agents editing one note cannot silently overwrite each other.

### Views that make up the brief

A view is a named, saved query with a size budget. The brief should be built from views in
order (core, techniques, open tasks for this context, events in the next 14 days, recent
decisions), each cut cleanly at its budget with a line naming what was left out. Agents can
also call a view by name, which covers most needs without writing a query.

```yaml
# views/open-tasks.yaml
from: task
where: { status: open, context: $context }
sort: [-priority, created]
show: line
budget: 1200   # characters
```

### Queries in MongoDB's filter syntax

Queries should use a subset of MongoDB's filter syntax (JSON such as
`{ "status": { "$in": ["open", "blocked"] } }`) rather than a language of Satchel's own:

- Models have seen a great deal of it and write it correctly without instruction.
- It is JSON, so the tool's input schema can check it, and an error can list the type's real
  fields and allowed values so the agent fixes the query in one retry.
- The server can add its own conditions to every query (which contexts and hosts the caller
  may see), which agents cannot get around.
- Satchel chooses the operators: `$eq $ne $in $nin $gt $gte $lt $lte $exists $all $and $or
  $not`. No regular expressions or JavaScript expressions.

The semantic `query` of `recall` should combine with the filter. Mingo, a JavaScript library
that runs MongoDB queries over in-memory objects, could evaluate filters over every note's
frontmatter; a few thousand notes take milliseconds. If that ever becomes slow, the same
filters can be translated to SQLite queries without changing what agents send.

Rejected for now: raw read-only SQL (it would freeze the index tables as a public interface,
make visibility rules hard to enforce, and let one query tie up the server), CEL (Google's
Common Expression Language; safe, but less familiar to models and needs parsing), JSONata and
JMESPath (made for reshaping JSON, not filtering collections), JSON Logic (awkward to write).

### Links in both directions

Links should come from link fields on types, `about` entities, and wikilinks in the body.
Wikilinks should name ids (`[[m_6ulp6jvb]]`), rendered with the title, so renaming a note
breaks nothing. The index should hold a `links(from_id, to_id, relation)` table, rebuilt from
the files; incoming links are the same table read the other way.

- A `links` tool: `links(id, direction: in | out | both, relation?, type?, depth?)`, grouped
  by relation, one line per note, with depth 2 under a size budget.
- Listing lines should carry counts (`3 in, 1 out`) and `read` should end with "Linked from",
  so an agent knows to look.
- `forget` should name the notes left pointing at nothing, and `review` should list them.
- An `about` entity such as `person:alice` could also be a note of a `person` type, so
  asking about Alice returns her note and everything that links to her.

### Browsing in Obsidian

If type fields stay plain YAML frontmatter, the owner can open the data repository as its own
Obsidian vault and browse it with Bases tables. The boundary between the owner's notes and
agents' notes stays, and the owner still gets Obsidian's interface. Bases' filter syntax may
be worth borrowing for views; how closely it maps is unchecked.

## Risks

- **Too many types.** Agents pick the wrong one or near-duplicates appear. Only the owner
  should define types; agents fill them in. A save could warn when a note looks like it
  belongs to another type.
- **Renaming fields.** Files are the source of truth, so a schema change rewrites files. A
  migration tool that does it as one git commit is needed, or schemas will go unfixed.
- **Brief size.** Every type and view competes for the brief; per-view budgets with stable
  cuts are what keep it bounded.
- **Building it generic too early.** A suggested order: express the built-in kinds as type
  definitions internally; add one or two real owner types; build views in the brief; then the
  open query tool and links.

## Language: stay in TypeScript unless measurements say otherwise

A rewrite in Rust was considered for speed. It is unlikely to help: SQLite (C) does the
searching, the embedding model already runs in native code through ONNX Runtime, brute-force
cosine over 10,000 vectors of 384 numbers is about 4 million multiply-adds (milliseconds in
JavaScript), and a tool call's time is mostly the network and the model reading the result.
A rewrite would also delay everything above by months. Rust would be worth it for a
different goal, such as shipping Satchel as one small program for other people.

Before deciding, time each tool against a sandbox seeded with about 10,000 generated notes
and fix whatever is actually slow.

## Open questions

- Which two or three owner types come first? The answer decides whether views or the query
  tool should come first.
- Does one generic save tool with per-type guidance in the brief work, or does each type
  need its own tool description to be chosen dependably?
- How do views and the existing brief sections (core, techniques, loaded rules) share one
  size budget?
- Should entities become notes, and what happens to `about` values that have no note?
- What does the migration tool for a renamed or retyped field look like?
