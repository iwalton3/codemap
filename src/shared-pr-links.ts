/**
 * Links between pull requests — `links/prs`, one workspace scope (plan
 * 2026-11-24-pr-review-requests §3).
 *
 * A pair that ships together (a React PR and its API PR), optionally with which side must merge
 * first. Workspace-scoped, beside `law/decisions` but not under `law/`: a link is not law, and
 * it names two repositories, so no one universe's scope owns it. Display only — nothing in
 * codemap blocks on it (owner, Q7).
 *
 * A pull request is `owner/repo#N` with owner and repo lowercased (GitHub's names are
 * case-insensitive), so a link reads the same from every clone. The pair is normalized `a < b`:
 * A↔B and B↔A are one link. `needs` is the side that must merge FIRST; absent means "together".
 *
 * A re-link with no `needs` KEEPS the pair's direction, in the fold and not only in the op
 * (owner, review round 2026-11-24-pr-review-requests-r1 C8: "an agent re-asserting a link can't
 * silently erase a merge order"): a raced or staged re-link replays through the door alone, so
 * an op-side check would never see the teammate's direction. Clearing it takes an explicit
 * `needs: "together"`. Otherwise the latest act's direction, `by` and `at` stand; an unlink ends
 * the link and its direction; an unlink of a pair with no link is refused.
 */
import { readScope, registerDoor, registerKinds, type LogEvent } from "./eventlog.js";
import { collector, foldJudged, registerReport, type Refusal } from "./validation.js";
import { emitEvent, emitEventChecked } from "./write.js";
import type { Actor } from "./schema.js";
import { inUniverse } from "./sidecar-config.js";

export const PR_LINKS_SCOPE = "links/prs";
const isLinksScope = (scope: string): boolean => scope === PR_LINKS_SCOPE;

/**
 * Whether a universe's surfaces answer for `scope`: its own scopes, and the workspace scopes
 * stored under their own key. Decisions and the standard are stored per universe
 * (`decisions/<u>`, `standard/<u>`), so `inUniverse` alone covers them; `links/prs` is the one
 * that is not, and a blocked one would otherwise be shown nowhere. Add a later such scope here.
 */
export const answersFor = (scope: string, universe: string): boolean => inUniverse(scope, universe) || isLinksScope(scope);

export interface PrLink {
  a: string;
  b: string;
  /** Which side must merge first; absent: they merge together. */
  needs?: "a" | "b";
  by: Actor;
  at: string;
  id: string;
}

const PR_ID = /^[a-z0-9_.-]+\/[a-z0-9_.-]+#[1-9]\d*$/;
export const isPrId = (s: unknown): s is string => typeof s === "string" && PR_ID.test(s);
export const prId = (owner: string, repo: string, n: number): string => `${owner.toLowerCase()}/${repo.toLowerCase()}#${n}`;

/** A link's pair and direction, or why it is malformed. Shape only. */
function pairOf(e: LogEvent): { a: string; b: string; needs?: LinkNeeds } | { error: string } {
  const a = e.data?.a, b = e.data?.b, needs = e.data?.needs;
  if (!isPrId(a) || !isPrId(b)) return { error: "a pull request link names two pull requests as owner/repo#N" };
  if (!(a < b)) return { error: "a pull request link's pair is written in order, a before b, and is two different pull requests" };
  if (needs !== undefined && needs !== "a" && needs !== "b" && needs !== "together") {
    return { error: "a pull request link's `needs` is \"a\", \"b\" or \"together\"" };
  }
  return { a, b, ...(needs ? { needs } : {}) };
}

/** On the event: a side, `"together"` to clear a direction, or absent to keep the pair's. */
export type LinkNeeds = "a" | "b" | "together";

export function foldPrLinksReport(events: LogEvent[]): { value: PrLink[]; refused: Refusal[] } {
  const { refused, refuse } = collector();
  const links = new Map<string, PrLink>();
  for (const e of events) {
    if (e.kind !== "pr.linked" && e.kind !== "pr.unlinked") continue;
    const p = pairOf(e);
    if ("error" in p) { refuse(e, "shape", p.error); continue; }
    const key = `${p.a}\0${p.b}`;
    if (e.kind === "pr.linked") {
      const needs = p.needs === "together" ? undefined : p.needs ?? links.get(key)?.needs;
      links.delete(key);
      links.set(key, { a: p.a, b: p.b, ...(needs ? { needs } : {}), by: e.actor, at: e.at, id: e.id });
    } else {
      if (!links.has(key)) { refuse(e, "state", `${p.a} and ${p.b} are not linked`); continue; }
      links.delete(key);
    }
  }
  return { value: [...links.values()], refused };
}

registerReport(isLinksScope, foldPrLinksReport);
registerDoor(isLinksScope, () => (events) => foldPrLinksReport(events));
const LINK_KINDS = registerKinds(isLinksScope, ["pr.linked", "pr.unlinked"]);

/** The fold for a READ: a refused linear event is damage or newer; see `validation.ts`. */
export function foldPrLinks(events: LogEvent[]): PrLink[] {
  return foldJudged(events, foldPrLinksReport, LINK_KINDS).value;
}

/** The pair in its one order, with `needsFirst` (one of the two) turned into a side. */
export function normalizePair(x: string, y: string, needsFirst?: string): { a: string; b: string; needs?: "a" | "b" } {
  const [a, b] = x < y ? [x, y] : [y, x];
  return { a, b, ...(needsFirst ? { needs: needsFirst === a ? "a" as const : "b" as const } : {}) };
}

export const linkPrsEvent = (logRoot: string, actor: Actor, p: { a: string; b: string; needs?: LinkNeeds }) =>
  emitEvent(logRoot, PR_LINKS_SCOPE, actor, "pr.linked", `${p.a} ${p.b}`, { a: p.a, b: p.b, ...(p.needs ? { needs: p.needs } : {}) });

/**
 * An unlink, or the door's refusal: a teammate's unlink can win the race between the op's
 * check and the replay. The admission refuses nothing itself — the registered door does —
 * so the test of that door cannot pass without it.
 */
export const unlinkPrsEvent = (logRoot: string, actor: Actor, p: { a: string; b: string }): Promise<LogEvent | { error: string }> =>
  emitEventChecked(logRoot, PR_LINKS_SCOPE, actor, async () => ({ kind: "pr.unlinked", subject: `${p.a} ${p.b}`, data: { a: p.a, b: p.b } }));

export async function readPrLinks(logRoot: string): Promise<PrLink[]> {
  return foldPrLinks(await readScope(logRoot, PR_LINKS_SCOPE));
}
