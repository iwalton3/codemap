/**
 * The `reviews/<universe>` family: which branch a pull request came from, and that a review ran.
 *
 * `review.linked {pr, branch}` — the link that carries a branch's findings onto the pull
 * request opened from it. It is written when somebody's codemap first resolves the pull
 * request through `gh` and learns its head branch, or by hand (`link_review`) where there is
 * no `gh`. That bends the sidecar rule that derivable facts stay local projections, on the
 * owner's ruling (2026-09-18): a teammate without `gh` could not otherwise see branch findings
 * under the pull request. It stays honest because the actor is who OBSERVED the link, and a
 * link has no causal order to get wrong. Duplicates from several clones fold to one row.
 *
 * A fork's pull request is never linked: its head branch lives in somebody else's
 * repository, and a local branch of the same name is unrelated code
 * (`docs/review-target-identity.md`, the "unrelated branch" row). Callers enforce that,
 * since only they hold `isCrossRepository`.
 *
 * `review.ran {target, headSha, findings}` — somebody reviewed this pull request or branch at
 * that commit, and found that many findings (plan 2026-11-24-pr-review-requests §2). An act,
 * so it is in the log. Whether it is STALE is not: that is the mark's `headSha` against the
 * pull request's head now, derived on read (`markStale`). The fold keeps the latest mark per
 * (target, reviewer), where a reviewer is a principal AND whether an agent acted for them — so
 * an agent's re-run never replaces its person's own mark. A branch mark reaches the pull
 * request by `review.linked`, joined on read, the way branch findings do.
 */
import { registerKinds } from "./eventlog.js";
import { readScope, registerDoor, type LogEvent } from "./eventlog.js";
import { collector, foldJudged, registerReport, type Refusal } from "./validation.js";
import { emitEvent } from "./write.js";
import type { Actor } from "./schema.js";

export const reviewScope = (universe: string): string => `reviews/${universe}`;

export interface ReviewLink { pr: string; branch: string }

/** One reviewer's latest "a review ran" on one target. */
export interface ReviewMark {
  /** A finding key: `"<n>"` or `"branch:<name>"`. Never a topic. */
  target: string;
  headSha: string;
  findings: number;
  actor: Actor;
  at: string;
  /** The event that recorded it. */
  id: string;
}

export interface Reviews { links: ReviewLink[]; marks: ReviewMark[] }

const FULL_SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/** A `review.ran` event's payload, or why it is malformed. Shape only: a mark stands on no prior state. */
function markOf(e: LogEvent): Omit<ReviewMark, "actor" | "at" | "id"> | { error: string } {
  const target = typeof e.data?.target === "string" ? e.data.target : "";
  const headSha = typeof e.data?.headSha === "string" ? e.data.headSha : "";
  const findings = e.data?.findings;
  // A pull request number or a branch key, as findings are keyed. Not a topic: a topic is
  // walked and signed by hand (`docs/review-topics.md`), and "a review ran" says nothing there.
  // One spelling per pull request: `0012` would be a second key for 12 that no read finds.
  const isPr = /^[1-9]\d*$/.test(target);
  const isBranch = target.startsWith("branch:") && target.length > "branch:".length;
  if (!isPr && !isBranch) return { error: "a review mark needs a pull request number or a branch key as its target" };
  // A full sha only: an abbreviated one never equals the head it is compared with, so the
  // mark would read stale for ever.
  if (!FULL_SHA.test(headSha)) return { error: "a review mark needs the full commit sha it reviewed" };
  if (typeof findings !== "number" || !Number.isInteger(findings) || findings < 0) {
    return { error: "a review mark's finding count must be a whole number, zero or more" };
  }
  return { target, headSha, findings };
}

/** Who a mark belongs to for "latest per reviewer": the person, and whether an agent acted for them. */
export const reviewerKey = (a: Actor | undefined): string => `${a?.principal ?? "?"}\0${a?.via ? "agent" : "person"}`;

/**
 * Every distinct (pr, branch) link in first-seen order, and the latest mark per (target,
 * reviewer) in log order. A link and a mark each name nothing shared and stand on no prior
 * state, so the only refusal is a shape.
 */
export function foldReviewsReport(events: LogEvent[]): { value: Reviews; refused: Refusal[] } {
  const { refused, refuse } = collector();
  const links: ReviewLink[] = [];
  const seen = new Set<string>();
  const marks = new Map<string, ReviewMark>();
  for (const e of events) {
    if (e.kind === "review.linked") {
      const pr = typeof e.data?.pr === "string" ? e.data.pr : null;
      const branch = typeof e.data?.branch === "string" ? e.data.branch : null;
      if (!pr || !/^\d+$/.test(pr) || !branch) { refuse(e, "shape", "a review link needs a pull request number and a branch"); continue; }
      const k = `${pr}\0${branch}`;
      if (seen.has(k)) continue;   // the same link observed again: a no-op (owner, Q5)
      seen.add(k);
      links.push({ pr, branch });
    } else if (e.kind === "review.ran") {
      const m = markOf(e);
      if ("error" in m) { refuse(e, "shape", m.error); continue; }
      const k = `${m.target}\0${reviewerKey(e.actor)}`;
      // Events arrive in log (`seq`) order, so the last one standing is the latest.
      marks.delete(k);
      marks.set(k, { ...m, actor: e.actor, at: e.at, id: e.id });
    }
  }
  return { value: { links, marks: [...marks.values()] }, refused };
}

/** The links alone, for callers that predate marks. */
export function foldReviewLinksReport(events: LogEvent[]): { value: ReviewLink[]; refused: Refusal[] } {
  const r = foldReviewsReport(events);
  return { value: r.value.links, refused: r.refused };
}

registerReport((scope) => scope.startsWith("reviews/"), foldReviewsReport);
registerDoor((scope) => scope.startsWith("reviews/"), () => (events) => foldReviewsReport(events));


/** Every kind this family folds or knows to skip: anything else here is newer (`eventlog.ts registerKinds`). */
const REVIEW_KINDS = registerKinds((scope) => scope.startsWith("reviews/"), ["review.linked", "review.ran"]);
/** The fold for a READ: a refused linear event is damage or newer; see `validation.ts`. */
export function foldReviews(events: LogEvent[]): Reviews {
  return foldJudged(events, foldReviewsReport, REVIEW_KINDS).value;
}
export function foldReviewLinks(events: LogEvent[]): ReviewLink[] {
  return foldReviews(events).links;
}

export const linkReview = (logRoot: string, universe: string, actor: Actor, pr: string, branch: string) =>
  emitEvent(logRoot, reviewScope(universe), actor, "review.linked", `pr-${pr}`, { pr, branch });

/** Record a mark. The door refuses a malformed one; the caller resolves `headSha` and counts `findings`. */
export const markReview = (logRoot: string, universe: string, actor: Actor, target: string, headSha: string, findings: number) =>
  emitEvent(logRoot, reviewScope(universe), actor, "review.ran", target, { target, headSha, findings });

export async function readReviewLinks(logRoot: string, universe: string): Promise<ReviewLink[]> {
  return foldReviewLinks(await readScope(logRoot, reviewScope(universe)));
}

/**
 * Whether a mark is behind the pull request's head: `null` when the head is unknown (no `gh`,
 * no ref), because "could not ask" is never "fresh". The one comparison every surface uses.
 */
export function markStale(mark: { headSha: string }, head: string | null | undefined): boolean | null {
  if (!head) return null;
  return mark.headSha !== head;
}
