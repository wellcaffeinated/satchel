# A Claude Code transcript (JSONL, read with `jq -R`) as short lines for a summary: the user's
# prompts, the assistant's text and one TOOL line per tool call. Tool output, thinking,
# hook output, subagent and meta entries are dropped. session-log-trim.sh merges TOOL runs.

def clip($max): if length > $max then .[0:$max] + " [...]" else . end;
def one_line: gsub("\\s+"; " ") | sub("^ "; "") | sub(" $"; "");
def without_reminders: gsub("<system-reminder>(.|\n)*?</system-reminder>"; "");
def text_of:
  if type == "string" then .
  else [.[]? | select(type == "object" and .type == "text") | .text] | join("\n")
  end;

# Slash commands arrive wrapped in tags; keep the command and its arguments.
def command_prompt:
  (capture("<command-name>(?<name>[^<]*)</command-name>").name // "") as $name
  | (capture("<command-args>(?<args>(.|\n)*?)</command-args>").args // "") as $args
  | "\($name) \($args)";

def user_prompt:
  without_reminders
  | if test("^\\s*<(task-notification|local-command-)") then empty
    elif test("<command-name>") then command_prompt
    else .
    end
  | one_line
  | select(. != "")
  | "USER: " + clip(2000);

# The one input field that says what a call was about, when the tool has one.
def tool_detail:
  .input as $input
  | ($input.file_path // $input.notebook_path // $input.description // $input.pattern
      // $input.query // $input.url // $input.command // "")
  | tostring | one_line | clip(100);

def assistant_lines:
  .[]? | select(type == "object")
  | if .type == "text" then (.text | one_line | select(. != "") | "ASSISTANT: " + clip(1500))
    elif .type == "tool_use" then
      (tool_detail) as $detail
      | "TOOL " + (.name // "?") + (if $detail == "" then "" else ": " + $detail end)
    else empty
    end;

fromjson?
| select(type == "object")
| select((.isSidechain // false) == false and (.isMeta // false) == false)
| select((.isCompactSummary // false) == false)
| if .type == "user" then (.message.content | text_of | user_prompt)
  elif .type == "assistant" then (.message.content | assistant_lines)
  else empty
  end
