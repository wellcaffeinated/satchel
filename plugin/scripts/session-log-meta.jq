# Facts about a Claude Code transcript (JSONL, read with `jq -R -n`) for its session log
# entry: first and last times, the first working directory, the latest branch and title,
# and whether it is a subagent's transcript (its first entry is a sidechain's).

def later($a; $b): if $a == null or ($b != null and $b > $a) then $b else $a end;
def earlier($a; $b): if $a == null or ($b != null and $b < $a) then $b else $a end;

reduce (inputs | fromjson? | select(type == "object")) as $entry (
  { sidechain: null };
  .session_id //= $entry.sessionId
  | .started = earlier(.started; $entry.timestamp)
  | .last_activity = later(.last_activity; $entry.timestamp)
  | .cwd //= $entry.cwd
  | if ($entry.gitBranch // "HEAD") != "HEAD" then .branch = $entry.gitBranch else . end
  | if $entry.type == "ai-title" then .title = $entry.aiTitle else . end
  | if .sidechain == null and ($entry | has("isSidechain")) then .sidechain = $entry.isSidechain
    else . end
)
| .sidechain //= false
