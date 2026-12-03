#!/usr/bin/env bash
# Follow the hack day register (spec #61) live, on one screen: a progress bar per
# lane and overall, then one line per agent ticket (state, PR, CI, latest comment),
# the person-only tickets on one line, and the agent worktrees. Every line fits the
# terminal's width, and the screen redraws at once when the window is resized.
#
#   tools/register-watch.sh          # refresh every 30 s (Ctrl+C to stop)
#   tools/register-watch.sh 10       # refresh every 10 s
#   tools/register-watch.sh once     # print once and exit
#
# Progress per ticket: open 0, claimed 20%, draft PR 50%, PR ready 85%, closed 100%.
set -uo pipefail
cd "$(dirname "$0")/.."
interval=${1:-30}
# Lengths and cuts below count characters, which needs a UTF-8 locale.
[[ $(locale charmap 2>/dev/null) == UTF-8 ]] || export LC_ALL=C.UTF-8

B=$'\e[1m'; D=$'\e[2m'; R=$'\e[0m'
RED=$'\e[31m'; GRN=$'\e[32m'; YEL=$'\e[33m'; BLU=$'\e[34m'; MAG=$'\e[35m'; CYN=$'\e[36m'

fit() { # fit <text> <width>: cut to width characters, then pad to it
  local s=${1:0:$2}
  printf '%s%*s' "$s" $(( $2 - ${#s} )) ''
}

bar() { # bar <percent> <width>
  local p=$1 w=$2 f full='' empty=''
  f=$(( p * w / 100 ))
  for ((i = 0; i < f; i++)); do full+='█'; done
  for ((i = f; i < w; i++)); do empty+='░'; done
  printf '%s%s%s%s%s %3d%%' "$GRN" "$full" "$D" "$empty" "$R" "$p"
}

# Fetch everything once per refresh; render() only lays it out, so a resize is instant.
rows='' trees='' r1='' fetched=''
fetch() {
  local issues prs
  issues=$(gh issue list --state all --limit 100 \
    --json number,title,state,labels,assignees,comments 2>/dev/null) || { fetched="gh issue list failed"; return; }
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

  trees=$(git worktree list --porcelain | awk '/^worktree /{w=$2} /^branch /{sub("refs/heads/","",$2); print w"\t"$2}' |
    while IFS=$'\t' read -r wt br; do
      [[ $wt == "$PWD" ]] && continue
      dirty=$(git -C "$wt" status --porcelain 2>/dev/null | wc -l)
      printf '%s\t%s%s\n' "$br" "$(git -C "$wt" log -1 --format='%cr · %s' 2>/dev/null)" \
        "$( ((dirty > 0)) && echo " · $dirty changed")"
    done)
  r1=$(adb devices 2>/dev/null | awk 'NR>1 && $2=="device"{printf "%s ", $1}')
  fetched=$(date +%H:%M:%S)
}

render() {
  local cols w tw lw
  cols=$(tput cols 2>/dev/null || echo 120)
  [[ $fetched == *failed ]] && { echo "$fetched"; return; }

  printf '%s%s%s\n' "$B" "$(fit "Pop's Radio · spec #61  $fetched$([[ $interval == once ]] || echo " · every ${interval}s")" $((cols - 1)))" "$R"
  # Bars: label 8, space, bar, " 100%", "  10/10 done".
  w=$(( cols - 8 - 1 - 5 - 13 )); (( w > 40 )) && w=40; (( w < 5 )) && w=5
  awk -F'\x1f' '$2!="human"{t+=$6; n++} END{printf "%d\n", n? t/n : 0}' <<<"$rows" | {
    read -r all; printf '%-8s %s\n' "ALL" "$(bar "$all" $w)"; }
  for lane in service web r1; do
    awk -F'\x1f' -v l=$lane '$2 ~ l{t+=$6; n++; if($6==100)d++} END{printf "%d %d %d\n", n? t/n : 0, d, n}' <<<"$rows" | {
      read -r p d n; printf '%-8s %s  %s%d/%d done%s\n' "$lane" "$(bar "$p" $w)" "$D" "$d" "$n" "$R"; }
  done
  echo

  # Agent tickets: fixed columns take 35, the title and the latest comment share the rest.
  lw=$(( cols - 1 - 35 )); (( lw < 10 )) && lw=10
  tw=$(( lw * 2 / 3 )); (( tw > 40 )) && tw=40
  while IFS=$'\x1f' read -r n lane tier title stage pct pr last; do
    [[ $lane == human || -z $n ]] && continue
    case $stage in done|merged) c=$GRN;; ready) c=$CYN;; draft) c=$MAG;; claimed) c=$YEL;; *) c=$D;; esac
    [[ $pr == *✗ ]] && c=$RED
    printf '%s%s%s %s%s%s %s %s %s %s' "$B" "$(fit "$n" 3)" "$R" "$c" "$(fit "$stage" 7)" "$R" \
      "$(fit "$lane" 7)" "$(fit "$tier" 6)" "$(fit "$pr" 6)" "$(fit "$title" $tw)"
    (( lw - tw > 1 )) && printf ' %s%s%s' "$D" "${last:0:$(( lw - tw - 1 ))}" "$R"
    echo
  done <<<"$rows"

  # Person-only tickets on one line.
  printf '\n%shuman%s  %s\n' "$B" "$R" "$(awk -F'\x1f' '$2=="human"{printf "%s#%s%s ", ($5=="done"?"'"$GRN"'":"'"$D"'"), $1, "'"$R"'"}' <<<"$rows")"

  # Agent worktrees and the R1.
  printf '%sworktrees%s\n' "$B" "$R"
  while IFS=$'\t' read -r br info; do
    [[ -z $br ]] && continue
    printf '  %s%s%s %s\n' "$BLU" "$(fit "$br" 24)" "$R" "${info:0:$(( cols - 1 - 27 ))}"
  done <<<"$trees"
  printf '%sR1%s  %s\n' "$B" "$R" "${r1:-none attached}"
}

if [[ $interval == once ]]; then fetch; render; exit; fi
tput civis 2>/dev/null
trap 'tput cnorm 2>/dev/null; exit' INT TERM
trap 'clear; render' WINCH
while :; do
  fetch
  out=$(render 2>&1); clear; printf '%s\n' "$out"
  sleep "$interval" & wait $! 2>/dev/null   # wait, not sleep, so a resize redraws at once
  while kill -0 $! 2>/dev/null; do wait $! 2>/dev/null; done
done
