# Checks the candidates a learning run returned (a JSON array, the run's result text already
# parsed) and says which are kept. Arguments: $session, $position (transcript lines already
# passed), $now, $secret (a regex for credentials), $max (candidates kept), $transcript (the
# text the run saw, to check quotes against). Prints {kept: [...], dropped: [{reason, ...}]}.
# A kept candidate is a queue line: its id, session, time, the proposed `memorize` arguments,
# the evidence and why. Nothing here trusts the model: the session id is ours, an origin of
# `stated` needs a USER quote, a quote must appear in the transcript under its role, and
# anything that looks like a credential is dropped. A new memory needs text; its topic may
# be missing (see lacks_topic).

def roles: ["USER", "PASTED", "ASSISTANT", "TOOL"];
def kinds: ["rule", "fact", "event", "preference"];
def scopes: ["global", "context", "host"];
def types: ["correction", "stated", "time-lost", "memory-failed", "rule-broken"];
def memorize_fields: ["text", "kind", "origin", "topic", "topic_trigger", "scope", "context",
  "host", "filetypes", "tags", "about", "replaces"];
def min_quote_length: 8;

def squeeze: gsub("\\s+"; " ") | sub("^ "; "") | sub(" $"; "");

# The transcript lines under one role, whitespace squeezed.
def lines_of($role): $transcript | split("\n") | map(select(startswith($role + ":")) | squeeze);

def quoted_in_transcript:
  (.quote | squeeze) as $quote
  | .role as $role
  | any(lines_of($role)[]; contains($quote));

def evidence_problem:
  if (.evidence | type) != "array" or (.evidence | length) == 0 then "no evidence"
  elif any(.evidence[]; (type != "object") or ((.role // "") | IN(roles[]) | not)
      or ((.quote // "") | type != "string") or ((.quote // "") | length < min_quote_length)) then
    "evidence needs a role (USER, PASTED, ASSISTANT or TOOL) and a quote of at least \(min_quote_length) characters"
  elif any(.evidence[]; quoted_in_transcript | not) then "a quote is not in the transcript"
  else null end;

def memorize_problem:
  (.memorize // null) as $memorize
  | if ($memorize | type) != "object" then "no memorize arguments"
    elif ($memorize.replaces // null) == null and
         ((($memorize.text // "") | type) != "string" or ($memorize.text // "") == "")
      then "a new memory needs text"
    elif ($memorize.replaces // null) != null and
         (($memorize.replaces | type) != "string" or ($memorize.replaces | test("^[mcrs]_[a-z0-9]{8}$") | not))
      then "replaces is not a memory id"
    elif ($memorize.kind // null) != null and ($memorize.kind | IN(kinds[]) | not) then "unknown kind"
    elif ($memorize.scope // "global") | IN(scopes[]) | not then "unknown scope"
    elif $memorize.scope == "context" and ($memorize.context // "") == "" then "scope context needs a context"
    elif $memorize.scope == "host" and ($memorize.host // "") == "" then "scope host needs a host"
    elif ($memorize.origin // "inferred") | IN("stated", "inferred") | not then "origin must be stated or inferred"
    else null end;

def secret_problem:
  if ([.memorize, .evidence, .why] | tostring | test($secret; "i")) then "looks like a credential" else null end;

def type_problem:
  if (.type // "") | IN(types[]) | not then "unknown candidate type" else null end;

# stated only when the user's own words are among the evidence
def downgrade_origin:
  if .memorize.origin == "stated" and (any(.evidence[]; .role == "USER") | not)
  then .memorize.origin = "inferred" else . end;

def only_memorize_fields: .memorize |= with_entries(select(.key | IN(memorize_fields[])));

def problem: type_problem // memorize_problem // evidence_problem // secret_problem;

# A new memory without a topic is kept: the lesson may be real, and the vetting run chooses
# the topic (or holds it).
def lacks_topic: (.memorize.replaces // null) == null and ((.memorize.topic // "") == "");

def queue_line($n):
  lacks_topic as $needs_topic
  | downgrade_origin | only_memorize_fields
  | {id: "c_\($session | gsub("-"; "") | .[0:8])_\($position)_\($n)",
     session: $session, queued: $now, type, memorize, evidence: (.evidence | map({role, quote})),
     why: (.why // "")}
  + (if $needs_topic then {needs_topic: true} else {} end);

(if type == "array" then . else [] end) as $all
| [$all | to_entries[] | .value as $candidate | .key as $n
   | ($candidate | if type == "object" then problem else "not an object" end) as $problem
   | if $problem == null then {kept: ($candidate | queue_line($n))}
     else {dropped: {reason: $problem, type: ($candidate.type? // null)}} end] as $judged
| {kept: [$judged[] | .kept? // empty][0:$max],
   dropped: ([$judged[] | .dropped? // empty]
     + (([$judged[] | .kept? // empty] | .[$max:]) | map({reason: "over the per-session limit", type})))}
