// The browser Radio's Transcript log: the newest Transcript first, each with the time
// its Turn ended (`at`, ms since 1970), which is unique within a Channel.
// No DOM, so node --test can check it; talk.js draws it.

/** `lines` and `more` as one log, newest first. A line whose `at` is already there is left out. */
export function mergeLines(lines, more) {
  const byAt = new Map();
  for (const l of [...lines, ...more]) if (!byAt.has(l.at)) byAt.set(l.at, l);
  return [...byAt.values()].sort((a, b) => b.at - a.at);
}

/** The Talker's name, marked when it's you. */
export function who({ name, you }) {
  return you ? `${name} (you)` : name;
}

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * When a Transcript's Turn ended, in this browser's time zone: "7:51" today,
 * "Yesterday 7:51", then "Tue 3 Dec 7:51". `at` and `now` are ms since 1970.
 */
export function timeOf(at, now) {
  const d = new Date(at);
  const time = clock(d);
  if (d.toDateString() === dayFrom(now, 0)) return time;
  if (d.toDateString() === dayFrom(now, -1)) return `Yesterday ${time}`;
  return `${DAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]} ${time}`;
}

/**
 * The line where the newest Transcript sits while the Account's Transcripts are paused
 * (docs/client-behaviour.md, "Transcripts paused"): "Transcripts paused until 13:00",
 * in this browser's time zone and the Transcripts' clock, with "tomorrow" on the next day.
 */
export function pausedLine(resumes, now) {
  const d = new Date(resumes);
  let until = clock(d);
  if (d.toDateString() === dayFrom(now, 1)) until += " tomorrow";
  else if (d.toDateString() !== dayFrom(now, 0)) until = timeOf(resumes, now);
  return `Transcripts paused until ${until}`;
}

const clock = (d) => `${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;
const dayFrom = (now, n) => {
  const t = new Date(now);
  return new Date(t.getFullYear(), t.getMonth(), t.getDate() + n).toDateString();
};
