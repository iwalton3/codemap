/**
 * The PR inbox's ordering — pure, so the unit suite can import it (no framework import).
 *
 * `gh pr list` returns newest-created first, which is the default here too.
 */

/** @typedef {{ number: number, author: string, createdAt: string, updatedAt: string }} OrderablePr */
/** @typedef {'created-desc'|'created-asc'|'updated-desc'|'updated-asc'} PrOrder */

/** @type {[PrOrder, string][]} */
export const PR_ORDERS = [
  ['created-desc', 'newest created'],
  ['created-asc', 'oldest created'],
  ['updated-desc', 'recently updated'],
  ['updated-asc', 'least recently updated'],
];

const isOrder = (o) => PR_ORDERS.some(([k]) => k === o);

/**
 * Sort, then optionally group by author. Groups are alphabetical by author (case-insensitive),
 * rows inside each keep the chosen order. Ungrouped returns one group with `author: null`.
 * @template {OrderablePr} T
 * @param {T[]} prs
 * @param {string} order
 * @param {boolean} byAuthor
 * @returns {{ author: string|null, prs: T[] }[]}
 */
export function orderPrs(prs, order, byAuthor) {
  const o = isOrder(order) ? order : 'created-desc';
  const field = o.startsWith('created') ? 'createdAt' : 'updatedAt';
  const dir = o.endsWith('asc') ? 1 : -1;
  // ISO-8601 timestamps from GitHub compare correctly as strings; the number breaks ties
  // so the order is total and does not depend on what order `gh` happened to return.
  const sorted = [...prs].sort((a, b) =>
    dir * (String(a[field]).localeCompare(String(b[field])) || a.number - b.number));
  if (!byAuthor) return [{ author: null, prs: sorted }];
  /** @type {Map<string, T[]>} */
  const groups = new Map();
  for (const p of sorted) {
    const g = groups.get(p.author);
    if (g) g.push(p); else groups.set(p.author, [p]);
  }
  return [...groups.keys()]
    .sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()) || a.localeCompare(b))
    .map((author) => ({ author, prs: groups.get(author) }));
}

const KEY = 'codemap.prInbox.order';

/**
 * The remembered choice. Storage can be absent or throw (private window, blocked site data),
 * and the page must render without it, so every access is guarded.
 * @param {Storage|null|undefined} storage
 * @returns {{ order: PrOrder, byAuthor: boolean }}
 */
export function loadPrOrder(storage) {
  try {
    const v = JSON.parse(storage?.getItem(KEY) || 'null');
    return { order: isOrder(v?.order) ? v.order : 'created-desc', byAuthor: v?.byAuthor === true };
  } catch { return { order: 'created-desc', byAuthor: false }; }
}

/**
 * @param {Storage|null|undefined} storage
 * @param {{ order: string, byAuthor: boolean }} choice
 */
export function savePrOrder(storage, choice) {
  try { storage?.setItem(KEY, JSON.stringify({ order: choice.order, byAuthor: !!choice.byAuthor })); }
  catch { /* per-browser convenience only */ }
}
