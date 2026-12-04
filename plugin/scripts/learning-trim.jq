# A Claude Code transcript (JSONL, read with `jq -R -r`) as lines for the learning run, where
# the order of events matters: USER prompts, ASSISTANT text, and the tools the assistant called
# and what they returned (TOOL lines; errors in more detail). Text pasted into a prompt (an
# Orca brief, a document, a log) is not the user's own words: it gets PASTED lines of its own.
# Thinking, hook output, subagent and meta entries are dropped. Each line is one line of text,
# so a quote can be checked against it. Arguments: --argjson clip_error N --argjson clip_result N.

def clip($max): if length > $max then .[0:$max] + " [...]" else . end;
def one_line: gsub("\\s+"; " ") | sub("^ "; "") | sub(" $"; "");
def without_reminders: gsub("<system-reminder>(.|\n)*?</system-reminder>"; "");
def text_of:
  if type == "string" then .
  else [.[]? | select(type == "object" and .type == "text") | .text] | join("\n")
  end;

def pasted_pattern: "<pasted_content[^>]*>(?<pasted>(.|\n)*?)</pasted_content[^>]*>";

def own_words: gsub(pasted_pattern; " ") | one_line | select(. != "") | "USER: " + clip(2000);

def pasted_parts:
  match(pasted_pattern; "g") | .captures[] | select(.name == "pasted") | .string
  | one_line | select(. != "") | "PASTED: " + clip(2000);

def user_prompt:
  without_reminders
  | select(test("^\\s*<(task-notification|local-command-|command-name)") | not)
  | own_words, pasted_parts;

def tool_detail:
  .input as $input
  | ($input.file_path // $input.notebook_path // $input.description // $input.pattern
      // $input.query // $input.url // $input.command // "")
  | tostring | one_line | clip(200);

def assistant_lines:
  .[]? | select(type == "object")
  | if .type == "text" then (.text | one_line | select(. != "") | "ASSISTANT: " + clip(1500))
    elif .type == "tool_use" then
      (tool_detail) as $detail
      | "TOOL: call " + (.name // "?") + (if $detail == "" then "" else " " + $detail end)
    else empty
    end;

def result_lines:
  .[]? | select(type == "object" and .type == "tool_result")
  | (.content | text_of | one_line) as $text
  | if .is_error == true then "TOOL: error " + ($text | clip($clip_error))
    elif $text == "" then empty
    else "TOOL: result " + ($text | clip($clip_result))
    end;

fromjson?
| select(type == "object")
| select((.isSidechain // false) == false and (.isMeta // false) == false)
| select((.isCompactSummary // false) == false)
| if .type == "user" then
    (if (.message.content | type) == "array" then (.message.content | result_lines) else empty end),
    (.message.content | text_of | user_prompt)
  elif .type == "assistant" then (.message.content | assistant_lines)
  else empty
  end
