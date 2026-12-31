// The ways an event can repeat, in words that say which day ("Every week on Tuesday", "Every month on the last
// Friday"): for the event form, which says them again as its date is changed (pages/eventform.js), and for the site's own pages
// (src/posts/calendar.js). Kind of file: shared with the Worker, so it touches nothing of the page.
export const FULL_WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
export const ORDINALS = ["first", "second", "third", "fourth"];
/** A day of the month: "1st". @param {number} n */
export const ordinalDay = (n) => `${n}${n % 10 === 1 && n !== 11 ? "st" : n % 10 === 2 && n !== 12 ? "nd" : n % 10 === 3 && n !== 13 ? "rd" : "th"}`;

// Before there's a date to go by.
const ANY_DAY = [["weekly", "Every week"], ["fortnightly", "Every two weeks"], ["monthly-date", "Every month, same date"], ["monthly-day", "Every month, same weekday"]];

/**
 * The ways an event starting on `date` (YYYY-MM-DD) can repeat, for the form: [[value, words]…].
 * @param {string} date @returns {string[][]}
 */
export function repeatChoices(date) {
  const [, y, m, d] = (/^(\d{4})-(\d{2})-(\d{2})$/.exec(date) ?? []).map(Number);
  const at = new Date(Date.UTC(y, m - 1, d));
  if (at.getUTCFullYear() !== y || at.getUTCMonth() !== m - 1 || at.getUTCDate() !== d) return ANY_DAY; // not a date there is
  const day = FULL_WEEKDAYS[at.getUTCDay()];
  const nth = Math.ceil(d / 7);
  const last = d + 7 > new Date(Date.UTC(y, m, 0)).getUTCDate();
  return [["weekly", `Every week on ${day}`], ["fortnightly", `Every two weeks on ${day}`], ["monthly-date", `Every month on the ${ordinalDay(d)}`],
    ...(nth <= 4 ? [["monthly-day", `Every month on the ${ORDINALS[nth - 1]} ${day}`]] : []),
    ...(last ? [["monthly-last", `Every month on the last ${day}`]] : [])];
}
