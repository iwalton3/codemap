/**
 * Pull requests as first-class review targets.
 *
 * A PR is a *logical* change with a base that nobody has checked out. Two things
 * make it reviewable here: `indexCommit` can snapshot the merge-base and head
 * without touching the working tree, and lanes + triage rank what comes out, so
 * a 27k-line diff becomes an ordered worklist instead of a wall.
 *
 * GitHub access is the `gh` CLI (already required by this project) over
 * `child_process` — no API client dependency.
 */

import { spawnSync } from "node:child_process";
import type { Anchor, Annotation } from "./schema.js";
import { computeDiff, lineDiff, stripCR, type DiffResult, type DiffLine } from "./diff.js";
import { indexBlob } from "./repo.js";
import { readAnnotations, readAnchorStore, snapshotRefusal } from "./store.js";
import { readSnapshot, buildSnapshot } from "./snapshots.js";
import { loadLanes, LANE_POLICY, type Lane } from "./lanes.js";
import { teamNotesByAnchor, findingsByAnchor, type PinnedNote } from "./notes-lookup.js";
import { containedAnchorIds } from "./reviews.js";
import { complexityOf, MONEY_RX, reviewTriageFor, setTriageBatch } from "./triage.js";
import { readTriage } from "./store.js";
import type { Importance } from "./schema.js";
import type { Complexity } from "./schema.js";
import { revParse, mergeBase, hasObject, fetchRef, numstat, readBlobs, isGitRepo, originSlug, prBaseCommit, isAncestor, gitBin, ghBin, defaultBranch } from "./git.js";
import { splitSpec, buildStory, layerOf, spineRole, type PrStory, type StoryStep, type StoryChapter, backendSpineRole } from "./pr-story.js";
import { planPromotion, type Promotion } from "./pr-promote.js";
import { sameBody } from "./normalize.js";

export interface PrRef { owner: string; repo: string; number: number }

/** Accepts a PR URL, `owner/repo#123`, or a bare `123` (with a default repo). */
export function parsePrRef(input: string, fallback?: { owner: string; repo: string }): PrRef | null {
  const url = /github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)/.exec(input);
  if (url) return { owner: url[1]!, repo: url[2]!, number: Number(url[3]) };
  const short = /^([^/\s]+)\/([^#\s]+)#(\d+)$/.exec(input.trim());
  if (short) return { owner: short[1]!, repo: short[2]!, number: Number(short[3]) };
  const bare = /^#?(\d+)$/.exec(input.trim());
  if (bare && fallback) return { ...fallback, number: Number(bare[1]) };
  return null;
}

/** Case-insensitively, because GitHub's owner and repo names are. */
const sameRepo = (a: { owner: string; repo: string }, b: { owner: string; repo: string }): boolean =>
  a.owner.toLowerCase() === b.owner.toLowerCase() && a.repo.toLowerCase() === b.repo.toLowerCase();

/**
 * How long a `gh` call on a page load may hold the server: `spawnSync` blocks the event loop,
 * so a hung network freezes every tab until it returns.
 */
export const PAGE_GH_TIMEOUT_MS = 8_000;
let serveGhTimeout = false;
/**
 * The web server's page-load reads (`fetchPrMeta` unless `fresh`, and `listOpenPrs`) give up
 * after `PAGE_GH_TIMEOUT_MS`; the CLI and MCP keep 120 s (owner, 2026-11-24-pr-review-requests-r2).
 * `serve.ts` turns it on, as `mcp.ts` calls `markAgentSession`: the surface decides.
 */
export function useServeGhTimeout(): void { serveGhTimeout = true; }
/** For tests only: the suite is one process, so a test that turns it on turns it off. */
export function clearServeGhTimeout(): void { serveGhTimeout = false; }

function gh(args: string[], cwd?: string, timeout = 120_000): { ok: boolean; out: string; err: string } {
  const r = spawnSync(ghBin(), args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout });
  const timedOut = (r.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT";
  return { ok: r.status === 0, out: r.stdout ?? "", err: timedOut ? `timed out after ${timeout / 1000}s` : (r.stderr ?? "").trim() };
}

/**
 * Which pull requests are MERGED, as a set of numbers — the fallback for a merge style
 * ancestry cannot see.
 *
 * `landed` is decided by ancestry, which is right, local, free, and never wrong when it
 * says yes. What it cannot see is a SQUASH or a REBASE: both rewrite the commit, so the
 * head a finding was witnessed at is never an ancestor of the trunk however completely
 * its code landed. On a team that squashes, every such finding reads "still in review"
 * for ever and the debt/review split is empty.
 *
 * ONE call for the whole repo rather than one per finding — `gh pr view` per pull request
 * would be dozens of round trips on a page that has to answer quickly. This is the only
 * network read on the backlog path and it is:
 *
 * - **Consulted only when ancestry has already said no.** A `landed` answer never costs
 *   a call, which is the common case on a merge-commit repo.
 * - **Failure-transparent.** No `gh`, no auth, no remote, no network, or a timeout, and
 *   this returns null — the caller keeps ancestry's answer and behaves exactly as it did
 *   before this existed. It must never turn "I could not ask" into a verdict.
 * - **Short-timeouted**, because it sits on a page load. The 120s default is for a
 *   person waiting on a command, not for a dashboard.
 *
 * Cached with a TTL rather than for ever: merged-ness is monotonic per PR, so a cached
 * YES can never go stale — but new merges happen while a server runs, and a permanent
 * memo would keep answering "not merged" for them all day.
 */
/** A merge: when, and the commit it made — `oid` null when GitHub gave none. */
type Merge = { at: string; oid: string | null };
const mergedCache = new Map<string, { at: number; nums: Map<number, Merge>; capped: boolean }>();
const MERGED_TTL_MS = 10 * 60_000;
const MERGED_LIMIT = 200;

/** Merged pull requests in the window, number → merge. */
function mergedList(repoSlug: string): { nums: Map<number, Merge>; capped: boolean } | null {
  const hit = mergedCache.get(repoSlug);
  if (hit && Date.now() - hit.at < MERGED_TTL_MS) return hit;
  const r = gh(["pr", "list", "--repo", repoSlug, "--state", "merged", "--limit", String(MERGED_LIMIT), "--json", "number,mergedAt,mergeCommit"], undefined, PAGE_GH_TIMEOUT_MS);
  if (!r.ok) return null;
  try {
    const parsed = JSON.parse(r.out) as { number: number; mergedAt?: string; mergeCommit?: { oid?: string } | null }[];
    // CAPPED matters, and measuring it is what caught this: `Acme.React` returned exactly
    // 200, which is the limit — so the window is the 200 most recent merges and an older
    // squashed pull request is absent for a reason that has nothing to do with whether it
    // merged. Absence is only authoritative when the list came back short.
    const entry = {
      at: Date.now(), capped: parsed.length >= MERGED_LIMIT,
      nums: new Map(parsed.map((j) => [j.number, { at: j.mergedAt ?? "", oid: j.mergeCommit?.oid ?? null }])),
    };
    mergedCache.set(repoSlug, entry);
    return entry;
  } catch { return null; }
}

/**
 * One pull request's merge state, when the bulk window cannot settle it.
 *
 * Both answers are cached, asymmetrically, and the asymmetry is the point. Merged is
 * MONOTONIC, so a yes holds for ever. A no cannot — the pull request may merge while the
 * server runs — but it still has to be cached, or every OPEN pull request costs a round
 * trip on every dashboard load: the window is capped on any busy repo, so an open PR
 * never appears in the list and falls through to here each time. The TTL is the same one
 * the list uses, which bounds how stale a "not merged yet" can be.
 */
const oneCache = new Map<string, { at: number; merged: Merge | false }>();
function mergedOne(repoSlug: string, n: number): Merge | false | null {
  const key = `${repoSlug}#${n}`;
  const hit = oneCache.get(key);
  if (hit && (hit.merged !== false || Date.now() - hit.at < MERGED_TTL_MS)) return hit.merged;
  const r = gh(["pr", "view", String(n), "--repo", repoSlug, "--json", "state,mergedAt,mergeCommit"], undefined, PAGE_GH_TIMEOUT_MS);
  if (!r.ok) return null;
  try {
    const j = JSON.parse(r.out) as { state: string; mergedAt?: string; mergeCommit?: { oid?: string } | null };
    const merged = j.state === "MERGED" ? { at: j.mergedAt ?? "", oid: j.mergeCommit?.oid ?? null } : false;
    oneCache.set(key, { at: Date.now(), merged });
    return merged;
  } catch { return null; }
}

/**
 * Is this pull request merged? Null when nothing here can say.
 *
 * The bulk list answers in one call for anything inside its window, and a single lookup
 * settles the rest — so the ordinary page costs one round trip, and only a finding on a
 * pull request older than the window costs a second.
 */
export function prIsMerged(repoSlug: string, n: number, reaches: (oid: string) => boolean | null): boolean | null {
  const at = prMergedAt(repoSlug, n, reaches);
  return at === null ? null : at !== false;
}

/**
 * When this pull request merged ONTO THE TRUNK: its time (`""` when GitHub gave none),
 * `false` when it has not, null when nothing here can say. A branch finding needs the TIME,
 * because a branch name is one review for ever and a merge before the finding was filed says
 * nothing about its code (`mergedAfter`). `reaches` says whether a commit is on the trunk.
 */
export function prMergedAt(repoSlug: string, n: number, reaches: (oid: string) => boolean | null): string | false | null {
  const list = mergedList(repoSlug);
  const hit = list?.nums.get(n);
  if (hit !== undefined) return mergedOnto(hit, reaches);
  // Absence is an answer only when the window was not full. Otherwise the pull request
  // may simply be older than the 200 most recent merges, and treating that as "not
  // merged" is the silent-truncation bug this exists to avoid.
  if (list && !list.capped) return false;
  return mergedOnto(mergedOne(repoSlug, n), reaches);
}

/**
 * MERGED is not "on the trunk": a stacked pull request merges into its base branch and reads
 * MERGED while its code is nowhere near main. So its merge commit must reach the trunk —
 * `linkedRepairLanded`'s rule (repair-lifecycle.ts), never "require ancestry of the head",
 * which a squash defeats. A merge commit this clone cannot judge is null, never a no.
 */
export function mergedOnto(m: Merge | false | null, reaches: (oid: string) => boolean | null): string | false | null {
  if (!m) return m;
  if (!m.oid) return null;
  const r = reaches(m.oid);
  return r === null ? null : r ? m.at : false;
}

/**
 * Did any of a branch's linked pull requests merge after `createdAt`? Null when one that
 * could have said yes could not be asked — "I could not ask" is never a no.
 */
export function mergedAfter(prs: string[], createdAt: string, mergedAt: (n: number) => string | false | null): boolean | null {
  let unknown = false;
  for (const p of prs) {
    const n = Number(p);
    if (!Number.isInteger(n) || n <= 0) continue;
    const at = mergedAt(n);
    if (at === null) unknown = true;
    // A merge with no recorded time cannot be ordered against the filing: unknown.
    else if (at === "") unknown = true;
    else if (at !== false && Date.parse(at) > Date.parse(createdAt)) return true;
  }
  return unknown ? null : false;
}

/** Asked once per PATH: it was a process spawn on every PR resolution, cache hit or not. */
const ghOnPath = new Map<string, boolean>();
export function ghAvailable(): boolean {
  const path = `${ghBin()}\0${process.env.PATH ?? ""}`;
  let ok = ghOnPath.get(path);
  if (ok === undefined) ghOnPath.set(path, ok = spawnSync(ghBin(), ["--version"], { encoding: "utf8" }).status === 0);
  return ok;
}

export interface PrMeta {
  number: number; url: string; title: string; author: string;
  baseRef: string; headRef: string; baseSha: string; headSha: string;
  draft: boolean; state: string; createdAt: string; updatedAt: string;
  additions: number; deletions: number; changedFiles: number; commits: number;
  /**
   * Where these facts came from. `git` means the PR's own record was unavailable and
   * the head commit's facts stand in for it — so `title`, `author`, `draft` and
   * `state` are inferences, not GitHub's answer. Marked rather than hidden: a
   * surface that presents a guess as the record is how a reviewer ends up trusting
   * one.
   */
  source: "gh" | "git";
  /**
   * The base branch was GUESSED, not read from the pull request.
   *
   * `refs/pull/N/head` carries a head commit and nothing else, so a PR targeting
   * `release` is indistinguishable from one targeting `main`. Guessing the remote's
   * default is right most of the time and produces a WRONG DIFF the rest — every
   * commit on the real base since the fork point shows up as part of the change.
   * That is worse than unknown metadata, so it is flagged rather than absorbed:
   * pass an explicit base when it is not the default.
   */
  baseInferred?: boolean;
  /**
   * The head branch is in another repository (a fork). Only `gh` knows, so a git-derived
   * meta leaves it unset — and an unset one is never linked to a local branch of the same name.
   */
  crossRepo?: boolean;
  /** The commit a MERGED pull request's merge made — whether it reaches the trunk is what "on main" means. */
  mergeCommit?: string;
}

const PR_FIELDS = "number,url,title,author,baseRefName,headRefName,baseRefOid,headRefOid,isDraft,state,createdAt,updatedAt,additions,deletions,changedFiles,commits,isCrossRepository,mergeCommit";
/**
 * Same minus `commits`. That field is a GraphQL *connection*, and asking for it
 * across a page of PRs multiplies out past GitHub's 500k-node ceiling — a repo
 * with a long history fails the whole query with a limit error rather than
 * returning fewer rows. The list never displays commit counts anyway.
 */
const PR_LIST_FIELDS = "number,url,title,author,baseRefName,headRefName,baseRefOid,headRefOid,isDraft,state,createdAt,updatedAt,additions,deletions,changedFiles";

/**
 * PR metadata, cached briefly in-process.
 *
 * This is a `gh pr view` network round trip — ~470ms measured — and EVERY PR
 * endpoint starts with one, including the per-symbol ones. Expanding a step or
 * signing a symbol in the walkthrough paid it again each time, so half the latency
 * of a click was re-asking GitHub a question whose answer had not changed.
 *
 * The TTL is short because `headRefOid` is the one field that genuinely moves: a
 * force-push shows up within it. Long-lived processes (serve.js, the MCP server)
 * are the ones that benefit; a one-shot CLI run sees no difference either way.
 *
 * `fresh: true` bypasses it. Anything that makes an OUTWARD-FACING claim about the
 * head — publishing viewed state, which GitHub records against whatever the head is
 * NOW — must ask rather than trust a value up to a minute old.
 */
const META_TTL_MS = 60_000;
const metaCache = new Map<string, { at: number; value: PrMeta }>();

/**
 * Drop every cached PR resolution.
 *
 * For tests, which move faster than the TTL: a scenario that pushes a commit and
 * re-reads the pull request inside the same second would otherwise be handed the
 * head from before its own push, and assert happily against state it did not
 * produce. A whole class of tests that cannot see what they just did.
 *
 * No production caller — `fresh: true` is how a surface asks for a current answer,
 * and the TTL is deliberate everywhere else.
 */
export function clearPrMetaCache(): void { metaCache.clear(); }

export function fetchPrMeta(ref: PrRef, opts: { fresh?: boolean } = {}): PrMeta | { error: string } {
  const key = `${ref.owner}/${ref.repo}#${ref.number}`;
  const hit = metaCache.get(key);
  if (!opts.fresh && hit && Date.now() - hit.at < META_TTL_MS) return hit.value;
  // A `fresh` read is outward-facing (above) and must get its answer, so it is never shortened.
  const r = gh(["pr", "view", String(ref.number), "--repo", `${ref.owner}/${ref.repo}`, "--json", PR_FIELDS], undefined,
    serveGhTimeout && !opts.fresh ? PAGE_GH_TIMEOUT_MS : undefined);
  if (!r.ok) return { error: `gh pr view failed: ${r.err || "unknown error"}` };
  try {
    const j = JSON.parse(r.out);
    const meta: PrMeta = {
      number: j.number, url: j.url, title: j.title, author: j.author?.login ?? "?",
      baseRef: j.baseRefName, headRef: j.headRefName, baseSha: j.baseRefOid, headSha: j.headRefOid,
      draft: !!j.isDraft, state: j.state, createdAt: j.createdAt, updatedAt: j.updatedAt,
      additions: j.additions, deletions: j.deletions, changedFiles: j.changedFiles,
      commits: Array.isArray(j.commits) ? j.commits.length : 0,
      source: "gh",
      ...(typeof j.isCrossRepository === "boolean" ? { crossRepo: j.isCrossRepository } : {}),
      ...(typeof j.mergeCommit?.oid === "string" ? { mergeCommit: j.mergeCommit.oid } : {}),
    };
    metaCache.set(key, { at: Date.now(), value: meta });
    return meta;
  } catch (e) { return { error: `could not parse gh output: ${(e as Error).message}` }; }
}

export type PrLookup = (ref: PrRef) => PrMeta | { error: string };
const askGh: PrLookup = (ref) => fetchPrMeta(ref);
/**
 * Failed answers, remembered for `META_TTL_MS` as `fetchPrMeta` remembers good ones: a read
 * that lists several pull requests, offline, otherwise spawns `gh` for each of them on every
 * load. Keyed by the lookup, so a test's stub never answers for another test's in this
 * one-process suite; production shares `askGh`'s.
 */
const failedLookups = new WeakMap<PrLookup, Map<string, { at: number; error: string }>>();

/** `lookup(ref)` (default: `gh`), with a failure cached. For reads that tolerate "unknown". */
export function lookupPrMeta(ref: PrRef, lookup: PrLookup = askGh): PrMeta | { error: string } {
  let failed = failedLookups.get(lookup);
  if (!failed) failedLookups.set(lookup, failed = new Map());
  const key = `${ref.owner.toLowerCase()}/${ref.repo.toLowerCase()}#${ref.number}`;
  const hit = failed.get(key);
  if (hit && Date.now() - hit.at < META_TTL_MS) return { error: hit.error };
  const got = lookup(ref);
  if ("error" in got) failed.set(key, { at: Date.now(), error: got.error });
  else failed.delete(key);
  return got;
}

/** How many open PRs the inbox lists. `listOpenPrs` asks for one more to know whether there ARE more. */
export const OPEN_PR_CAP = 50;

/** Open PRs for a repo, newest first — the "what's on my plate" list. */
export function listOpenPrs(repoSlug: string): { prs: PrMeta[]; truncated: boolean } | { error: string } {
  const r = gh(["pr", "list", "--repo", repoSlug, "--state", "open", "--limit", String(OPEN_PR_CAP + 1), "--json", PR_LIST_FIELDS], undefined,
    serveGhTimeout ? PAGE_GH_TIMEOUT_MS : undefined);
  if (!r.ok) return { error: `gh pr list failed: ${r.err || "unknown error"}` };
  return parseOpenPrList(r.out);
}

/**
 * `gh pr list` output → the inbox. Asked for `OPEN_PR_CAP + 1` rows, so a full extra row is
 * how "showing the newest 50" is known rather than guessed: an "oldest first" over a capped
 * list is the oldest of the newest, and the page has to say so.
 */
export function parseOpenPrList(out: string): { prs: PrMeta[]; truncated: boolean } | { error: string } {
  try {
    const all: PrMeta[] = JSON.parse(out).map((j: any) => ({
      number: j.number, url: j.url, title: j.title, author: j.author?.login ?? "?",
      baseRef: j.baseRefName, headRef: j.headRefName, baseSha: j.baseRefOid, headSha: j.headRefOid,
      draft: !!j.isDraft, state: j.state, createdAt: j.createdAt, updatedAt: j.updatedAt,
      additions: j.additions ?? 0, deletions: j.deletions ?? 0, changedFiles: j.changedFiles ?? 0,
      commits: 0, // not queried for lists — see PR_LIST_FIELDS
      source: "gh" as const,
    }));
    return { prs: all.slice(0, OPEN_PR_CAP), truncated: all.length > OPEN_PR_CAP };
  } catch (e) { return { error: `could not parse gh output: ${(e as Error).message}` }; }
}

/**
 * The branch a PR targets when nobody can be asked: the remote's own default.
 *
 * `git clone` records it as `refs/remotes/origin/HEAD`, so this is a local lookup
 * rather than a guess in the overwhelming majority of repos. The fallbacks exist
 * for a remote added by hand, which never gets the symbolic ref.
 */
export function defaultBaseRef(root: string, remote = "origin"): string {
  return defaultBranch(root, remote);
}

/**
 * The base of a PR whose head has already been MERGED with a merge commit.
 *
 * Once that has happened the head is an ancestor of the base tip, so
 * `merge-base(tip, head)` is the head itself and the PR reads as changing nothing —
 * the collapse `prBaseCommit` refuses to return. GitHub's recorded `baseRefOid`
 * solves it and is exactly what git has no access to, so recover it from the shape
 * of history instead: the earliest merge on the ancestry path from head to tip is
 * the merge that brought it in, and that commit's FIRST parent is the base side.
 *
 * Squash and rebase merges never reach here — they rewrite, so the head is not an
 * ancestor of anything and the ordinary merge-base is already right.
 */
function mergedBaseFor(root: string, headSha: string, baseTip: string): string | null {
  const r = spawnSync(gitBin(), ["rev-list", "--ancestry-path", "--merges", "--parents", `${headSha}..${baseTip}`], { cwd: root, encoding: "utf8" });
  if (r.status !== 0) return null;
  const lines = (r.stdout ?? "").trim().split("\n").filter(Boolean);
  const earliest = lines[lines.length - 1];
  if (!earliest) return null;
  const [, firstParent, ...rest] = earliest.split(" ");
  // Guard against picking up an unrelated merge that merely sits on the path.
  if (!firstParent || ![firstParent, ...rest].includes(headSha)) return null;
  return firstParent;
}

/**
 * PR metadata from git alone, for when there is no `gh` to ask.
 *
 * `refs/pull/N/head` is a server-side ref that GitHub publishes for FORKS too, which
 * is why this covers the case the API was thought to be needed for. What git cannot
 * know is the PR's own record: its title, its author's login, whether it is a draft,
 * and the base sha recorded when it opened. The head commit's own facts stand in,
 * and `source: "git"` says so.
 */
export function prMetaFromGit(
  root: string, number: number, slug: { owner: string; repo: string } | null,
  remote = "origin", opts: { fresh?: boolean; base?: string } = {},
): PrMeta | { error: string } {
  // Cached on the same terms as the `gh` path, and for the same reason: EVERY PR
  // endpoint starts with a resolution, so without this, expanding a walkthrough step
  // pays a fetch and an ls-remote — two network round trips — per click. Keyed by
  // root, since without a slug there is no owner/repo to name it by.
  const key = `git\0${root}#${number}\0${opts.base ?? ""}`;
  const hit = metaCache.get(key);
  if (!opts.fresh && hit && Date.now() - hit.at < META_TTL_MS) return hit.value;

  const local = `refs/remotes/${remote}/pr/${number}`;
  fetchRef(root, remote, `+refs/pull/${number}/head:${local}`);
  const headSha = revParse(root, local);
  if (!headSha) {
    return { error: `no refs/pull/${number}/head on ${remote} — the pull ref is how a PR is reachable without \`gh\`; check the number, or that ${remote} is the repository the PR is on` };
  }

  const baseRef = opts.base ?? defaultBaseRef(root, remote);
  const baseTip = revParse(root, `${remote}/${baseRef}`);
  const merged = baseTip ? isAncestor(root, headSha, baseTip) : false;
  const baseSha = (merged && baseTip ? mergedBaseFor(root, headSha, baseTip) : null)
    ?? (baseTip ? mergeBase(root, baseTip, headSha) : null)
    ?? "";

  const show = spawnSync(gitBin(), ["show", "-s", "--format=%s%x00%an%x00%ae%x00%aI%x00%cI", headSha], { cwd: root, encoding: "utf8" });
  const [subject = "", authorName = "", authorEmail = "", authoredAt = "", committedAt = ""] = (show.stdout ?? "").trim().split("\0");

  const stats = baseSha ? numstat(root, baseSha, headSha) ?? [] : [];
  const commits = baseSha ? countCommits(root, baseSha, headSha) ?? 0 : 0;

  const meta: PrMeta = {
    number,
    url: slug ? `https://github.com/${slug.owner}/${slug.repo}/pull/${number}` : "",
    title: subject || `pull/${number}`,
    author: authorEmail || authorName || "?",
    baseRef,
    // The head's BRANCH name is not in the pull ref, and inventing one would be a
    // claim about where this came from. `prBranchFor` recovers it when the head is
    // also a branch on this remote, which is precisely when it is not a fork.
    headRef: prBranchFor(root, headSha, remote) ?? `pull/${number}/head`,
    baseSha, headSha,
    draft: false,
    state: merged ? "MERGED" : "UNKNOWN",
    createdAt: authoredAt, updatedAt: committedAt,
    additions: stats.reduce((n, f) => n + f.adds, 0),
    deletions: stats.reduce((n, f) => n + f.dels, 0),
    changedFiles: stats.length,
    commits,
    source: "git",
    ...(opts.base ? {} : { baseInferred: true }),
  };
  metaCache.set(key, { at: Date.now(), value: meta });
  return meta;
}

/**
 * The branch on `remote` whose tip is this sha, if there is one.
 *
 * This is the whole fork test, and it needs no API: a same-origin PR's head is also
 * a branch here, and a fork's head is a branch on somebody else's repository and so
 * appears in no line of this output.
 */
export function prBranchFor(root: string, sha: string, remote = "origin"): string | null {
  const r = spawnSync(gitBin(), ["ls-remote", "--heads", remote], { cwd: root, encoding: "utf8", timeout: 120_000 });
  if (r.status !== 0) return null;
  for (const line of (r.stdout ?? "").split("\n")) {
    const [got, ref] = line.split("\t");
    if (got === sha && ref?.startsWith("refs/heads/")) return ref.slice("refs/heads/".length);
  }
  return null;
}

/** Make sure both sides of the PR exist locally, fetching only what's missing. */
export function ensurePrObjects(root: string, meta: PrMeta, remote = "origin"): { ok: boolean; fetched: string[]; error?: string } {
  const fetched: string[] = [];
  if (!hasObject(root, meta.headSha)) {
    const r = fetchRef(root, remote, `pull/${meta.number}/head`);
    if (!r.ok) return { ok: false, fetched, error: `fetch pull/${meta.number}/head failed: ${r.err}` };
    fetched.push(`pull/${meta.number}/head`);
  }
  // The base *branch*, not just its recorded tip — the merge-base is computed against it.
  const r = fetchRef(root, remote, `${meta.baseRef}:refs/remotes/${remote}/${meta.baseRef}`);
  if (r.ok) fetched.push(meta.baseRef);
  if (!hasObject(root, meta.headSha)) return { ok: false, fetched, error: "PR head still missing after fetch" };
  return { ok: true, fetched };
}

export interface LaneTally { lane: Lane; files: number; lines: number; review: string; why: string }
export interface PrFile { path: string; lane: Lane; adds: number; dels: number }

export interface WorkItem {
  id: string; file: string; symbol: string; kind: string;
  change: "added" | "changed" | "removed";
  lane: Lane;
  complexity: Complexity;
  /** Name-shaped money signal — a hint for the triage pass, never a verdict. */
  moneyHint: boolean;
  /**
   * First source line of the symbol. Overloads share a symbolPath, so an
   * event-sourced aggregate's dozen `Apply` methods are indistinguishable in a
   * worklist without it — the reader needs the parameter, not the name.
   */
  signature: string;
  severity: string;
  reviewed: boolean;
  viewed: boolean;
  review?: unknown;
  viewedMark?: unknown;
  rank: number;
}

export interface PrTriageResult {
  pr: PrMeta & { owner: string; repo: string };
  refs: { base: string; head: string; mergeBase: string; baseAheadOfMergeBase: number | null };
  lanes: LaneTally[];
  /** Complaints about `.codemaplanes` — a broken override reroutes attention silently. */
  laneProblems: string[];
  files: PrFile[];
  worklist: WorkItem[];
  diff: DiffResult;
  totals: { changedLines: number; queueLines: number; anchors: number };
}

const SEV_RANK: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3, untriaged: 2.5, complete: 9 };
const CX_RANK: Record<Complexity, number> = { deep: 0, standard: 1, rote: 2, wiring: 3 };

/**
 * Called with every pull request `prContext` resolves through `gh`. A hook because what it
 * does — record the PR→branch link in the sidecar — lives above this module, and an import
 * of it from here is a cycle. Registered once by `ops/pr.ts`, which every PR op goes through.
 */
let resolvedHook: ((root: string, meta: PrMeta) => Promise<unknown>) | null = null;
export function onPrResolved(fn: (root: string, meta: PrMeta) => Promise<unknown>): void { resolvedHook = fn; }

/**
 * Resolve a PR to its two commits and cache their snapshots — everything the whole
 * PR analysis needs BEFORE any diffing, and on its own everything a question about
 * a single symbol needs. Split out because `prAnchorCode` used to reach it through
 * `prTriage`, which meant expanding one step in the walkthrough re-diffed the whole
 * pull request and re-parsed every file it touched.
 */
async function prContext(
  root: string,
  input: string,
  opts: { fetch?: boolean; fallbackRepo?: { owner: string; repo: string }; base?: string } = {},
): Promise<{ ref: PrRef; meta: PrMeta; mergeBase: string; baseTip: string; drift: number | null } | { error: string }> {
  if (!isGitRepo(root)) return { error: "not a git repository" };

  const slug = opts.fallbackRepo ?? originSlug(root);
  // `gh` is asked only when it can actually answer. It talks to GitHub, so a remote
  // that is not GitHub has no PR for it to look up — and the pull ref this falls back
  // to is served by the remote itself, which is why a fork needs no API either. The
  // rule is a property of the remote rather than a flag, so nothing has to remember
  // to set one.
  const useGh = !!slug && ghAvailable();

  // Without a slug there is no owner/repo to name, and a bare number is still a
  // perfectly good reference — the pull ref is on the remote either way.
  const ref = parsePrRef(input, slug ?? { owner: "", repo: "" });
  if (!ref) return { error: `could not read a PR reference from "${input}"` };
  const meta = useGh ? fetchPrMeta(ref) : prMetaFromGit(root, ref.number, slug, "origin", { base: opts.base });
  if ("error" in meta) return meta;

  if (opts.fetch !== false) {
    const f = ensurePrObjects(root, meta);
    if (!f.ok) return { error: f.error ?? "could not fetch PR refs" };
  }
  if (!hasObject(root, meta.headSha)) return { error: `PR head ${meta.headSha.slice(0, 12)} is not in this repo — is ${ref.owner}/${ref.repo} the right universe?` };

  // The one place a pull request is resolved, so the one place its link to its branch is
  // recorded (shared-reviews.ts) — by the ops layer, through `onPrResolved`.
  //
  // Only THIS universe's pull request, and only once its head is here. `review_link` is
  // keyed by NUMBER alone and nothing unlinks it, so resolving
  // `https://github.com/other/lib/pull/12` used to bind other/lib's branch to our #12 —
  // permanently, and shared to the team on the next sync. `meta.crossRepo` cannot catch it:
  // `gh` measures that against the PR's OWN base repo, so a foreign same-repo PR reads
  // `false` exactly like ours.
  if (meta.source === "gh" && resolvedHook && slug && sameRepo(ref, slug)) await resolvedHook(root, meta).catch(() => null);

  // The PR's true base: the merge-base of head and the base branch, NOT the branch
  // tip. For a long-lived branch these differ by hundreds of commits, and using
  // the tip reports every one of them as part of the PR.
  //
  // The base side must be GitHub's recorded `baseRefOid`, not the branch's current
  // tip. Once a PR is MERGED its head is an ancestor of that tip, so the merge-base
  // collapses to the head itself and the diff comes out empty — every merged PR
  // would read as changing nothing. Checked against open, closed and merged PRs:
  // the recorded base sha reproduces GitHub's own file count in all three.
  const baseTip = revParse(root, `origin/${meta.baseRef}`) ?? meta.baseSha;
  const mb = prBaseCommit(root, { recordedBase: meta.baseSha, baseRef: meta.baseRef, headSha: meta.headSha });
  if (!mb) return { error: `no merge-base between ${meta.baseRef} and the PR head` };
  const drift = countCommits(root, mb, baseTip);

  for (const [sha, label] of [[mb, `merge-base(${meta.baseRef})`], [meta.headSha, meta.headRef]] as const) {
    const s = await ensureSnapshot(root, sha, label);
    if (s.error) return { error: `snapshot ${sha.slice(0, 12)}: ${s.error}` };
  }
  seenHead.set(seenKey(root, ref), meta.headSha);
  seenBase.set(seenKey(root, ref), mb);
  return { ref, meta, mergeBase: mb, baseTip, drift };
}

/**
 * The head this process last resolved for a pull request, by root and `owner/repo#number`.
 *
 * No TTL, unlike `metaCache`: this is the head the reviewer was last SHOWN, which is the
 * code a finding filed now is about — more so than a head pushed since they read it.
 */
const seenHead = new Map<string, string>();
/** The base beside each `seenHead` — the PR's own, which is where its deletions are measured from. */
const seenBase = new Map<string, string>();
const seenKey = (root: string, ref: PrRef) => `${root}\0${ref.owner}/${ref.repo}#${ref.number}`;

/**
 * The commit a pull-request finding is witnessed at when the caller names none. Without
 * it the witness was the working tree — usually the BASE during a review — and a base body
 * that is still on the trunk read as `landed` before the pull request merged.
 */
/**
 * A pull request's head as this clone already knows it — the head this process last
 * resolved, else the fetched `origin/pr/N` — with NO network. Null when neither exists.
 */
export function knownPrHead(root: string, input: string): string | null {
  const ref = parsePrRef(input, originSlug(root) ?? { owner: "", repo: "" });
  if (!ref) return null;
  return seenHead.get(seenKey(root, ref)) ?? revParse(root, `refs/remotes/origin/pr/${ref.number}`);
}

/**
 * A pull request's own base — where a symbol it deletes is measured from (owner, triage
 * 2026-09-19-deletion-fixes-review Q2). Null when the PR cannot be resolved: the caller
 * then measures from where the head left the trunk, which is right for every PR cut from
 * the trunk and is what this answered before PRs had a base of their own.
 */
export async function prBaseForFinding(root: string, input: string): Promise<string | null> {
  const ref = parsePrRef(input, originSlug(root) ?? { owner: "", repo: "" });
  const hit = ref && seenBase.get(seenKey(root, ref));
  if (hit) return hit;
  const ctx = await prContext(root, input).catch(() => null);
  return ctx && !("error" in ctx) ? ctx.mergeBase : null;
}

export async function prHeadForFinding(root: string, input: string): Promise<{ sha: string } | { error: string }> {
  const ref = parsePrRef(input, originSlug(root) ?? { owner: "", repo: "" });
  const hit = ref && seenHead.get(seenKey(root, ref));
  if (hit) return { sha: hit };
  const ctx = await prContext(root, input);
  return "error" in ctx ? ctx : { sha: ctx.meta.headSha };
}

export async function prTriage(
  root: string,
  input: string,
  opts: { fetch?: boolean; fallbackRepo?: { owner: string; repo: string }; base?: string } = {},
): Promise<PrTriageResult | { error: string }> {
  const ctx = await prContext(root, input, opts);
  if ("error" in ctx) return ctx;
  const { ref, meta, mergeBase: mb, baseTip, drift } = ctx;

  const diff = await computeDiff(root, mb, meta.headSha);
  if ("error" in diff) return { error: diff.error };

  const lanes = await loadLanes(root);
  const stats = numstat(root, mb, meta.headSha) ?? [];
  const files: PrFile[] = stats.map((f) => ({ path: f.path, lane: lanes.classify(f.path), adds: f.adds, dels: f.dels }));

  const tally = new Map<Lane, LaneTally>();
  for (const f of files) {
    const t = tally.get(f.lane) ?? { lane: f.lane, files: 0, lines: 0, review: LANE_POLICY[f.lane].review, why: LANE_POLICY[f.lane].why };
    t.files++; t.lines += f.adds + f.dels;
    tally.set(f.lane, t);
  }

  const worklist = await buildWorklist(root, mb, meta.headSha, diff, lanes.classify);
  const changedLines = files.reduce((n, f) => n + f.adds + f.dels, 0);
  const queueLines = files.filter((f) => LANE_POLICY[f.lane].review === "queue").reduce((n, f) => n + f.adds + f.dels, 0);

  return {
    pr: { ...meta, owner: ref.owner, repo: ref.repo },
    refs: { base: baseTip, head: meta.headSha, mergeBase: mb, baseAheadOfMergeBase: drift },
    lanes: [...tally.values()].sort((a, b) => b.lines - a.lines),
    laneProblems: lanes.problems,
    files,
    worklist,
    diff,
    totals: { changedLines, queueLines, anchors: worklist.length },
  };
}

/**
 * Cache a commit's anchors if not already cached.
 *
 * A snapshot is immutable for a given anchor-id derivation, so a hit is final —
 * UNLESS it was minted under a different one. Diffing across two derivations reports
 * every affected symbol as removed-and-added; on one real pull request that was 107
 * phantom changes across nine byte-identical files, which put the review queue's
 * coverage permanently out of reach. So a stale-scheme snapshot is rebuilt here,
 * lazily and only when something actually reads it.
 *
 * Referenced anchors it uniquely holds are retained first: `offTree` findings are
 * reachable precisely BECAUSE a snapshot still holds their anchor, and rebuilding
 * under new ids would otherwise strand them.
 */
async function ensureSnapshot(root: string, sha: string, label: string): Promise<{ error?: string }> {
  if (!snapshotRefusal(root, sha)) return {};
  return (await buildSnapshot(root, sha, label)) ? {} : { error: "could not read that commit's tree" };
}

/**
 * Commits in `from..to`, or null when git could not answer (missing object, an
 * unfetched remote-tracking ref). Not 0: every surface suppresses the drift notice
 * at 0, so folding the failure in there rendered "the base branch has not moved"
 * precisely when the base was least known.
 */
function countCommits(root: string, from: string, to: string): number | null {
  const r = spawnSync(gitBin(), ["rev-list", "--count", `${from}..${to}`], { cwd: root, encoding: "utf8" });
  if (r.status !== 0) return null;
  const n = Number((r.stdout ?? "").trim());
  return Number.isFinite(n) ? n : null;
}

/**
 * Rank the changed symbols. Complexity comes from the head source itself, so the
 * ordering is useful even in a universe with no documented nodes yet (the React
 * map is empty today); stakes and review state layer on wherever the map has them.
 */
/**
 * The parse-derived half of the worklist: each changed symbol's complexity and
 * signature, which come from reading and tree-sitter-parsing every file the PR
 * touches at head.
 *
 * This is the expensive half — 1,319ms for 2,012 changed symbols across 490 files,
 * measured — and it is a PURE function of the PR's two commits, both of which are
 * immutable. It was being redone on every request, including the whole-story reload
 * after each sign-off, which is what made signing a symbol on a large pull request
 * take seconds. Review and triage state is the half that genuinely changes, and
 * that is still read fresh below.
 *
 * In-process and bounded: a handful of pull requests are open at a time, and a
 * restart just pays the first request again.
 */
const SHAPE_CACHE_MAX = 8;
const shapeCache = new Map<string, Map<string, { complexity: Complexity; signature: string }>>();

export async function workShapes(
  root: string, mergeBase: string, headSha: string, entries: { b: { id: string; file: string }; change: string }[],
): Promise<Map<string, { complexity: Complexity; signature: string }>> {
  const key = `${root}\0${mergeBase}\0${headSha}`;
  const hit = shapeCache.get(key);
  // Re-insert on a hit: a Map iterates in insertion order, so evicting the first key
  // without this threw out the pull request being worked on most.
  if (hit) { shapeCache.delete(key); shapeCache.set(key, hit); return hit; }

  const wanted = [...new Set(entries.filter((e) => e.change !== "removed").map((e) => e.b.file))];
  const blobs = readBlobs(root, headSha, wanted);
  const shapes = new Map<string, { complexity: Complexity; signature: string }>();
  for (const [path, src] of blobs) {
    for (const a of await indexBlob(src, path)) {
      if (!a.loc) continue;
      const body = src.slice(a.loc.startByte, a.loc.endByte);
      const sig = body.split("\n").map((l) => l.trim()).find((l) => l && !l.startsWith("//") && !l.startsWith("*") && !l.startsWith("/*")) ?? "";
      shapes.set(a.id, {
        complexity: complexityOf(body),
        signature: sig.length > 120 ? sig.slice(0, 119) + "…" : sig,
      });
    }
  }

  if (shapeCache.size >= SHAPE_CACHE_MAX) shapeCache.delete(shapeCache.keys().next().value!);
  shapeCache.set(key, shapes);
  return shapes;
}

async function buildWorklist(
  root: string, mergeBase: string, headSha: string, diff: DiffResult, classify: (p: string) => Lane,
): Promise<WorkItem[]> {
  const entries = [
    ...diff.changed.map((b) => ({ b, change: "changed" as const })),
    ...diff.added.map((b) => ({ b, change: "added" as const })),
    ...diff.removed.map((b) => ({ b, change: "removed" as const })),
  ];
  if (!entries.length) return [];

  const shapes = await workShapes(root, mergeBase, headSha, entries);

  let rt: Awaited<ReturnType<typeof reviewTriageFor>> = new Map();
  try {
    rt = await reviewTriageFor(root, entries.map((e) => ({ kind: "anchor" as const, id: e.b.id })), { ref: headSha, base: mergeBase });
  } catch { /* no live index — fall back to untriaged/unreviewed */ }

  const items: WorkItem[] = entries.map(({ b, change }) => {
    const e = rt.get(`anchor:${b.id}`);
    const shape = shapes.get(b.id);
    // `lane` is NOT cached with the shape: it comes from `.codemaplanes`, which a
    // user can edit between requests, and it is a glob match rather than a parse.
    const lane = classify(b.file);
    return {
      id: b.id, file: b.file, symbol: b.symbol, kind: b.kind, change, lane,
      complexity: shape?.complexity ?? complexityOf(""),
      signature: shape?.signature ?? "",
      moneyHint: MONEY_RX.test(`${b.file} ${b.symbol}`),
      severity: e?.triage.severity ?? "untriaged",
      reviewed: e?.review.code.state === "reviewed",
      viewed: e?.viewed.code.state === "reviewed",
      // The full marks, not just booleans: a replayed or revert-sitting approval
      // must look different on the walkthrough than one signed here.
      review: e?.review.code,
      viewedMark: e?.viewed.code,
      rank: 0,
    };
  });

  const laneRank = (l: Lane) => (LANE_POLICY[l].review === "queue" ? 0 : LANE_POLICY[l].review === "glance" ? 1 : 2);
  items.sort((x, y) =>
    Number(x.reviewed) - Number(y.reviewed) ||
    laneRank(x.lane) - laneRank(y.lane) ||
    (SEV_RANK[x.severity] ?? 5) - (SEV_RANK[y.severity] ?? 5) ||
    Number(y.moneyHint) - Number(x.moneyHint) ||
    (CX_RANK[x.complexity] ?? 1) - (CX_RANK[y.complexity] ?? 1) ||
    x.file.localeCompare(y.file));
  items.forEach((it, i) => { it.rank = i + 1; });
  return items;
}

export interface PacketItem {
  rank: number; id: string; file: string; symbol: string; signature: string;
  /** Absolute line span at the PR head — without it an agent cannot pin a finding to a real file line. */
  startLine?: number; endLine?: number;
  change: "added" | "changed" | "removed";
  lane: Lane; complexity: Complexity; severity: string; moneyHint: boolean;
  /** Source at the PR head. Absent for a removed symbol. */
  head?: string;
  /** Source at the merge-base — present only for a changed symbol, so the agent can compare. */
  base?: string;
}

export interface PrPacket {
  pr: { number: number; title: string; url: string; author: string; headRef: string; baseRef: string; state?: string; mergeCommit?: string };
  refs: { mergeBase: string; head: string };
  /** Spec/doc files the PR itself changed — the author's own account of the change. */
  specs: { path: string; text: string }[];
  counts: { total: number; included: number };
  items: PacketItem[];
}

/**
 * Everything an agent needs to review a PR's symbols without touching the repo:
 * the ranked items with their before/after source, plus the specs the PR ships.
 *
 * Specs come first on purpose — these PRs carry thousands of lines of numbered
 * spec describing the intended behaviour, and a reviewer (human or agent) that
 * reads the code without it is guessing at intent.
 */
export async function prPacket(
  root: string, input: string,
  opts: { limit?: number; offset?: number; lanes?: Lane[]; fetch?: boolean } = {},
): Promise<PrPacket | { error: string }> {
  const t = await prTriage(root, input, { fetch: opts.fetch });
  if ("error" in t) return t;

  const want = new Set<Lane>(opts.lanes ?? ["code"]);
  const selected = t.worklist.filter((w) => want.has(w.lane));
  const offset = opts.offset ?? 0;
  const slice = selected.slice(offset, offset + (opts.limit ?? 40));

  const headByFile = readBlobs(root, t.refs.head, [...new Set(slice.filter((w) => w.change !== "removed").map((w) => w.file))]);
  const baseByFile = readBlobs(root, t.refs.mergeBase, [...new Set(slice.filter((w) => w.change !== "added").map((w) => w.file))]);
  // Parse each blob ONCE. This indexed per ITEM, so a file holding twenty selected
  // symbols was fully tree-sitter-parsed twenty times per side — a default 40-item
  // packet concentrated in one large C# file parsed it ~80 times. `buildWorklist`
  // reads each touched file's head blob once for exactly this reason.
  const spans = new Map<string, Map<string, { startByte: number; endByte: number }>>();
  const locsIn = async (src: string, path: string, side: string) => {
    const key = `${side}\0${path}`;
    let m = spans.get(key);
    if (!m) {
      m = new Map();
      for (const a of await indexBlob(src, path)) if (a.loc) m.set(a.id, { startByte: a.loc.startByte, endByte: a.loc.endByte });
      spans.set(key, m);
    }
    return m;
  };
  const cut = async (src: string | undefined, path: string, id: string, side: string) => {
    if (!src) return undefined;
    const loc = (await locsIn(src, path, side)).get(id);
    return loc ? src.slice(loc.startByte, loc.endByte) : undefined;
  };
  const span = await anchorSpans(root, t.refs.head, slice.filter((w) => w.change !== "removed"));

  const items: PacketItem[] = [];
  for (const w of slice) {
    const loc = span.get(w.id);
    items.push({
      rank: w.rank, id: w.id, file: w.file, symbol: w.symbol, signature: w.signature,
      startLine: loc?.startLine, endLine: loc?.endLine,
      change: w.change, lane: w.lane, complexity: w.complexity, severity: w.severity, moneyHint: w.moneyHint,
      head: w.change === "removed" ? undefined : await cut(headByFile.get(w.file), w.file, w.id, "head"),
      base: w.change === "added" ? undefined : await cut(baseByFile.get(w.file), w.file, w.id, "base"),
    });
  }

  const specPaths = t.files.filter((f) => f.lane === "spec").map((f) => f.path);
  const specBlobs = readBlobs(root, t.refs.head, specPaths);
  const specs = specPaths.map((p) => ({ path: p, text: specBlobs.get(p) ?? "" })).filter((s) => s.text);

  return {
    pr: { number: t.pr.number, title: t.pr.title, url: t.pr.url, author: t.pr.author, headRef: t.pr.headRef, baseRef: t.pr.baseRef },
    refs: { mergeBase: t.refs.mergeBase, head: t.refs.head },
    specs,
    counts: { total: selected.length, included: slice.length },
    items,
  };
}

/**
 * For each id, the other symbols THIS pull request touches that live inside it.
 *
 * Bounded to what the PR touches on purpose. The container's pane shows its whole
 * body, but what a sign-off here is about is the change — and the container's diff
 * is exactly the changed lines inside it, member bodies included, because the span
 * a type anchor carries covers them. Covering untouched neighbours instead would
 * turn one click on a class into a review claim over code this branch never went
 * near, and inflate the map's coverage with it.
 */
export async function prContainment(
  root: string, input: string, ids: string[],
): Promise<{ head: string; base: string; contained: Map<string, string[]> } | { error: string }> {
  const ctx = await prContext(root, input, { fetch: false });
  if ("error" in ctx) return ctx;
  const [head, base] = await Promise.all([readSnapshot(root, ctx.meta.headSha), readSnapshot(root, ctx.mergeBase)]);
  if (!head || !base) return { error: `PR #${ctx.meta.number} is not indexed on both sides — re-open it to cache the snapshots` };

  const baseHash = new Map(base.map((a) => [a.id, a.bodyHash]));
  const headHash = new Map(head.map((a) => [a.id, a.bodyHash]));
  // Added, removed and changed in one test: a side that does not hold the symbol
  // answers undefined, which is not a hash and cannot be compared as one — so
  // absence is still decided by identity, and only two present bodies go through
  // `sameBody`.
  const touched = (id: string) => {
    const b = baseHash.get(id), h = headHash.get(id);
    return b === undefined || h === undefined ? b !== h : !sameBody(b, h);
  };

  const contained = new Map<string, string[]>();
  for (const id of ids) {
    // Both sides: a member the branch DELETES is inside the container's base body
    // only, and its removal is on screen in the container's diff like any other line.
    const inside = new Set([...containedAnchorIds(head, id), ...containedAnchorIds(base, id)]);
    contained.set(id, [...inside].filter(touched));
  }
  return { head: ctx.meta.headSha, base: ctx.mergeBase, contained };
}

/**
 * The PR's story: spec-derived chapters bound to the symbols that implement
 * them, ordered along the command → handler → event → aggregate → read-model
 * spine, with everything the spec fails to account for swept in behind.
 */
export async function prStory(
  root: string, input: string, opts: { fetch?: boolean } = {},
): Promise<(PrStory & {
  pr: PrPacket["pr"];
  refs: { mergeBase: string; head: string; baseAheadOfMergeBase: number | null };
  lanes: LaneTally[];
  laneProblems: string[];
  totals: { steps: number; chapters: number; changedLines: number; queueLines: number };
}) | { error: string }> {
  const t = await prTriage(root, input, { fetch: opts.fetch });
  if ("error" in t) return t;

  const specPaths = t.files.filter((f) => f.lane === "spec").map((f) => f.path);
  const blobs = readBlobs(root, t.refs.head, specPaths);
  const sections = specPaths.flatMap((p) => splitSpec(p, blobs.get(p) ?? ""));

  // Resolved ones are carried too. The walkthrough's ⚑ badge counts only OPEN
  // findings, but the findings list has to be able to show a resolved one so it can
  // be reopened — and the push panel reports them ("2 resolved locally, so not
  // sent"), which is unactionable if they are nowhere on the page.
  const anns = (await readAnnotations(root)).annotations.filter((a) => a.target.kind === "anchor");
  const byAnchor = new Map<string, Annotation[]>();
  for (const a of anns) (byAnchor.get(a.target.id) ?? byAnchor.set(a.target.id, []).get(a.target.id)!).push(a);
  // And the TEAM's, beside them rather than in them — see `notes-lookup.ts`. A pointer
  // is a review aid whose value is being pinned to the line while somebody reads the
  // diff, and this pane showed only the ones this machine wrote.
  const teamNotes = await teamNotesByAnchor(root, new Set(anns.map((a) => a.id)));
  // FINDINGS, which reached this page only through a collapsed panel. Raising one from
  // the diff calls `report_defect`, which files a canonical finding — so pressing the
  // line's ✎ and typing produced nothing at the line it was typed at, and read as a
  // no-op. Local annotations rendered inline and the store that replaced them did not.
  const findingsHere = await findingsByAnchor(root, t.pr.number);

  const steps: StoryStep[] = t.worklist
    .filter((w) => w.lane === "code")
    .map((w) => ({
      anchorId: w.id, file: w.file, symbol: w.symbol, signature: w.signature,
      change: w.change, complexity: w.complexity, severity: w.severity, lane: w.lane,
      layer: layerOf(w.file, w.symbol),
      reviewed: w.reviewed, viewed: w.viewed,
      review: w.review, viewedMark: w.viewedMark,
      annotations: byAnchor.get(w.id) ?? [],
      ...(teamNotes.get(w.id)?.length ? { sharedNotes: teamNotes.get(w.id)! } : {}),
      ...(findingsHere.get(w.id)?.length ? { findings: findingsHere.get(w.id)! } : {}),
    }));

  // Symbol names this universe knows about at all — live plus the PR head — so a
  // spec section can be told apart from one describing another repo's code.
  const known = new Set<string>();
  for (const a of (await readAnchorStore(root).catch(() => ({ anchors: [] as Anchor[] }))).anchors) known.add(a.symbolPath[a.symbolPath.length - 1]!);
  for (const a of (await readSnapshot(root, t.refs.head)) ?? []) known.add(a.symbolPath[a.symbolPath.length - 1]!);

  const story = buildStory(sections, steps, { known });
  return {
    ...story,
    pr: { number: t.pr.number, title: t.pr.title, url: t.pr.url, author: t.pr.author, headRef: t.pr.headRef, baseRef: t.pr.baseRef, state: t.pr.state, mergeCommit: t.pr.mergeCommit },
    refs: { mergeBase: t.refs.mergeBase, head: t.refs.head, baseAheadOfMergeBase: t.refs.baseAheadOfMergeBase },
    // Carried so a walkthrough with nothing in it can say *why* — a PR that is all
    // tests or all generated code has an empty queue by design, and an unexplained
    // empty page reads as a broken one.
    lanes: t.lanes, laneProblems: t.laneProblems,
    totals: { steps: steps.length, chapters: story.chapters.length, changedLines: t.totals.changedLines, queueLines: t.totals.queueLines },
  };
}

export interface PrAnchorCode {
  id: string; file: string; lang: string;
  /** Head source plus its real starting line, so findings can be pinned to file lines. */
  head: string | null; startLine: number;
  /**
   * Base source and its own starting line. For a symbol the PR REMOVES this is the
   * only body there is — the walkthrough shows it, because deleted code is what a
   * review must least skip.
   */
  base: string | null; baseStartLine: number;
  /** Unified diff of base→head. What a reviewer of a *changed* symbol actually wants. */
  lines: DiffLine[];
  /**
   * The two sides disagree about line endings. Reported rather than silently
   * normalised: a CRLF↔LF flip makes every line look rewritten, and a reviewer
   * who is not told will either read a wall of false changes or, worse, trust a
   * diff that quietly hid it.
   */
  lineEndingsChanged: boolean;
  annotations: Annotation[];
  /**
   * The TEAM's notes on this symbol — read-only, and separate from `annotations` for
   * the reason `notes-lookup.ts` gives: those carry actions the UI offers, and a
   * fold-owned note is not locally mutable.
   */
  sharedNotes?: PinnedNote[];
}

/**
 * One anchor's source at the PR head (and at the merge-base, when it existed
 * there). `/api/anchor` reads the working tree, which is on some other branch
 * entirely — a walkthrough has to read the code as the PR actually leaves it.
 */
export async function prAnchorCode(root: string, input: string, id: string): Promise<PrAnchorCode | { error: string }> {
  // Deliberately NOT `prTriage`: answering about one symbol does not need the whole
  // pull request diffed and every file it touches re-parsed for complexity. The two
  // snapshots already say everything this needs — which file the symbol lives in,
  // and which sides it exists on. Measured on a 5-file PR that was 757ms a click;
  // it scales with PR SIZE, and the walkthrough calls this on every expansion.
  const ctx = await prContext(root, input, { fetch: false });
  if ("error" in ctx) return ctx;
  const refs = { head: ctx.meta.headSha, mergeBase: ctx.mergeBase };

  const [headSnap, baseSnap] = await Promise.all([readSnapshot(root, refs.head), readSnapshot(root, refs.mergeBase)]);
  const inHead = headSnap?.find((a) => a.id === id);
  const inBase = baseSnap?.find((a) => a.id === id);
  // Same id on both sides with the same body means the PR did not touch it — which
  // is "not part of this PR", the same answer the worklist lookup used to give.
  if ((!inHead && !inBase) || (inHead && inBase && sameBody(inHead.bodyHash, inBase.bodyHash))) {
    return { error: `anchor ${id} is not part of PR #${ctx.meta.number}` };
  }
  const file = (inHead ?? inBase)!.file;
  return anchorCodeAt(root, id, file, inHead ? refs.head : null, inBase ? refs.mergeBase : null);
}

/**
 * One anchor's source on each side that holds it, the diff between them, and its notes — the
 * code pane a walkthrough reads, for a pull request or a range topic. A null side is not read.
 */
export async function anchorCodeAt(root: string, id: string, file: string, headSha: string | null, baseSha: string | null): Promise<PrAnchorCode> {
  const item = { file };
  const at = async (sha: string) => {
    const src = readBlobs(root, sha, [item.file]).get(item.file);
    if (!src) return { code: null as string | null, startLine: 1 };
    const a = (await indexBlob(src, item.file)).find((x) => x.id === id);
    return a?.loc ? { code: src.slice(a.loc.startByte, a.loc.endByte), startLine: a.loc.startLine } : { code: null, startLine: 1 };
  };
  const head = headSha ? await at(headSha) : { code: null as string | null, startLine: 1 };
  const base = baseSha ? await at(baseSha) : { code: null as string | null, startLine: 1 };
  const anns = (await readAnnotations(root)).annotations.filter((a) => a.target.kind === "anchor" && a.target.id === id);
  // The team's, for the same reason the story's steps carry them: this is the pane a
  // reviewer reads the diff in, and a pointer pinned to a line is worth nothing anywhere
  // else. Read-only and separate — see `notes-lookup.ts`.
  const team = (await teamNotesByAnchor(root, new Set(anns.map((a) => a.id)))).get(id) ?? [];

  const hasCR = (x: string | null) => x != null && x.includes("\r");
  const lineEndingsChanged = base.code != null && head.code != null && hasCR(base.code) !== hasCR(head.code);
  const b = stripCR(base.code), h = stripCR(head.code);
  const lines: DiffLine[] =
    b != null && h != null ? lineDiff(b, h)
      : h != null ? h.split("\n").map((text) => ({ tag: "+" as const, text }))
        : b != null ? b.split("\n").map((text) => ({ tag: "-" as const, text }))
          : [];

  return {
    id, file: item.file, lang: langOf(item.file),
    head: h, startLine: head.startLine, base: b, baseStartLine: base.startLine, lines, lineEndingsChanged, annotations: anns, ...(team.length ? { sharedNotes: team } : {}),
  };
}

/** Line spans for a set of anchors at one commit — one blob read + parse per file. */
export async function anchorSpans(
  root: string, sha: string, items: { id: string; file: string }[],
): Promise<Map<string, { startLine: number; endLine: number }>> {
  const out = new Map<string, { startLine: number; endLine: number }>();
  const wanted = new Map<string, Set<string>>();
  for (const it of items) (wanted.get(it.file) ?? wanted.set(it.file, new Set()).get(it.file)!).add(it.id);
  const blobs = readBlobs(root, sha, [...wanted.keys()]);
  for (const [file, ids] of wanted) {
    const src = blobs.get(file);
    if (!src) continue;
    for (const a of await indexBlob(src, file)) {
      if (ids.has(a.id) && a.loc) out.set(a.id, { startLine: a.loc.startLine, endLine: a.loc.endLine });
    }
  }
  return out;
}

const LANG: Record<string, string> = { cs: "csharp", py: "python", js: "javascript", mjs: "javascript", cjs: "javascript", ts: "typescript", tsx: "typescript", jsx: "javascript" };
const langOf = (file: string) => LANG[file.split(".").pop()?.toLowerCase() ?? ""] ?? "plaintext";


/** What promoting a chapter would write — inspect before it lands in the map. */
export async function prPromotionPlan(
  root: string, input: string, chapterId: string,
): Promise<{ promotion: Promotion; chapter: { id: string; title: string; durable: boolean; source: string }; ref: string } | { error: string }> {
  const story = await prStory(root, input, { fetch: false });
  if ("error" in story) return story;
  const chapter = story.chapters.find((c) => c.id === chapterId);
  if (!chapter) return { error: `no chapter "${chapterId}" in PR #${story.pr.number}` };
  if (!chapter.steps.length) return { error: `chapter "${chapter.title}" has no symbols to cite — a node with no anchors is a floating claim` };
  // All-removed is not "some symbols": the node would cite code this PR DELETES.
  // `document`'s `resolveRefs` unions @work with the head snapshot, and those ids
  // still resolve from @work whenever the working tree is on the base branch, so it
  // would land — with empty accepted hashes, since the head snapshot has no entry
  // for them, which means its staleness can never be judged either.
  if (chapter.steps.every((s) => s.change === "removed")) {
    return { error: `chapter "${chapter.title}" only covers symbols this PR removes — there is nothing left for a node to describe` };
  }
  return {
    promotion: planPromotion(chapter),
    chapter: { id: chapter.id, title: chapter.title, durable: chapter.durable, source: chapter.source },
    ref: story.refs.head,
  };
}

/**
 * Derive stakes and complexity for the symbols a pull request touches.
 *
 * The graph-wide `deriveTriage` cannot reach these: it reads the @work index, and
 * a symbol the branch *adds* is not there — so every added symbol stayed
 * `untriaged`, which is why a big feature PR ranked as an undifferentiated wall.
 * #227 is 521 added symbols against 16 changed ones.
 *
 * Signals, weakest claim first — the graph knows nothing about brand-new code, so
 * these are shape-based and all land as `likely` proposals a human confirms:
 *   - money in the file or symbol name → business-critical (the existing MONEY_RX);
 *   - position on the command → handler → event → aggregate spine → important,
 *     a read model → low (mirrors `structuralImportance`, read off the path
 *     because a new symbol has no node type yet);
 *   - proximity: a file that already holds business-critical or important marks
 *     is presumed to keep producing them (docs/triage.md), so an otherwise
 *     unclassified symbol there inherits `important`.
 * Complexity comes from the head source, which needs no graph at all.
 */
export async function derivePrTriage(
  root: string, input: string, opts: { fetch?: boolean } = {},
): Promise<{ applied: number; refused: number; considered: number; byImportance: Record<string, number> } | { error: string }> {
  const t = await prTriage(root, input, { fetch: opts.fetch });
  if ("error" in t) return t;

  const existing = await readTriage(root);
  // Files that already carry a real stake — the proximity signal.
  const anchorFile = new Map(t.worklist.map((w) => [w.id, w.file]));
  const hotFiles = new Set<string>();
  for (const tr of existing.triage) {
    if (tr.target.kind !== "anchor") continue;
    // legacy stores wrote "mechanical" for the low tier; it is normalised on read
    if (tr.importance === "business-critical" || tr.importance === "important") {
      const f = anchorFile.get(tr.target.id);
      if (f) hotFiles.add(f);
    }
  }

  const LAYER_STAKE: (Importance | undefined)[] = ["important", "important", "important", "important", "low", "important"];
  const items = t.worklist
    .filter((w) => w.lane === "code" && w.change !== "removed")
    .map((w) => {
      const money = MONEY_RX.test(`${w.file} ${w.symbol} ${w.signature}`);
      const role = backendSpineRole(w.file, w.symbol);
      const structural = role === null ? undefined : LAYER_STAKE[role];
      const importance: Importance | undefined =
        money ? "business-critical"
          : structural ?? (hotFiles.has(w.file) ? "important" : undefined);
      const reason = money ? "name suggests money/value"
        : structural ? "on the command → read-model spine"
          : hotFiles.has(w.file) ? "file already holds high-stakes code" : "";
      return { anchorId: w.id, importance, complexity: w.complexity, reason };
    })
    // No signal means no claim. Asserting a stake here would turn "we do not know"
    // into "important", and untriaged already escalates — while the worklist reads
    // complexity off the live source anyway, so the ranking loses nothing.
    .filter((i) => i.importance !== undefined);

  const r = await setTriageBatch(root, items, { source: "agent", ref: t.refs.head });
  const byImportance: Record<string, number> = {};
  for (const i of items) if (i.importance) byImportance[i.importance] = (byImportance[i.importance] ?? 0) + 1;
  return { ...r, considered: items.length, byImportance };
}

/**
 * Why a finding that sits on no symbol in this pull request is nonetheless this
 * pull request's business.
 */
export type OffStoryReason = "posted" | "publish-path" | "in-diff" | "at-head";

export interface OffStoryContext {
  pr: number;
  /** The PR head sha, as `sourceRef` records it when a finding is raised off a snapshot. */
  head: string;
  /** Every path this pull request changes. */
  changed: Set<string>;
  /** The target is not in the working tree, so it cannot be placed on the diff. */
  unplaceable: boolean;
  /** Where that target was last seen — a snapshot's copy or a retained one. */
  file?: string;
}

/**
 * A finding not on the worklist belongs to a pull request only if something TIES
 * it to one. "Its target is not in the working tree" is not such a tie: it is true
 * of every finding on every other branch, so admitting it put the whole map's
 * orphans into every pull request's list, where agents re-cited them against
 * changes that had nothing to do with them.
 *
 * The ties are the four ways a pull request can own code it does not contain:
 * something already posted to it, somewhere a human aimed it, a file it changes,
 * and a body it was read from.
 */
export function offStoryReason(a: Annotation, ctx: OffStoryContext): OffStoryReason | null {
  if (a.postedRef && a.postedRef.pr === ctx.pr) return "posted";
  if (!ctx.unplaceable) return null;
  if (a.publishPath && ctx.changed.has(a.publishPath)) return "publish-path";
  if (ctx.file && ctx.changed.has(ctx.file)) return "in-diff";
  if (a.sourceRef && a.sourceRef === ctx.head) return "at-head";
  return null;
}

/**
 * The landing verdict, as a pure function of the three things that can answer it.
 *
 * Pure so it can be tested without a GitHub repo — the two impure halves (ancestry, and
 * the merged-PR set) are a `git` call and a `gh` call, and neither is the interesting
 * part. What is interesting is the ORDER, and it is the whole design:
 *
 * 1. **Ancestry, when it can speak.** Local, free, and never wrong when it says yes. A
 *    pull request's status field is not enough on its own for the stacked case: a PR merged
 *    into another feature branch reads MERGED while it has not reached the trunk — so the
 *    `isMerged` the caller passes must also require the merge commit to reach the trunk
 *    (`prIsMerged`'s `reaches`).
 * 2. **`null` is "this clone cannot say"** — no `sourceRef`, `@work`, or a commit this
 *    checkout does not have — and it stays `unknown`. Absence of evidence is not evidence,
 *    and guessing either way puts real debt in the wrong pile silently.
 * 3. **Only a NEGATIVE ancestry consults GitHub**, because that is the one ambiguous
 *    answer: genuinely open, or a squash/rebase that rewrote the commit so the head can
 *    never be an ancestor however completely its code landed. A merged pull request's
 *    code is on the trunk however it got there.
 * 4. **A failed lookup keeps ancestry's answer.** No `gh`, no auth, no network, a
 *    timeout: `null` from the thunk, and the verdict is exactly what it was before this
 *    fallback existed. It must never turn "I could not ask" into a verdict.
 */
export function landingOf(
  ancestry: boolean | null,
  pr: string | undefined,
  isMerged: (n: number) => boolean | null,
  /** For a `branch:` key, which has no number to ask about: its linked pull requests (`mergedAfter`). */
  branchMerged?: () => boolean | null,
): "landed" | "open" | "unknown" {
  if (ancestry === null) return "unknown";
  if (ancestry) return "landed";
  if (pr?.startsWith("branch:")) return branchMerged?.() === true ? "landed" : "open";
  const n = Number(pr);
  if (Number.isInteger(n) && n > 0 && isMerged(n) === true) return "landed";
  return "open";
}
