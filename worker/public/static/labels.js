// Kind of file: shared with the Worker (src/ imports it), behind sign-in. The one rule: it can't touch window, document,
// localStorage, IndexedDB or fetch, or the Worker fails to load.
// Labels on posts (PROTOCOL.md 7.2 `labels`), shared by the browser (the composer) and the site (checking a post, and
// what friends' and groups' sites send). A label is a short word or two of the writer's own: on their own posts, theirs
// to choose; in a group, one of the group's own, which its admins set. Labels are part of the signed post, so whoever
// can see the post sees them.

export const MAX_LABELS = 3; // on one post
export const MAX_GROUP_LABELS = 12; // a group's set
export const MAX_LABEL = 30; // characters

/** One label, tidied (spaces run together, trimmed), or null if it's empty or too long. */
export function tidyLabel(text) {
  const label = typeof text === "string" ? text.replace(/\s+/g, " ").trim() : "";
  return label && label.length <= MAX_LABEL ? label : null;
}

/**
 * Labels as typed (a list, or "Garden, Recipes"): tidied, each once (whatever its capitals), at most `max`; null if any
 * is too long, or there are too many.
 */
export function readLabels(value, max = MAX_LABELS) {
  const raw = Array.isArray(value) ? value : typeof value === "string" ? value.split(",") : [];
  const out = [];
  for (const one of raw) {
    if (typeof one === "string" && !one.trim()) continue;
    const label = tidyLabel(one);
    if (!label) return null;
    if (!out.some((l) => l.toLowerCase() === label.toLowerCase())) out.push(label);
  }
  return out.length <= max ? out : null;
}

/** Whether a post's signed `labels` are as a writer's browser would make them (readLabels of themselves, unchanged). */
export const labelsOk = (labels) => labels === undefined || (Array.isArray(labels) && labels.length > 0
  && JSON.stringify(readLabels(labels)) === JSON.stringify(labels));
