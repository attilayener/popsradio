// The browser Radio's Transcript log: the newest Transcript first, at most LOG_MAX.
// No DOM, so node --test can check it; talk.js draws it.

export const LOG_MAX = 20;

/** The log with `line` added at the top, keeping at most `max` lines. */
export function addLine(lines, line, max = LOG_MAX) {
  return [line, ...lines].slice(0, max);
}

/** The Talker's name, marked when it's you. */
export function who({ name, you }) {
  return you ? `${name} (you)` : name;
}

/** How long ago, short: "just now", "20 s ago", "3 min ago", "2 h ago". */
export function timeAgo(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 10) return "just now";
  if (s < 60) return `${Math.floor(s / 10) * 10} s ago`;
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  return `${Math.floor(s / 3600)} h ago`;
}
