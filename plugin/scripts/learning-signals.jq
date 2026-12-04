# The cheap pre-filter of the learning sweep: reads a Claude Code transcript (JSONL, read with
# `jq -R -n`) and counts the signs that a session holds a lesson, so the model runs only on
# sessions that have one:
#   corrections:  the user says the agent was wrong or redoes its work
#   statements:   the user states an always/never/prefer/remember rule
#   failures:     tool calls that came back as errors
#   denials:      tool calls refused by permissions or by the user
#   discoveries:  a long run of tool calls (a search) followed by the assistant saying it found
#                 the cause
# `signal` is true when any of them is strong enough (failures: three or more).

def correction_pattern:
  "(^|[.!?]\\s+)(no|nope|wrong|wait|stop|actually)\\b[,.! ]"
  + "|that('?s| is) (not|wrong|incorrect)|not what i (asked|wanted|meant)"
  + "|you (should|shouldn'?t|forgot|missed|didn'?t|ignored|broke|were wrong|misread)"
  + "|\\bi (said|told you|asked you)\\b|\\b(undo|revert|redo) (that|it|this|the)\\b"
  + "|put it back|try again|(wrong|incorrect) (file|path|branch|one|command|directory)";

def statement_pattern:
  "\\b(always|never|i prefer|i'd prefer|i would prefer|prefer to|remember (that|to)"
  + "|from now on|going forward|in future|in the future|don'?t ever|do not ever)\\b";

def discovery_pattern:
  "\\b(found it|turns out|root cause|that explains|the (real )?(problem|issue|cause|reason) (is|was)"
  + "|so the (problem|issue|cause) )\\b";

def denial_pattern:
  "(permission|denied|doesn'?t want to proceed|was blocked|not allowed|requires approval)";

def minimum_failures: 3;
def minimum_search_calls: 8;

def text_of:
  if type == "string" then .
  else [.[]? | select(type == "object" and .type == "text") | .text] | join("\n")
  end;

# Prompts the user did not type: notifications, command output, injected reminders, and text
# pasted into a prompt (an Orca brief is another agent's words, not the user's).
def typed_by_user:
  gsub("<system-reminder>(.|\n)*?</system-reminder>"; "")
  | select(test("^\\s*<(task-notification|local-command-|command-name)") | not)
  | gsub("<pasted_content[^>]*>(.|\n)*?</pasted_content[^>]*>"; "")
  | select(test("^\\s*$") | not);

def blocks_of($entry): $entry.message.content | if type == "array" then .[] else empty end;

def count_user_text($text):
  .corrections += (if ($text | test(correction_pattern; "i")) then 1 else 0 end)
  | .statements += (if ($text | test(statement_pattern; "i")) then 1 else 0 end)
  | .searching = 0;

def count_results($entry):
  reduce (blocks_of($entry) | select(type == "object" and .type == "tool_result")) as $block (.;
    if $block.is_error == true then
      .failures += 1
      | .denials += (if (($block.content | text_of) | test(denial_pattern; "i")) then 1 else 0 end)
    else . end);

def count_assistant($entry):
  reduce blocks_of($entry) as $block (.;
    if ($block | type) != "object" then .
    elif $block.type == "tool_use" then .searching += 1
    elif $block.type == "text" and .searching >= minimum_search_calls
         and ($block.text | test(discovery_pattern; "i")) then
      .discoveries += 1 | .searching = 0
    else . end);

reduce (inputs | fromjson? | select(type == "object")) as $entry (
  {corrections: 0, statements: 0, failures: 0, denials: 0, discoveries: 0, searching: 0};
  if ($entry.isSidechain // false) or ($entry.isMeta // false) or ($entry.isCompactSummary // false) then .
  elif $entry.type == "user" then
    (first($entry.message.content | text_of | typed_by_user) // "") as $typed
    | (if $typed != "" then count_user_text($typed) else . end)
    | count_results($entry)
  elif $entry.type == "assistant" then count_assistant($entry)
  else . end
)
| del(.searching)
| .signal = (.corrections > 0 or .statements > 0 or .failures >= minimum_failures
    or .denials > 0 or .discoveries > 0)
