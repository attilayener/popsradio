#!/usr/bin/env bash
# Follow the hack day register (spec #61) live, on one screen: a progress bar per
# lane and overall, then one line per agent ticket (state, PR, CI, latest comment),
# the person-only tickets on one line, and the agent worktrees.
#
#   tools/register-watch.sh          # refresh every 30 s (Ctrl+C to stop)
#   tools/register-watch.sh 10       # refresh every 10 s
#   tools/register-watch.sh once     # print once and exit
#
# Progress per ticket: open 0, claimed 20%, draft PR 50%, PR ready 85%, closed 100%.
set -uo pipefail
cd "$(dirname "$0")/.."
interval=${1:-30}

B=$'\e[1m'; D=$'\e[2m'; R=$'\e[0m'
RED=$'\e[31m'; GRN=$'\e[32m'; YEL=$'\e[33m'; BLU=$'\e[34m'; MAG=$'\e[35m'; CYN=$'\e[36m'

bar() { # bar <percent> <width>
  local p=$1 w=$2 f
  f=$(( p * w / 100 ))
  printf '%s%s%s%s%s %3d%%' "$GRN" "$(printf '█%.0s' $(seq 1 $f) 2>/dev/null | head -c $((f*3)))" \
    "$D" "$(printf '░%.0s' $(seq 1 $((w - f))) 2>/dev/null | head -c $(((w-f)*3)))" "$R" "$p"
}

draw() {
  local cols issues prs rows
  cols=$(tput cols 2>/dev/null || echo 120)
  issues=$(gh issue list --state all --limit 100 \
    --json number,title,state,labels,assignees,comments 2>/dev/null) || { echo "gh issue list failed"; return; }
  prs=$(gh pr list --state all --limit 60 \
    --json number,headRefName,isDraft,state,statusCheckRollup,updatedAt 2>/dev/null) || prs='[]'

  # One record per ticket 39..63 except the spec (61): n, lane, tier, title, stage, pct, pr, comment.
  rows=$(jq -r --argjson prs "$prs" '
    def lane: [.labels[].name | select(startswith("lane:")) | sub("lane:";"")] | join("+") | sub("web\\+service";"web+svc");
    def tier: ([.labels[].name | select(IN("must","should","could","side-quest"))] | first) // "";
    def human: any(.labels[].name; .=="human");
    def prfor($n): [$prs[] | select(.headRefName | test("^issue-\($n|tostring)-"))] | sort_by(.updatedAt) | last;
    def ci($p): ($p.statusCheckRollup // []) as $c
      | if ($c|length)==0 then ""
        elif any($c[]; (.conclusion // .state) | IN("FAILURE","ERROR","TIMED_OUT","CANCELLED")) then "✗"
        elif all($c[]; (.conclusion // .state) | IN("SUCCESS","NEUTRAL","SKIPPED")) then "✓"
        else "…" end;
    [ .[] | select(.number >= 39 and .number <= 63 and .number != 61) ] | sort_by(.number)[]
    | . as $i | prfor($i.number) as $p
    | (if .state=="CLOSED" then ["done",100]
       elif $p and $p.state=="MERGED" then ["merged",100]
       elif $p and $p.state=="OPEN" and ($p.isDraft|not) then ["ready",85]
       elif $p and $p.state=="OPEN" then ["draft",50]
       elif (.assignees|length)>0 then ["claimed",20]
       else ["open",0] end) as $s
    | [ (.number|tostring), (if human then "human" else lane end), tier, .title, $s[0], ($s[1]|tostring),
        (if $p then "#\($p.number)\(ci($p))" else "" end),
        ((.comments|last|select(.)|.body|gsub("[\\r\\n*`#]+";" ")|gsub("  +";" ")) // "") ]
    | join("\u001f")' <<<"$issues")

  # Header with overall and per-lane progress (agent tickets only).
  printf '%sPop'"'"'s Radio · spec #61%s  %s%s%s\n' "$B" "$R" "$D" \
    "$(date +%H:%M:%S)$([[ $interval == once ]] || echo " · every ${interval}s")" "$R"
  awk -F'\x1f' '$2!="human"{t+=$6; n++} END{printf "%d\n", n? t/n : 0}' <<<"$rows" | {
    read -r all; printf '%-8s %s\n' "ALL" "$(bar "$all" 40)"; }
  for lane in service web r1; do
    awk -F'\x1f' -v l=$lane '$2 ~ l{t+=$6; n++; if($6==100)d++} END{printf "%d %d %d\n", n? t/n : 0, d, n}' <<<"$rows" | {
      read -r p d n; printf '%-8s %s  %s%d/%d done%s\n' "$lane" "$(bar "$p" 40)" "$D" "$d" "$n" "$R"; }
  done
  echo

  # Agent tickets, one line each, cut to the terminal width.
  while IFS=$'\x1f' read -r n lane tier title stage pct pr last; do
    [[ $lane == human ]] && continue
    case $stage in done|merged) c=$GRN;; ready) c=$CYN;; draft) c=$MAG;; claimed) c=$YEL;; *) c=$D;; esac
    [[ $pr == *✗ ]] && c=$RED
    line=$(printf '%s%-3s%s %s%-7s%s %-7s %-6.6s %-6s %-40.40s %s%s' "$B" "$n" "$R" "$c" "$stage" "$R" \
      "$lane" "${tier:0:6}" "$pr" "$title" "$D" "$last")
    printf '%s%s\n' "$(cut -c1-$((cols + 40)) <<<"$line")" "$R"   # +40 allows for colour codes
  done <<<"$rows"

  # Person-only tickets on one line.
  printf '\n%shuman%s  %s\n' "$B" "$R" "$(awk -F'\x1f' '$2=="human"{printf "%s#%s%s ", ($5=="done"?"'"$GRN"'":"'"$D"'"), $1, "'"$R"'"}' <<<"$rows")"

  # Agent worktrees and the R1.
  printf '%sworktrees%s\n' "$B" "$R"
  git worktree list --porcelain | awk '/^worktree /{w=$2} /^branch /{sub("refs/heads/","",$2); print w"\t"$2}' |
  while IFS=$'\t' read -r wt br; do
    [[ $wt == "$PWD" ]] && continue
    local dirty; dirty=$(git -C "$wt" status --porcelain 2>/dev/null | wc -l)
    line=$(printf '  %s%-24.24s%s %s%s' "$BLU" "$br" "$R" "$(git -C "$wt" log -1 --format='%cr · %s' 2>/dev/null)" \
      "$([[ $dirty -gt 0 ]] && echo " · $dirty changed")")
    cut -c1-$((cols + 10)) <<<"$line"
  done
  printf '%sR1%s  %s\n' "$B" "$R" "$(adb devices 2>/dev/null | awk 'NR>1 && $2=="device"{printf "%s ", $1}' | sed 's/^$/none attached/')"
}

if [[ $interval == once ]]; then draw; exit; fi
tput civis 2>/dev/null; trap 'tput cnorm 2>/dev/null; exit' INT TERM
while :; do
  out=$(draw 2>&1)
  clear; printf '%s\n' "$out"
  sleep "$interval"
done
