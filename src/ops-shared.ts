import { findingRepairPresentations, repairPresentationKey } from "./ops/repair-presentation.js";
/**
 * The shared-review operations, protocol-free — what the CLI, MCP and HTTP all
 * call. Same rule as `ops.ts`: the logic lives here, the front-ends are thin.
 *
 * Everything degrades to a clear message when no sidecar is configured, because
 * that is the state every existing store is in and none of them should start
 * failing. A sidecar is additive.
 */

import type { Actor, Triage } from "./schema.js";
import { db as openDb } from "./db.js";
import { requireActor, isAgentActor, actorVia } from "./identity.js";
import { comparableHashes, sameBody } from "./normalize.js";
import { realpathSync } from "node:fs";
import { classifyCitations } from "./citation-state.js";
import { evalVersion } from "./doc-version.js";
import { readCached, ensureMaterialized, scopeCurrency, type Projection } from "./materialize.js";
import type { ScopeStatus, ScopeDiagnostic, LogEvent } from "./eventlog.js";
import { scopesOnDisk } from "./eventlog.js";
import { reviewsProjection, prLinksProjection, findingsProjection, docsProjection, notesProjection, walkthroughsProjection, triageProjection, docsByNode, projectionFor } from "./shared-projections.js";
import { anchorIndex, derivationsOf, type AnchorIndex, resolveAnchor} from "./anchor-resolve.js";
import { findingKeyScope, branchKey, branchOf, isBranchKey, isTopicKey, topicOf, normalizeBranch, normalizeFindingKey } from "./review-target.js";
import { reviewScope, foldReviews, linkReview, markReview, markStale, reviewerKey, type ReviewMark } from "./shared-reviews.js";
import { PR_LINKS_SCOPE, foldPrLinks, linkPrsEvent, unlinkPrsEvent, normalizePair, prId, isPrId, answersFor, type PrLink } from "./shared-pr-links.js";
import { resolveSidecar, scopeFor, sidecarIdentity, inUniverse, checkSidecarBinding, universeKey, type SidecarConfig } from "./sidecar-config.js";
import { onArrivals } from "./arrivals.js";
import { deliveryNote } from "./delivery.js";
import { attemptGone, begin, closeSession, discard, dropOp, localConflicts, staged } from "./sync-engine.js";
import { sessionRow, setTx, touchSession, type QueuedOp } from "./sync-queue.js";
import { transportsRemotely } from "./sidecar.js";
import { currentSession } from "./sync-session.js";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { ISO_DATE, parseAsOf, type BugWitness } from "./schema.js";
import { witnessDrift, realDrift } from "./reviews.js";
import { originSlug, headCommit, currentBranch, isAncestor, defaultBranch, revParse, trunkBase, hasObject, branchHead, trunkRef, ORIGIN_SPELLING } from "./git.js";
import { prIsMerged, prMergedAt, mergedAfter, landingOf, knownPrHead, prHeadForFinding, lookupPrMeta, parsePrRef, type PrLookup } from "./pr.js";
import { fetchReviewThreads, type GhRunner } from "./pr-push.js";
import { pullLinear } from "./sidecar.js";
import { ensureSidecar, sync as sidecarSync, receive as sidecarReceive, readManifests, checkPeers, currentManifest, sidecarLineage, isSameSidecar } from "./sidecar.js";
import { lockoutMessage, lockoutOf } from "./lockout.js";
import { recheckLockout, scanForDamage } from "./damage-scan.js";
import {
  createFinding, corroborate, comment, promote, request, setState, recordOutcome,
  markPosted, markUpstreamed, promoteToBug, needsHumanAck, ackQueue, mayRevise,
  revise, relocate, remediate, agentClosureNeedsAck, declineAsk, isStandingBehind, reratedFrom, type Remediation,
  foldFindings, findingScope, prOfScope, findingTier, byReadingOrder,
  type SharedFinding, type Verdict, type Ask, type FindingState, type NewFinding, type FindingTier,
} from "./shared-findings.js";
import { publishWalkthrough, currentWalkthrough, staleWalkthroughs, foldWalkthroughs, walkthroughScope, walkthroughShaped } from "./shared-walkthrough.js";
import {
  createNote, answerNote, resolveNote, allNotes, foldNotes, noteScope, bucketFor,
  type NewNote, type NoteKind,
} from "./shared-notes.js";
import { assertTriageBatch, triageScope, triageOf, isTombstone, type SharedTriage } from "./shared-triage.js";
import { backlogFindingEvent, releaseBacklog, rewitness, assign, isClosed } from "./shared-findings.js";
import { cachedTriage, materializeTriage } from "./triage-publish.js";
export { mirrorNote } from "./notes-publish.js";
export { sharedKnowsNode, docsVerdict, type DocsVerdict } from "./docs-lookup.js";
import { docsVerdict } from "./docs-lookup.js";
import { liveAnchors, liveIndex, anchorFiles } from "./ops/shared.js";
import { cachedDecisions, decisionsView, forgetDecisionScopesRead } from "./ops/decision-holds.js";
import { findingWork, findingMark } from "./ops/finding-work.js";
export { mirrorTriage, mirrorTriageBatch, mirrorTriageClear } from "./triage-publish.js";
import { homed, linkedBranches, prsLinkedTo, writeLocalLink, readSharedNotes, readAnnotations, readAnchorStore, readFindings, loadNodes, loadNodeVersions, nodeIdsWithPublishableVersions, derivationLookup, workIndexFor, readLocalTriage, replaceLocalTriage, coveredTriageTargets, attributeLocalWalkthrough, readBlockedScopes, findingCountsByPr, readUnpublishedWalkthroughs, readStoreMeta, writeStoreMeta, foldedScopes, hasFoldedFromSidecar, SIDECAR_LINEAGE, type SidecarMark } from "./store.js";
import { holdsLock, withLock } from "./lock.js";
import { readSnapshot } from "./snapshots.js";
import {
  publishDocVersion, acceptDocHash, resolveDoc, foldDocs, docScope,
  type NewDocVersion,
} from "./shared-docs.js";
import type { PrWalkthrough } from "./walkthrough.js";
import { wasOf, pushGate } from "./validation.js";

const NO_SIDECAR =
  "no sidecar configured for this universe. Point one at a shared repo with "
  + "CODEMAP_SIDECAR=/path/to/sidecar, or write that path into .codemap/sidecar. "
  + "Everything else works without one.";

export interface Bound { cfg: SidecarConfig; actor: Actor }

/** Resolve the sidecar and the actor together — both are needed for every write. */
/**
 * `via` carries the caller's own model id, and it is the only route it has.
 *
 * `resolveActor` takes a model from the call or from `CODEMAP_AGENT_MODEL`, and
 * nothing in this repo sets that variable — so a write op that does not forward one
 * records "an agent, model unknown". Measured on a real universe: 19 corroborated
 * findings, every author and every verdict attributed to the person with no model at
 * all, which makes cross-model agreement unmeasurable rather than merely unmeasured.
 * `annotate` had the parameter from the start; the shared path did not.
 *
 * Optional, and it stays optional: an agent that was not told what it is must not
 * guess, and a guessed model id is worse than an absent one.
 */
function bind(root: string, via: { model?: string; harness?: string } = {}, opts: { reading?: boolean } = {}): Bound | { error: string } {
  const cfg = resolveSidecar(root);
  if (!cfg) return { error: NO_SIDECAR };
  // A write to the wrong sidecar is worse than a refused one: the event lands in a
  // stranger's log, the read correctly declines to fold it, and the op answers `ok` for a
  // record that is in no table anywhere.
  //
  // Gated by DEFAULT rather than opted into, so a new write op is covered without anyone
  // remembering. `reading` is the narrow exception: reads DEGRADE (serve the rows this
  // store holds, marked non-authoritative) and only the transport stops.
  //
  // This is NOT the only door — an earlier comment here said it was, and it was wrong by
  // eight call sites. `sidecarForWrite` is; see its note.
  if (!opts.reading) {
    const bad = checkSidecarBinding(root, cfg);
    if (bad) return bad;
  }
  const actor = requireActor(root, via);
  if ("error" in actor) return actor;
  universesOn(cfg.path).set(root, cfg);
  return { cfg, actor };
}

/** `bind`, for an ops module outside this one that writes a family of its own (`ops/topics.ts`). */
export const bindShared = bind;

/** Every universe this process has bound to each sidecar: whose rows an arrival must fold. */
const bound = new Map<string, Map<string, SidecarConfig>>();
const universesOn = (logRoot: string): Map<string, SidecarConfig> => {
  let m = bound.get(logRoot);
  if (!m) { m = new Map(); bound.set(logRoot, m); }
  return m;
};
onArrivals(async (logRoot) => {
  for (const [root, cfg] of universesOn(logRoot)) await settleArrivals(root, cfg).catch(() => null);
});

/** The sidecars these universes write through, once each. */
const sidecarsOf = (roots: string[]): string[] =>
  [...new Set(roots.map((r) => resolveSidecar(r)?.path).filter((p): p is string => !!p))];

/**
 * The calling session is ending — an MCP connection closing: attempt what it staged, all or
 * nothing, and keep a refusal as a local conflict for the next open (plan 2.5).
 */
export async function endSession(roots: string[]): Promise<void> {
  const { session } = currentSession();
  for (const s of sidecarsOf(roots)) await closeSession(s, session).catch(() => null);
}

/** Attempt the staged writes of every session that is gone — on start, and on a timer (plan 2.5). */
export async function attemptGoneSessions(roots: string[]) {
  const out: { sidecar: string; session: string; outcome: string }[] = [];
  for (const s of sidecarsOf(roots)) {
    for (const o of await attemptGone(s).catch(() => [])) out.push({ sidecar: s, ...o });
  }
  return out;
}

// --- transactions (plan 2.4, 4.1): the caller's session, on the universe's sidecar ------------

/**
 * Open a transaction: this session's writes stage instead of syncing, and read back as if they
 * had landed, until `sharedSync` pushes them all or none. For anything more than one act — it is
 * one push instead of one per act (GitHub recommends at most 6 a minute per repository).
 */
export async function beginTransaction(root: string) {
  const b = bind(root);
  if ("error" in b) return b;
  return { ...begin(b.cfg.path), note: "writes now stage; `sync` pushes them all or none, `discard` drops them" };
}

/** Drop every write this session has staged and close its transaction. */
export async function discardTransaction(root: string) {
  const b = bind(root, {}, { reading: true });
  if ("error" in b) return b;
  return discard(b.cfg.path);
}

/**
 * Drop one staged write (or dismiss a local conflict) by its event id. The queue is append and
 * drop only: to change a staged write, drop it and write it again.
 */
export async function dropStagedWrite(root: string, eventId: string) {
  const b = bind(root, {}, { reading: true });
  if ("error" in b) return b;
  const r = dropOp(b.cfg.path, eventId);
  return r.ok ? { ok: true, dropped: eventId } : { error: `no staged write or local conflict ${eventId} of this session` };
}

/** The pull loop's last word per sidecar: when, whether it pulled, and if not, why. */
const lastPulls = new Map<string, { at: string; ok: boolean; error?: string; pushBlocked?: string }>();

/**
 * Pull on a timer (plan 4.3): every 30s while in use — any call or request in the last five
 * minutes — doubling while idle up to ten minutes, and back to 30s on the next use. Reads are
 * at most one interval stale, and the page can say when the last one was and why it did not pull.
 */
export function startPullLoop(roots: string[], lastUse: () => number): () => void {
  const FAST = 30_000, CEILING = 600_000, IN_USE = 300_000;
  let delay = FAST, timer: ReturnType<typeof setTimeout> | undefined, stopped = false;
  const tick = async () => {
    if (stopped) return;
    for (const root of roots) {
      const cfg = resolveSidecar(root);
      if (!cfg || !transportsRemotely(cfg.path)) continue;
      const r = await withLock(root, () => sharedPull(root)).catch((e: unknown) => ({ error: String((e as Error)?.message ?? e) }));
      lastPulls.set(cfg.path, {
        at: new Date().toISOString(), ok: !("error" in r),
        ...("error" in r ? { error: String(r.error).slice(0, 300) } : r.pushBlocked ? { pushBlocked: r.pushBlocked.slice(0, 300) } : {}),
      });
    }
    delay = Date.now() - lastUse() < IN_USE ? FAST : Math.min(delay * 2, CEILING);
    if (!stopped) timer = setTimeout(() => void tick(), delay);
    timer?.unref?.();
  };
  timer = setTimeout(() => void tick(), FAST);
  timer.unref?.();
  return () => { stopped = true; if (timer) clearTimeout(timer); };
}

/** A tab that writes has a transaction: its writes stage and its page syncs them (plan 4.2). */
export function openTabTransaction(roots: string[], session: string): void {
  for (const s of sidecarsOf(roots)) { try { setTx(s, session, "web", true); } catch { /* no queue yet */ } }
}

/**
 * What this session has staged, and the writes refused after their session was gone — each with
 * why it was last refused and what it says, so it can be redone (owner, O10: "Need a way to read
 * back the rejected queue to see what specific actions were rejected so they can be re-done").
 * Reading them adopts a gone session's queue (C10), so conflicts come first.
 */
export async function stagedWrites(root: string) {
  const b = bind(root, {}, { reading: true });
  if ("error" in b) return b;
  const row = (o: QueuedOp) => ({ id: o.event.id, kind: o.event.kind, subject: o.event.subject, scope: o.scope, at: o.event.at,
    state: o.state, ...(o.why ? { why: o.why } : {}), ...(o.event.data ? { data: o.event.data } : {}) });
  const conflicted = localConflicts(b.cfg.path).map(row);
  return {
    staged: staged(b.cfg.path).map(row),
    transaction: !!sessionRow(b.cfg.path, currentSession().session)?.tx,
    conflicts: conflicted,
    lastPull: lastPulls.get(b.cfg.path) ?? null,
  };
}

/** How many writes the calling session has staged across these universes' sidecars. */
export function stagedCount(roots: string[]): number {
  let n = 0;
  for (const s of sidecarsOf(roots)) { try { n += staged(s).length; } catch { /* no queue yet */ } }
  return n;
}

/** A web tab's request or poll: it is alive, and it is who owns what it stages (F20d). */
export function touchWebSession(roots: string[], session: string): void {
  for (const s of sidecarsOf(roots)) { try { touchSession(s, session, "web"); } catch { /* no queue yet */ } }
}

/** What a caller says about itself: its model id and the tool running it. Never guessed. */
export interface Via { model?: string; harness?: string }

/** A finding key (`264`, or `branch:<name>`) to its universe-qualified scope. See `findingKeyScope`. */
const prKey = (cfg: SidecarConfig, pr: number | string) => findingKeyScope(cfg, pr);


export interface Materialized {
  /** Scopes considered — the whole universe, not just the ones that moved. */
  scanned: number;
  /** Scopes whose rows this sync had to rebuild. */
  folded: number;
  /** Scopes that cannot answer authoritatively, with why. */
  blocked: { scope: string; reason: string }[];
}

/**
 * Fold every scope this pull moved, so ordinary queries never have to.
 *
 * This is what makes "the log is pull/push, never read on a query" true rather than
 * aspirational. Without it the projection is filled in lazily by whoever happens to
 * query first, so completeness is a property each query earns instead of one the
 * store has — and a cross-scope query returns only the warmed scopes while looking
 * total.
 *
 * Unchanged scopes cost a fingerprint of their shard directory and nothing else, so
 * scanning all of them is how the changed ones are found; there is no separate
 * change-scan to keep in step with the fold.
 *
 * Never throws. A sync that has already moved bytes must not fail because one scope
 * would not fold — the log still holds everything, and the next sync tries again.
 */
async function materializeUniverse(root: string, cfg: SidecarConfig): Promise<Materialized> {
  const identity = sidecarIdentity(cfg);
  const out: Materialized = { scanned: 0, folded: 0, blocked: [] };
  // The standard, explicitly, because it is folded from two scopes and `projectionFor`
  // deliberately does not offer it. Skipping it here would leave the one projection that a
  // ratification writes to un-refreshed until somebody happened to read it.
  out.scanned++;
  try {
    // Dynamic: `standard-publish.ts` sits above this module, and a static edge would be
    // the cycle `import-cycles.test.ts` exists to catch.
    const { cachedStandard } = await import("./standard-publish.js");
    const { standardScope } = await import("./shared-standard.js");
    // `folded`, not unconditionally: an unchanged standard costs two shard fingerprints
    // and nothing else, and counting it as work would make "a pull that moved nothing
    // folds nothing" false for the one scope that is always scanned.
    const { status, diagnostic, folded } = await cachedStandard(root, cfg);
    if (folded) out.folded++;
    if (status !== "complete") out.blocked.push({ scope: standardScope(cfg.universe), reason: diagnostic?.detail ?? status });
  } catch (e: any) {
    out.blocked.push({ scope: `standard/${cfg.universe}`, reason: `could not fold: ${e?.message ?? e}` });
  }
  // Decisions, explicitly, for the standard's reason: every decisions scope folds together.
  out.scanned++;
  try {
    const { status, folded, fresh } = await cachedDecisions(root, cfg);
    if (folded) out.folded++;
    if (status.status === "blocked") out.blocked.push({ scope: `decisions/${cfg.universe}`, reason: status.diagnostic?.detail ?? "blocked" });
    else if (!fresh) out.blocked.push({ scope: `decisions/${cfg.universe}`, reason: "rows are behind the log; the next sync will retry" });
  } catch (e: any) {
    out.blocked.push({ scope: `decisions/${cfg.universe}`, reason: `could not fold: ${e?.message ?? e}` });
  }
  // Links between pull requests, explicitly: a workspace scope, which the loop below skips
  // as outside this universe.
  if (existsSync(join(cfg.path, PR_LINKS_SCOPE))) {
    out.scanned++;
    try {
      const { folded, fresh, status, diagnostic } = await ensureMaterialized(root, cfg.path, PR_LINKS_SCOPE, identity, foldPrLinks, prLinksProjection);
      if (folded) out.folded++;
      if (diagnostic) out.blocked.push({ scope: PR_LINKS_SCOPE, reason: diagnostic.detail });
      else if (!fresh) out.blocked.push({ scope: PR_LINKS_SCOPE, reason: "rows are behind the log; the next sync will retry" });
      else if (status !== "complete") out.blocked.push({ scope: PR_LINKS_SCOPE, reason: status });
    } catch (e: any) {
      out.blocked.push({ scope: PR_LINKS_SCOPE, reason: `could not fold: ${e?.message ?? e}` });
    }
  }
  for (const scope of await scopesOnDisk(cfg.path)) {
    const which = projectionFor(scope);
    if (!which || !inUniverse(scope, cfg.universe)) continue;
    out.scanned++;
    try {
      const { fresh, folded, status, diagnostic } = await ensureMaterialized(root, cfg.path, scope, identity, which.fold, which.proj);
      if (folded) out.folded++;
      // `fresh: false` means the rows are BEHIND the log — the fold kept losing a
      // race with an append. Worth saying out loud here for the same reason a
      // blocked scope is: this is the one moment a person is watching.
      // The DIAGNOSTIC first, as `materializeFindingScopes` does: a refused sidecar is also
      // not fresh, and "the next sync will retry" is false for it.
      if (diagnostic) out.blocked.push({ scope, reason: diagnostic.detail });
      else if (!fresh) out.blocked.push({ scope, reason: "rows are behind the log; the next sync will retry" });
      else if (status !== "complete") out.blocked.push({ scope, reason: status });
    } catch (e: any) {
      out.blocked.push({ scope, reason: `could not fold: ${e?.message ?? e}` });
    }
  }
  return out;
}

/**
 * The half of a transport that is not the transport: fold what arrived. Shared by
 * `sharedSync` and `sharedPull` rather than written twice.
 */
async function settleArrivals(root: string, cfg: SidecarConfig) {
  // AFTER the transport, and only here: `sidecar.ts` is transport and knows nothing
  // about folds or entity kinds. This is also the one moment a person is watching,
  // which is why blocked scopes are reported rather than discovered later.
  //
  // `pushBlocked` because a pull can ARM the gate without any scope being blocked: an event
  // of a family this build does not read is in no scope `materializeUniverse` folds, so the
  // summary said `blocked: []` while the next write was refused as newer. The gate is the one
  // place that knows, so it is asked rather than reconstructed per scope.
  return { materialized: await materializeUniverse(root, cfg), pushBlocked: await pushGate(cfg.path) };
}

/**
 * Receive without publishing.
 *
 * A separate op rather than `sharedSync` with a flag, because the two make different
 * promises to a teammate and the difference is visible on their machine: sync says
 * "here is mine, now give me yours", pull says only the second half. Reading the team's
 * state before deciding whether your own is ready to go is an ordinary thing to want,
 * and the top bar offers this on every page — where sending would be a surprise.
 */
/**
 * Scopes the canonical tables hold rows from that this sidecar does not have.
 *
 * The SYMPTOM of a repoint, computed rather than stored: a row's `source_scope` names
 * where the fold read it, so a scope that is not on disk is a row nothing will ever
 * revisit. Used to say how much is at stake, never to decide anything.
 */
async function strandedScopes(root: string, cfg: { path: string; universe: string }): Promise<string[]> {
  const here = new Set(await scopesOnDisk(cfg.path).catch(() => [] as string[]));
  return foldedScopes(root).filter((sc) => inUniverse(sc, cfg.universe) && !here.has(sc));
}

/**
 * Record which sidecar this is, if it is not already known.
 *
 * Called after a successful transport as well as before it, and the second call is the
 * one that matters: `ensureSidecar` inits a repository but commits NOTHING, so a brand
 * new sidecar has no root commit to identify it until its first sync makes one. Recording
 * only on the way in left the guard permanently one sync behind — a store's very first
 * sidecar was never recorded, so its first repoint was never caught.
 *
 * Never OVERWRITES. Moving this store to another sidecar is `adoptSidecar`, which says
 * what it costs; a silent re-record here would be the whole guard, undone by itself.
 */
function rememberSidecar(root: string, cfg: { path: string }, joined = false): void {
  const mark = readStoreMeta<SidecarMark>(root, SIDECAR_LINEAGE);
  // Re-recorded only when THIS sync replaced the clone's unrelated local history with its
  // remote's (a sidecar set up locally, joining its team) at the path it was recorded at: the
  // binding check passed before the sync, and the sync refused to reset over any local event.
  if (mark?.lineage && !(joined && mark.path === cfg.path)) return;
  const lineage = sidecarLineage(cfg.path);
  if (lineage) writeStoreMeta(root, SIDECAR_LINEAGE, { lineage, path: cfg.path } satisfies SidecarMark);
}

/**
 * The transport's half of the lockout (plan 1.2). A locked clone still pulls — the tip, damaged or
 * repaired (owner, RULE-locked: "If another instance pushes broken state we should still pull
 * it") — and re-checks; the lock clears once nothing here is damaged. That is how a repaired team
 * log releases every clone without a re-clone (docs/log-repair.md). Pushes stay blocked meanwhile
 * (`pushGate`). The pull still refuses to destroy anything of this clone's own.
 */
async function releaseLockout(logRoot: string): Promise<{ error: string } | null> {
  if (!lockoutOf(logRoot)) return null;
  const moved = await pullLinear(logRoot);
  // A joining clone pulls nothing until the explicit sync this runs inside imports its writes
  // (owner, round 3): only its own lines can have locked it, and the re-check judges those.
  if ("error" in moved && !moved.joining) return moved;
  const still = await recheckLockout(logRoot, null);
  return still ? { error: lockoutMessage(still) } : null;
}

/**
 * Fold everything here, and lock and refuse on damage. Before a sync commits, so damage a broken
 * build or a hand edit left in the working tree is never published (owner, batch 4: "don't pile
 * more entries onto a possibly broken datastore") — the commit gate checks shapes, this the acts;
 * and after a merge, so damage that arrived locks now rather than on some later read.
 */
async function damageHere(logRoot: string): Promise<{ error: string } | null> {
  const l = await scanForDamage(logRoot);
  return l ? { error: lockoutMessage(l) } : null;
}

export async function sharedPull(root: string) {
  const b = bind(root);
  if ("error" in b) return b;
  const locked = await releaseLockout(b.cfg.path);
  if (locked) return locked;
  const r = await sidecarReceive(b.cfg.path, b.actor);
  if ("error" in r) return r;
  const damaged = await damageHere(b.cfg.path);
  if (damaged) return damaged;
  rememberSidecar(root, b.cfg, !!r.joined);
  const arrived = await settleArrivals(root, b.cfg);
  return { ...arrived, ok: true, universe: b.cfg.universe, sidecar: b.cfg.path, ...r };
}

/** Send and receive. The whole point of the button. */
export async function sharedSync(root: string) {
  const b = bind(root);
  if ("error" in b) return b;
  const locked = await releaseLockout(b.cfg.path) ?? await damageHere(b.cfg.path);
  if (locked) return locked;
  const r = await sidecarSync(b.cfg.path, b.actor, `codemap: ${b.cfg.universe}`);
  if ("error" in r) return r;
  const damaged = await damageHere(b.cfg.path);
  if (damaged) return damaged;
  rememberSidecar(root, b.cfg, !!r.joined);
  const arrived = await settleArrivals(root, b.cfg);
  // The generated docs/rules/ follows the standard the sync just brought, where the repository
  // has been cut over to it; anywhere else it is skipped.
  const { writeRulesProjection } = await import("./rules-projection.js");
  const rules = await writeRulesProjection(root, { when: "sync" }).catch((e: Error) => ({ error: e.message }));
  return { ...arrived, ok: true, universe: b.cfg.universe, sidecar: b.cfg.path, ...r, ...("skipped" in rules ? {} : { rules }) };
}

/**
 * Move this store to a different sidecar, deliberately, and say what it costs.
 *
 * The escape hatch `checkSidecarBinding`'s refusal names, and it exists because one nobody
 * can get past is what makes people delete their store. It migrates nothing: the events
 * live in a repository this store no longer points at, and inventing rows for them here
 * would be exactly the false provenance the log exists to prevent.
 *
 * **The rows folded from the old sidecar GO, and this says so before it happens.** An
 * earlier version of this claimed to keep them and could not: a fold is total per scope,
 * so the moment the new sidecar's `bugs/<universe>` is folded it replaces them with its
 * own, which is empty of them. Promising otherwise would have been a comment that made
 * the code below look correct while it did the opposite — so what this returns is the
 * list of scopes about to be replaced, and the caller shows it.
 *
 * **What makes that safe is that they are a PROJECTION.** The events are still in the old
 * sidecar; pointing `.codemap/sidecar` back at it and syncing folds them again and the
 * rows return. That is the recovery, it is stated in the result, and there is a test that
 * runs it — because a claim about recoverability that nobody has executed is exactly the
 * kind this project has been wrong about before.
 *
 * The refusal is what protects the accidental case. This is only reachable when somebody
 * typed it, and a PERSON has to: an agent reaching it could move a store off its team in
 * one call.
 */
export async function adoptSidecar(root: string) {
  const cfg = resolveSidecar(root);
  if (!cfg) return { error: NO_SIDECAR };
  const actor = requireActor(root);
  if ("error" in actor) return actor;
  if (isAgentActor(actor)) {
    return { error: "moving this store to a different sidecar is a person's call — it is the team it belongs to" };
  }
  if (!existsSync(cfg.path)) {
    return { error: `there is no sidecar at ${cfg.path} to adopt. Fix the path in .codemap/sidecar first — adopting an absent one would record a team that does not exist.` };
  }
  const ready = await ensureSidecar(cfg.path, actor);
  if ("error" in ready) return ready;
  const lineage = sidecarLineage(cfg.path);
  if (!lineage) return { error: `${cfg.path} has no history yet, so there is nothing to adopt — sync once to create it` };

  const was = readStoreMeta<SidecarMark>(root, SIDECAR_LINEAGE);
  const stranded = await strandedScopes(root, cfg);
  writeStoreMeta(root, SIDECAR_LINEAGE, { lineage, path: cfg.path } satisfies SidecarMark);
  forgetDecisionScopesRead(root);
  return {
    ok: true as const,
    universe: cfg.universe,
    sidecar: cfg.path,
    ...(was ? { was: was.lineage, wasAt: was.path } : {}),
    lineage,
    /** Scopes whose rows the next fold replaces. The events are still in the old sidecar. */
    replaced: stranded,
    note: stranded.length
      ? `${stranded.length} scope(s) of rows came from the previous sidecar and are replaced the next `
        + `time this one is read — a fold is total, so there is no keeping them beside somebody else's. `
        + `They are a projection, not the record: point .codemap/sidecar back at ${was?.path ?? "the old sidecar"} `
        + `and sync, and they fold again.`
      : "nothing was folded from another sidecar, so nothing is replaced",
  };
}

/** Who else is on this sidecar, and whether their codemap agrees with ours. */
export async function sharedStatus(root: string) {
  const cfg = resolveSidecar(root);
  if (!cfg) return { error: NO_SIDECAR };
  const actor = requireActor(root);
  const mine = currentManifest("error" in actor ? "" : actor.principal);
  const peers = await readManifests(cfg.path);
  const incompat = checkPeers(peers, mine);
  const { splitState } = await import("./findings-unify.js");
  const split = await splitState(root);
  // The SAME guard every write goes through, so the page and the refusal cannot drift.
  const vanished = checkSidecarBinding(root, cfg);
  return {
    universe: cfg.universe,
    sidecar: cfg.path,
    // The one thing worth saying before anything else on this page: the path is wrong,
    // and everything below is describing a sidecar that is not there.
    ...(vanished ? { blocked: vanished.error } : {}),
    you: "error" in actor ? null : actor.principal,
    // Activating a sidecar and leaving findings off it is the state that produced every
    // "no finding X on pr Y" — the record was real and the log had never heard of it.
    ...(split ? { unmigratedFindings: split.local.length, action: "codemap unify-findings" } : {}),
    peers: peers.map((p) => ({ principal: p.principal, anchorScheme: p.anchorScheme, hashScheme: p.hashScheme })),
    ...(incompat ? { [incompat.fatal ? "blocked" : "warning"]: incompat.message } : {}),
  };
}

export async function shareFinding(root: string, pr: number | string, f: NewFinding, via: Via = {}) {
  // The projection keys a branch finding's row by `branch` on its `created` event, since
  // the scope is a hash; a `branch:` key without the field filed a row nothing could list.
  const keyed = branchOf(String(pr));
  if (keyed !== null) {
    if (f.branch !== undefined && f.branch !== keyed) return { error: `the key names branch "${keyed}" but \`branch\` says "${f.branch}"` };
    f = { ...f, branch: keyed };
  }
  // Likewise a topic finding's `topic`, which the door checks names a live topic.
  const topic = topicOf(String(pr));
  if (topic !== null) {
    if (f.topic !== undefined && f.topic !== topic) return { error: `the key names topic "${topic}" but \`topic\` says "${f.topic}"` };
    f = { ...f, topic };
  }
  const b = bind(root, via);
  if ("error" in b) return b;
  await ensureSidecar(b.cfg.path, b.actor);
  const id = await createFinding(b.cfg.path, prKey(b.cfg, pr), b.actor, f);
  const mz = await materializeFindings(root, b.cfg, pr);
  return { ...mz, ok: true, id, note: deliveryNote(root) };
}

/**
 * Is the tree this verdict is being formed on actually reading the code in question?
 *
 * A verdict is a claim about CODE, and nothing checked which code. A triage pass on
 * `Acme.React` re-read every finding against whatever `@work` pointed at — `document-ui`,
 * a branch that predated the pull request under review — and refuted five findings for
 * being "not present". They merged to main the next day; one refutation reads exactly
 * inverted from what the code says. `sourceRef` recorded the discrepancy faithfully and
 * nobody looked at it.
 *
 * The test is local and needs no network: the finding was witnessed at `sourceRef`, so
 * if this checkout does not CONTAIN that commit, it is missing the code the finding is
 * about. `isAncestor` shells out per call — it is NOT memoised, whatever this note used
 * to say; `landedIn` below is where the caching lives, and only because it can key on two
 * resolved commits.
 *
 * Three answers, and the middle one is the point:
 *
 * - `ok` — the ref is contained, or there is nothing to check against.
 * - `unknown` — the finding carries no `sourceRef`, or was witnessed at `@work` (which
 *   names no commit). 29 of 43 records on that universe were in this state, which is why
 *   the error was invisible. Recorded, not refused: absence of evidence is not evidence.
 * - `missing` — the checkout demonstrably lacks the code. REFUSED.
 */
function verdictGround(root: string, f: SharedFinding, at?: string): { state: "ok" | "unknown" | "missing"; ref?: string; head?: string } {
  const ref = f.sourceRef;
  // A branch finding is about the BRANCH, which the checkout answering is usually not on
  // (an agent in a worktree reads through the main checkout). Its code is at the branch head.
  // `at` is the caller naming the commit it read, which outranks both.
  // A topic finding has no branch: its code is on the trunk, which the checkout answers for
  // as it does for a pull request's.
  const branch = f.branch ?? branchOf(String(f.pr ?? ""));
  const head = at ?? (branch ? branchHead(root, branch, f.namedRef) : headCommit(root));
  if (!ref || ref === "@work" || !head) return { state: "unknown", ref, head: head ?? undefined };
  return { state: isAncestor(root, ref, head) ? "ok" : "missing", ref, head };
}

export const corroborateFinding = homed(async function corroborateFinding(
  root: string, pr: number | string, id: string, verdict: Verdict, rationale: string,
  via: Via & { anyway?: boolean; at?: string } = {},
) {
  const b = bind(root, via);
  if ("error" in b) return b;
  if (!rationale.trim()) return { error: "a verdict without a rationale is a vote, not a review — say what you checked" };
  const f = (await cachedFindings(root, b.cfg, pr)).value.get(id);
  const ground = f ? verdictGround(root, f, via.at) : { state: "unknown" as const };
  if (ground.state === "missing" && !via.anyway) {
    return {
      error: `${id} was witnessed at ${ground.ref!.slice(0, 12)}, which this checkout does not contain — so the code it `
        + `is about is not the code you are reading. A verdict formed here is a verdict about a different tree: that is `
        + `how five findings on another universe were refuted for being "not present" the day before they merged.\n\n`
        + `Read it at its own ref (\`git show ${ground.ref!.slice(0, 12)}:<file>\`, or check out the pull request's head), `
        + `then say the verdict with \`at\` naming the commit you read. Pass \`anyway\` if you have read the right code by some other route and know this is fine.`,
    };
  }
  await corroborate(b.cfg.path, prKey(b.cfg, pr), b.actor, id, verdict, rationale, ground.head);
  const mz = await materializeFindings(root, b.cfg, pr);
  return {
    ...mz, ok: true, id, verdict,
    // Said out loud rather than only stamped: a verdict nobody could ground is the state
    // that made the original error undetectable, and the reader should know which it is.
    ...(ground.state === "unknown"
      ? { grounded: false as const, note: "this finding records no ref it was witnessed at, so nothing could check that you are reading the code it is about. Your verdict is stamped with this checkout's head." }
      : {}),
  };
});

export const commentOnFinding = homed(async function commentOnFinding(root: string, pr: number | string, id: string, body: string, inReplyTo?: string, via: Via = {}) {
  const b = bind(root, via);
  if ("error" in b) return b;
  if (!body.trim()) return { error: "an empty comment says nothing" };
  const e = await comment(b.cfg.path, prKey(b.cfg, pr), b.actor, id, body, inReplyTo);
  const mz = await materializeFindings(root, b.cfg, pr);
  return { ...mz, ok: true, id: e.id };
});

/**
 * Record what happened about a finding — fixed, deferred, not being fixed.
 *
 * NOT gated on confirmation, unlike a revision. It is an observation about the code that
 * adds a fact and rewrites nobody's claim, so the gate protecting somebody's confirmed
 * wording has nothing to protect here — and gating it would re-block the case the axis
 * exists for, which is a submitter fixing findings other people confirmed.
 */
export const remediateFinding = homed(async function remediateFinding(
  root: string, pr: number | string, id: string, state: Remediation,
  opts: { detail?: string; ref?: string } = {},
) {
  const b = bind(root, {});
  if ("error" in b) return b;
  if (state === "fixed-on-branch" || state === "fixed-on-default") {
    const f = (await cachedFindings(root, b.cfg, pr)).value.get(id);
    if (!f) return { error: `no finding ${id} on pull request ${pr}` };
    const scope = findingScope(prKey(b.cfg, pr));
    const work = findingWork(await decisionsView(root), f, b.cfg.universe, { scope, review: prOfScope(scope) });
    if (!work.allowed) return { error: work.reason };
  }
  await remediate(b.cfg.path, prKey(b.cfg, pr), b.actor, id, state, opts.detail, opts.ref);
  const mz = await materializeFindings(root, b.cfg, pr);
  return { ...mz, ok: true, id, remediation: state };
});

/**
 * Fold every `findings/` scope in this universe into rows, and say which would not.
 *
 * **A cross-PR read of the canonical table MUST call this first.** The table is a
 * projection, and reading it raw is how a `MATERIALIZER_VERSION` bump gets bypassed:
 * an upgraded store whose shards have not moved serves the rows its OLD build folded,
 * for ever, because the scope fingerprint knows the version and nothing else changed.
 * `sharedFindings` reads one PR and has always materialized it; `findingBacklog` and
 * `search` read all of them, which is what this is for. Cheap when nothing moved — one
 * `stat` per shard per scope.
 *
 * Blocked scopes are RETURNED, never swallowed. A blocked scope still answers, so the
 * rows are served either way; what a caller must not do is present a partial answer as
 * the whole one. A bare `.catch(() => null)` here made a half-folded universe look
 * like a clean one.
 */
export async function materializeFindingScopes(root: string): Promise<{ scope: string; reason: string }[]> {
  const cfg = resolveSidecar(root);
  if (!cfg) return [];
  const blocked: { scope: string; reason: string }[] = [];
  const identity = sidecarIdentity(cfg);
  for (const scope of await scopesOnDisk(cfg.path).catch(() => [] as string[])) {
    if (!inUniverse(scope, cfg.universe) || !scope.startsWith("findings/")) continue;
    // `projectionFor` classifies every `findings/` scope, which the filter above has
    // already required — so there is no "unclassified" case to handle here.
    const which = projectionFor(scope)!;
    try {
      const { fresh, status, diagnostic } = await ensureMaterialized(root, cfg.path, scope, identity, which.fold, which.proj);
      // The DIAGNOSTIC first when there is one. `fresh: false` used to have a single cause
      // — the fold gave up racing an appender, which the sentence below correctly calls
      // retryable — and now has two: a sidecar that is absent or is not this store's,
      // which is not retryable at all and comes with a diagnostic that says so. Reporting
      // the retryable sentence over that tells somebody to wait for a sync that will refuse.
      if (diagnostic) blocked.push({ scope, reason: diagnostic.detail });
      else if (!fresh) blocked.push({ scope, reason: "rows are behind the log; the next sync will retry" });
      else if (status !== "complete") blocked.push({ scope, reason: status });
    } catch (e: any) {
      blocked.push({ scope, reason: `could not fold: ${e?.message ?? e}` });
    }
  }
  return blocked;
}

/**
 * Where a finding is judged (owner, triage 2026-09-19-deletion-fixes-review Q9, verbatim:
 * "for backlog it should reflect the state of the default branch. The general rule is if the
 * finding is live in the default branch, it shows as debt, otherwise it shows as either in
 * review or needing revalidation if the citations don't match").
 *
 * - landed, or no ref to place it by → the default branch's TIP;
 * - still in review → its change's CURRENT head (Q10): a branch's ref, a pull request's
 *   fetched `origin/pr/N` or the head this process last resolved. No network here: a head
 *   this clone cannot read is `undecidable`, never a guess.
 *
 * The working tree is never consulted — an uncommitted local edit is not the state of the
 * default branch. A backlog's witness is taken HERE too (`witnessAt`), or a witness from one
 * place judged against another wakes the moment it is set.
 */
async function findingJudge(root: string, all: SharedFinding[]) {
  // Has this finding's code reached the trunk? LOCAL — `isAncestor` shells out once per
  // ref and memoises — because the question is about code, not about a pull request's
  // status field. That also gets the stacked case right, which the GitHub answer does
  // not: PR #280 in the measured data merged into `feat/deferred-charge-pricing`, so it
  // reads MERGED on GitHub while its code is not on the trunk and its findings are still
  // ordinary review.
  const trunk = trunkRef(root);
  // Consulted LAZILY and at most once: only if some finding's ancestry says `open`, and
  // only then. A repo that merges with merge commits never pays for it, and a machine
  // with no `gh`, no auth or no network gets `null` and keeps ancestry's answer.
  const slug = originSlug(root);
  // Merged ONTO the trunk: the merge commit must reach it, or a stacked PR reads landed (R17).
  const reached = new Map<string, boolean | null>();
  const reaches = (oid: string): boolean | null => {
    if (!reached.has(oid)) reached.set(oid, !trunk || !revParse(root, oid) ? null : isAncestor(root, oid, trunk.sha));
    return reached.get(oid)!;
  };
  const isMerged = (n: number): boolean | null =>
    slug ? prIsMerged(`${slug.owner}/${slug.repo}`, n, reaches) : null;

  const mergedAt = (n: number) => (slug ? prMergedAt(`${slug.owner}/${slug.repo}`, n, reaches) : null);

  // The trunk tip's bodies, once per listing (a snapshot is cached per sha). A finding whose
  // cited body is there is landed whatever its ref says — a cherry-pick, or code the trunk
  // already had: the defect is live (owner, triage 2026-09-19-branch-review-round Q9/Q11).
  // Compared by id AND hash, so a body under another derivation never counts.
  // Only when some finding has a body to compare: building the tip is a write, and a
  // listing with nothing to ask it must not snapshot the trunk as a side effect.
  const witnessed = all.some((f) => f.target.kind === "anchor" && f.witness);
  const tip = trunk && witnessed ? await readSnapshot(root, trunk.sha).catch(() => null) : null;
  const tipBodies = new Map((tip ?? []).map((a) => [a.id, a.bodyHash]));
  const tipIdx = tip ? liveIndex(root, new Map(tip.map((a) => [a.id, a]))) : null;
  // Did the trunk hold this symbol where the change left it? Snapshots are cached per sha,
  // so a listing pays one per distinct change base, and only for deletions gone from the tip.
  const heldAt = new Map<string, Set<string> | null>();
  const trunkHeld = async (f: SharedFinding) => {
    const ref = f.sourceRef;
    if (!ref || ref === "@work") return false;
    const base = trunkBase(root, ref)?.sha;
    if (!base) return false;
    if (!heldAt.has(base)) heldAt.set(base, await readSnapshot(root, base).then((s) => (s ? new Set(s.map((a) => a.id)) : null)).catch(() => null));
    return !!heldAt.get(base)?.has(f.witness!.anchorId);
  };
  // A DELETION is on the tip when the symbol is gone from it (Q2 of triage
  // 2026-09-19-post-round-review amends Q9 for deletions), with three guards:
  // - only with a tip to look at: an unreadable trunk has no symbols, which is not the
  //   deletion landing;
  // - ABSENT, not merely missing — an id another build derived is incomparable, and falls
  //   through to ancestry (I10, docs/anchor-id-provenance.md §6);
  // - only for a symbol the trunk HELD where the change left it. A stacked change deleting
  //   what its parent added was never on the trunk, so its absence there proves nothing:
  //   it lands when the change does (owner, triage 2026-09-19-deletion-fixes-review Q8).
  const onTip = async (f: SharedFinding) => {
    if (f.target.kind !== "anchor" || !f.witness) return false;
    if (!f.witness.deleted) return tipBodies.get(f.witness.anchorId) === f.witness.bodyHash;
    if (!tipIdx || resolveAnchor(f.witness.anchorId, [f.witness.bodyHash], tipIdx).at !== "absent") return false;
    return trunkHeld(f);
  };

  const landedAt = async (f: SharedFinding) => {
    if (await onTip(f)) return "landed" as const;
    const ref = f.sourceRef;
    // A topic key has no pull request and no branch to ask about, so ancestry's answer stands.
    const branch = f.branch ?? branchOf(String(f.pr ?? ""));
    return landingOf(
      !ref || ref === "@work" || !trunk ? null : landedIn(root, ref, trunk.sha),
      branch ? branchKey(branch) : f.pr,
      // Thunks, so the network read happens only for a finding ancestry could not place.
      isMerged,
      () => (branch ? mergedAfter(prsLinkedTo(root, branch), f.createdAt, mergedAt) : null),
    );
  };


  const indexes = new Map<string, AnchorIndex | null>();
  const indexOf = async (sha: string | null | undefined) => {
    if (!sha) return null;
    if (!indexes.has(sha)) {
      const snap = await readSnapshot(root, sha).catch(() => null);
      indexes.set(sha, snap ? liveIndex(root, new Map(snap.map((a) => [a.id, a]))) : null);
    }
    return indexes.get(sha)!;
  };
  /**
   * The commit a finding's change is at NOW, or null when this clone cannot say.
   *
   * For a pull request that is the LINKED BRANCH's remote head. GitHub puts a same-repo
   * PR's head on an ordinary branch, and codemap already records which one — `review_link`,
   * written by `observePrBranch` and folded from the sidecar, so a teammate who never
   * resolved the PR still has it after a sync. What `knownPrHead` consults instead is
   * `refs/remotes/origin/pr/N`, which exists only where an operator configured
   * the `refs/pull/<n>/head` fetch refspec by hand (`pr-bulk.ts` documents it as exactly
   * that), so it missed on every ordinary clone and the answer depended on whether
   * THIS process had already resolved the PR through `gh`. Kept behind the link for the
   * operators who do have it.
   *
   * A miss now means something real — a fork PR (never linked), a deleted branch, or a
   * clone that has not fetched — and lands in `unfetched` rather than being read as drift.
   * `origin/<branch>` moves under a force-push, which is correct: it is the PR's current
   * head. It would be the wrong change entirely if a branch name were reused for a
   * different pull request, which is bounded by the link being keyed per (repo, number).
   */
  const headOf = (f: SharedFinding): string | null => {
    const branch = f.branch ?? branchOf(String(f.pr ?? ""));
    if (branch) return branchHead(root, branch, f.namedRef);
    // A topic's change is the trunk itself: its code now is the trunk's tip.
    if (f.topic ?? topicOf(String(f.pr ?? ""))) return trunk?.sha ?? null;
    for (const linked of linkedBranches(root, String(f.pr ?? ""))) {
      const sha = revParse(root, `refs/remotes/origin/${linked}`);
      if (sha) return sha;
    }
    return knownPrHead(root, String(f.pr ?? ""));
  };
  const landedOf = new Map<string, Awaited<ReturnType<typeof landedAt>>>();
  const landing = async (f: SharedFinding) => {
    if (!landedOf.has(f.id)) landedOf.set(f.id, await landedAt(f));
    return landedOf.get(f.id)!;
  };
  // No default branch at all — a gitless universe, which is supported — leaves the working
  // tree as the only state there is, so it is the judge there and nowhere else.
  let work: AnchorIndex | undefined;
  const workIdx = async () => {
    if (!work) {
      const store = await readAnchorStore(root).catch(() => null);
      const ids = all.flatMap((f) => [f.witness?.anchorId, f.backlogged?.witness?.anchorId])
        .filter((id): id is string => !!id);
      const files = anchorFiles(root, ids, new Map((store?.anchors ?? []).map((a) => [a.id, a])));
      work = liveIndex(root, await liveAnchors(root, files));
    }
    return work;
  };
  const tipOrTrunk = async () => (trunk ? tipIdx ?? indexOf(trunk.sha) : workIdx());
  /**
   * Where a finding is judged — or `"unfetched"`, meaning nothing here can judge it.
   *
   * Three states, not two (owner, Ruling 7): *never seen* is not *stale*. A finding whose
   * change this clone does not have was judged AT THE TRUNK TIP, which for a deletion
   * witness is a positive claim that the deletion was reverted. The repair for it is to
   * fetch, not to re-review, so it must not read as drift.
   *
   * `unknown` covers three different absences and only one of them is "never seen": no
   * `sourceRef` at all, no trunk to compare against, or a commit this clone cannot
   * resolve. Only the last is discriminated — `hasObject` asks it locally, with no
   * network, which is the constraint this design already holds itself to.
   */
  const indexFor = async (f: SharedFinding, anchorId: string): Promise<AnchorIndex | null | "unfetched"> => {
    const state = await landing(f);
    if (state === "unknown") {
      const ref = f.sourceRef;
      const neverSeen = !!ref && ref !== "@work" && !hasObject(root, ref);
      return neverSeen ? "unfetched" : tipOrTrunk();
    }
    if (state !== "open") return tipOrTrunk();
    const head = headOf(f);
    // Not "cannot compare": there is nothing here to compare AGAINST. Saying so is what
    // keeps `unjudgeable` meaning what its name says, and sends the reader to `fetch`
    // rather than to a re-evaluate that refuses.
    if (!head) return "unfetched";
    const at = await indexOf(head);
    // Code the change never touched is trunk code, judged at the default branch whatever the
    // change's state — the owner, asked while this was applied (2026-09-19): a finding on
    // trunk code the branch never touched, then the default branch rewrites it → "Needs
    // revalidation", not "In review". Untouched = the head holds the same body as where the
    // change left the trunk.
    const hereNow = at?.get(anchorId);
    if (head && hereNow !== undefined) {
      const was = (await indexOf(trunkBase(root, head)?.sha))?.get(anchorId);
      if (was !== undefined && sameBody(was, hereNow)) return tipOrTrunk();
    }
    return at;
  };
  /**
   * `same` / `moved` / `undecidable` / `unfetched`, or null with no witness. A deletion's
   * coming back is its drift.
   *
   * `unfetched` is passed through rather than collapsed into `undecidable`: they are the
   * two answers a reader acts on differently — fetch the change's head, against re-witness
   * this finding — and one bucket for both is what made the hub advise a repair that
   * refuses.
   */
  const drifted = async (f: SharedFinding, w?: BugWitness) => {
    if (!w) return null;
    const idx = await indexFor(f, w.anchorId);
    if (idx === "unfetched") return "unfetched" as const;
    if (!idx) return "undecidable" as const;
    const changes = witnessDrift([w], idx);
    if (!changes.length) return "same" as const;
    return realDrift(changes).length ? "moved" as const : "undecidable" as const;
  };
  /**
   * The anchor as it stands where `f` is judged — what a backlog's release condition
   * compares against. Undefined when there is nowhere to read it, `"unfetched"` included:
   * that is the signal `defer_finding` refuses on, rather than recording a deferral whose
   * wake condition could never fire.
   */
  const witnessAt = async (f: SharedFinding, anchorId: string): Promise<BugWitness | undefined> => {
    const idx = await indexFor(f, anchorId);
    const hash = idx === "unfetched" ? undefined : idx?.get(anchorId);
    return hash === undefined ? undefined : { anchorId, bodyHash: hash };
  };
  /** Is this finding's change simply absent from this clone? See `indexFor`. */
  const unfetched = async (f: SharedFinding, anchorId: string) => (await indexFor(f, anchorId)) === "unfetched";
  return { trunk, landing, drifted, witnessAt, unfetched };
}

/**
 * The finding backlog — every open finding, sorted by what the CODE says about it.
 *
 * The queue that did not exist, and it is a projection rather than a record because
 * every bucket is derivable: nothing here is stored, so no fold can disagree with it and
 * there is nothing to keep in sync. Six buckets, and the split is the whole design —
 * "97 open findings" is one number nobody can act on, and these are six that name a
 * different next action each.
 *
 * **Nothing here promotes anything to a bug.** A bug queue that everything drains into
 * is a bug queue people learn to ignore, which is the failure this was built to avoid
 * rather than cause; the backlog exists precisely so that promotion can stay a deliberate,
 * one-at-a-time act.
 *
 * Judged against the DEFAULT BRANCH, or an unmerged finding against its change's current
 * head — never the working tree. See `findingJudge` for the rule and whose it is.
 */
export async function findingBacklog(root: string, opts: { asOf?: string } = {}) {
  // Through `parseAsOf`, like every other `asOf` in the tree. The comparison below is
  // LEXICOGRAPHIC, so a caller-supplied `"today"` — which is what an agent reaches for
  // over MCP — makes every deadline read as passed and empties the sleeping bucket into
  // `due`. `ISO_DATE` is shape-only and would admit `2026-02-30`; this round-trips it.
  // THROWS on a value it cannot round-trip, exactly as every other `asOf` consumer does.
  // A silent fallback would be the bug: the comparison below is lexicographic, so a
  // caller-supplied `"today"` — what an agent reaches for over MCP — makes every deadline
  // read as passed and empties the sleeping bucket into `due`. `.at` is the date part,
  // so a date is compared against a date.
  const asOf = opts.asOf ? parseAsOf(opts.asOf).at.slice(0, 10) : new Date().toISOString().slice(0, 10);

  // MATERIALIZE FIRST — see `materializeFindingScopes`. Reading the table raw is how a
  // version bump gets bypassed, which is the skew `MATERIALIZER_VERSION` 19 exists to
  // prevent; this read did not do it, so the bump was necessary and not sufficient.
  const blockedScopes = await materializeFindingScopes(root);

  const all = (await readFindings(root, {})).findings.filter((f) =>
    // A finding that BECAME A BUG has taken one of the two exits, and the obligation
    // moved with it — `promotedToBug` leaves the state open on purpose so the pull
    // request's history still shows it was raised there. Counting it as undisposed made
    // "file bug" look like it did nothing: the row reloaded unchanged and `attention`
    // did not move, and the only way to clear it was `resolve`, which asserts something
    // nobody checked. The bug queue is where it is tracked now.
    !isClosed(f.state) && !f.bug);
  const decisions = await decisionsView(root);
  const universe = universeKey(root);
  const eligibility = new Map(all.map((f) => [f, findingWork(decisions, f, universe)]));

  const judge = await findingJudge(root, all);
  const trunk = judge.trunk;

  // Once per finding: the row reports it and the buckets are judged by it.
  const landedOf = new Map<string, Awaited<ReturnType<typeof judge.landing>>>();
  for (const f of all) landedOf.set(f.id, await judge.landing(f));

  const row = (f: SharedFinding) => ({
    id: f.id, pr: f.pr, target: f.target, severity: f.severity,
    /**
     * BOTH, because the names are inverted from what they suggest and a reader picking
     * one gets the wrong half. `comment` is the DESCRIPTION — what the defect is — and
     * `text` is the running triage narrative, revised as people re-check it ("RE-TRIAGE
     * 2026-08-21 — FIXED UPSTREAM, verified at head b24dc21e…"). A backlog row that led
     * with `text` showed the audit trail where the finding should be, which is unreadable
     * as a queue: every row opens with what somebody did about it and never says what it
     * was. `sharedFindings` has always summarised with `comment ?? text` for this reason.
     */
    text: f.text, comment: f.comment,
    state: f.state, needsAck: needsHumanAck(f), author: f.author, createdAt: f.createdAt,
    /**
     * `landed` is the moment a finding changes KIND. Until then it is pull-request
     * review; after it, the code is on the trunk and an unactioned finding is debt that
     * nothing will raise again — the historic default being that it is never marked
     * won't-fix, never promoted, and simply rots until somebody rediscovers the defect.
     *
     * Ancestry decides it, and a squash or rebase — which rewrites the commit, so the
     * head is never an ancestor — falls back to asking GitHub whether the pull request
     * merged. See `landingOf` for the order and why each step is where it is.
     */
    landed: landedOf.get(f.id)!,
    ...(f.backlogged ? { backlogged: f.backlogged } : {}),
    // So a re-evaluate is VISIBLE on the row it was pressed on. Without it the act
    // changed nothing a reader could see, and the natural response is to press again.
    ...(f.assignment ? { assignment: { kind: f.assignment.kind, by: f.assignment.by.principal, at: f.assignment.at } } : {}),
    ...(f.witnessAttached ? { witnessAttached: f.witnessAttached } : {}),
    ...findingMark(decisions, f, universe),
    work: eligibility.get(f)!,
  });
  const b = {
    /** Discoverable here, but withheld from the dependent work selection. */
    paused: [] as (ReturnType<typeof row> & { pausedFrom: string })[],
    /** Carried, the date has passed. The release condition fired. */
    due: [] as ReturnType<typeof row>[],
    /** Carried, and the exact code the decision was about changed where it is judged (`findingJudge`). */
    woken: [] as ReturnType<typeof row>[],
    /** Carried and still asleep — not debt, and deliberately not in `attention`. */
    sleeping: [] as ReturnType<typeof row>[],
    /** Not backlogged, code unchanged: a live claim about the code, with no disposition. */
    live: [] as ReturnType<typeof row>[],
    /** Not backlogged, code moved: re-validate. The existing `possiblyFixed` question. */
    moved: [] as ReturnType<typeof row>[],
    /**
     * Not landed, and its change's head still holds what it witnessed: ordinary review, owed
     * on its pull request or branch page. Listed, and deliberately not in `attention` (Q11).
     */
    inReview: [] as ReturnType<typeof row>[],
    /**
     * The change this finding is about is not in this clone, so nothing here can judge
     * it. Listed, and deliberately NOT in `attention` — the same reason `inReview` is
     * excluded: it is not work anyone can do without fetching first (owner, Ruling 12).
     * The repair is to fetch the change's head, never to re-evaluate.
     */
    unfetched: [] as ReturnType<typeof row>[],
    /**
     * No witness, or a witness this build cannot compare — an id another derivation
     * minted. Exactly those two: a change this clone never fetched is `unfetched`, and
     * used to land here carrying advice (`rewitness_finding`) that refuses a finding
     * which already has a witness.
     */
    unjudgeable: [] as ReturnType<typeof row>[],
  };

  const offer = (bucket: "due" | "woken" | "live" | "moved" | "unjudgeable", f: SharedFinding) => {
    if (eligibility.get(f)?.allowed) b[bucket].push(row(f));
    else b.paused.push({ ...row(f), pausedFrom: bucket });
  };
  for (const f of all) {
    if (f.backlogged) {
      // Date first, because it is the condition that is guaranteed to fire. Drift is the
      // early wake, and one with no witness simply never takes that path — which is
      // exactly what an acknowledgement has always done.
      // Sliced on READ too. The write-side normalisation only fixes records made from now
      // on, and a record stored with a full timestamp compares as greater than the date it
      // names — so it slept a day past its own deadline.
      if (f.backlogged.until.slice(0, 10) <= asOf) offer("due", f);
      else if (await judge.drifted(f, backlogWitnessOf(f)) === "moved") offer("woken", f);
      else b.sleeping.push(row(f));
      continue;
    }
    const d = await judge.drifted(f, f.witness);
    if (d === "same") {
      if (landedOf.get(f.id) === "open") b.inReview.push(row(f));
      else offer("live", f);
    }
    else if (d === "moved") offer("moved", f);
    // BEFORE the fall-through, or "never seen" lands in the bucket whose advice refuses.
    else if (d === "unfetched") b.unfetched.push(row(f));
    else offer("unjudgeable", f);
  }

  const rows = Object.values(b).flat();
  return {
    asOf,
    trunk: trunk?.name ?? null,
    /** Scopes this answer could not be formed from — the backlog below is INCOMPLETE. */
    blocked: blockedScopes,
    counts: Object.fromEntries(Object.entries(b).map(([k, v]) => [k, v.length])),
    /** Split by KIND, not by bucket: what is debt, what is still review, what cannot say. */
    byLanding: {
      landed: rows.filter((r) => r.landed === "landed").length,
      open: rows.filter((r) => r.landed === "open").length,
      unknown: rows.filter((r) => r.landed === "unknown").length,
    },
    ...b,
    /**
     * What a person actually owes. `sleeping` is excluded ON PURPOSE — a backlogged
     * finding with a
     * live release condition is a decision that has been made, and counting it as debt
     * would make the one honest way to defer look identical to ignoring the thing.
     */
    attention: b.due.length + b.woken.length + b.live.length + b.moved.length + b.unjudgeable.length,
  };
}

/**
 * Ancestry answers, memoised on the two RESOLVED commits.
 *
 * `isAncestor` shells out on every call and is not memoised — a comment here used to say
 * it was, which is the kind of confident wrong note that stops the next reader looking.
 * Unmemoised it cost one `git merge-base` PER FINDING: measured at 211ms for 91 calls on
 * `Acme.API`, against 21ms for the 11 distinct commits behind them, and it grows with the
 * finding count rather than with the history. The landing page reads this now, so that is
 * the difference between a page and a wait.
 *
 * Keyed on the trunk's SHA rather than its name, which is what makes a process-lifetime
 * cache sound rather than merely fast: ancestry between two fixed commits is immutable,
 * so there is nothing to invalidate — and a fetch that advances the trunk simply produces
 * a different key instead of a stale answer. Keying on `origin/main` would have been the
 * bug, and it is the reason this does not live inside `isAncestor` itself, where the
 * caller may legitimately pass a moving name.
 */
const ancestry = new Map<string, boolean>();
function landedIn(root: string, commit: string, trunkSha: string): boolean | null {
  // RESOLVE FIRST, and return null when it does not. `isAncestor` shells out to
  // `merge-base --is-ancestor`, which exits non-zero both for "not an ancestor" and for
  // "this clone does not have that object" — so a ref that was never fetched, or a
  // shallow clone, answered a confident `open` ("still in review") for code that may well
  // be on the trunk. Caching that made it permanent for the process, which is the one way
  // this memo could be unsound: ancestry between two RESOLVED commits is immutable, but
  // "I could not look" is not an answer and must never be memoised as one.
  //
  // Resolving also keys the cache on a SHA rather than whatever string the record holds:
  // a `sourceRef` naming a branch would otherwise cache an answer that moves.
  const sha = revParse(root, commit);
  if (!sha) return null;
  const key = `${root}\0${sha}\0${trunkSha}`;
  const hit = ancestry.get(key);
  if (hit !== undefined) return hit;
  const yes = isAncestor(root, sha, trunkSha);
  // A NEGATIVE is only stable in a complete clone. `rev-parse --verify` proves the two
  // commits are present; it does not prove the graph BETWEEN them is, and a shallow
  // boundary hides exactly that — `merge-base --is-ancestor` then exits non-zero for
  // ancestry that a later deepen would demonstrate. Caching that made it permanent for
  // the process. A positive is safe either way: ancestry once shown never stops holding.
  if (yes || !isShallow(root)) ancestry.set(key, yes);
  return yes;
}

/** Does this clone have a shallow boundary? One `stat`, cached — it changes on deepen. */
const shallowSeen = new Map<string, { at: number; yes: boolean }>();
function isShallow(root: string): boolean {
  const hit = shallowSeen.get(root);
  // Short TTL rather than process lifetime, because `fetch --unshallow` is precisely the
  // event this needs to notice, and it happens while a server is running.
  if (hit && Date.now() - hit.at < 30_000) return hit.yes;
  const yes = existsSync(join(root, ".git", "shallow"));
  shallowSeen.set(root, { at: Date.now(), yes });
  return yes;
}

/**
 * The anchor's hash AS IT STANDS NOW — the code, not the store's cached row.
 *
 * `liveAnchors` re-reads the file, which is the point: a backlog deadline's witness and a
 * repaired witness must both describe the working tree at the moment of the act, not
 * whatever the last index happened to record.
 */
async function witnessNow(root: string, anchorId: string): Promise<BugWitness | undefined> {
  const known = (await readAnchorStore(root).catch(() => null))?.anchors.find((a) => a.id === anchorId);
  if (!known) return undefined;
  const live = (await liveAnchors(root, [known.file])).get(anchorId);
  return live ? { anchorId, bodyHash: live.bodyHash } : undefined;
}

/**
 * The two things backlogging cannot do without, checked once so every store refuses alike.
 *
 * Exported because `backlogOn` dispatches on the record and the LOCAL paths have no fold
 * behind them to catch a bad input later — a second copy of these sentences is how the
 * ends drift into refusing different things. `kind` only names the record in the
 * sentence; the rule is identical for a finding and a bug, and that is the point.
 */
export function checkBacklogInput(input: { until?: string; reason?: string }, kind: "finding" | "bug" = "finding"): { error: string } | null {
  const until = input.until?.trim();
  if (!until || !ISO_DATE.test(until)) {
    return {
      error:
        `backlogging a ${kind} needs \`until\` (an ISO date). It is the deadline that brings it `
        + "back, and the only one: "
        + "a linked issue may be evidence but never the condition, because a ticket closed as "
        + `won't-do, moved or deleted leaves the ${kind} asleep permanently and silently. Every `
        + "deferral on record here is in exactly that state.",
    };
  }
  if (!input.reason?.trim()) return { error: `backlogging a ${kind} needs a reason — it is a record of a decision, not a mute button` };
  return null;
}

/**
 * The `until` a record actually stores: the DATE part, nothing else.
 *
 * `ISO_DATE` is `^\d{4}-\d{2}-\d{2}(T|$)`, so it admits a bare trailing `T` and a full
 * timestamp. Both then lose a day, because every reader compares `until <= asOf`
 * LEXICOGRAPHICALLY against a date: `"2027-01-01T"` sorts after `"2027-01-01"`, so on the
 * deadline itself the record still reads asleep. Slicing at the source means the guard,
 * the two stores and the fold all hold the same ten characters.
 */
export const backlogUntil = (until: string): string => until.trim().slice(0, 10);

/**
 * An ANCHOR-target finding witnesses its own target and nothing else.
 *
 * Without this a caller could point the witness at unrelated code — the record would keep
 * saying it is about `a_real` while every drift answer was computed from `a_unrelated`,
 * so edits to the actual defect would never wake it and edits elsewhere would. A wrong
 * witness is worse than none: none is visibly `unjudgeable`, this looks settled.
 *
 * Exported because `rewitnessOn` checks it before either store resolves anything — one
 * rule, one message, whichever half owns the row.
 */
export async function checkWitnessTarget(root: string, id: string, anchorId?: string): Promise<{ error: string } | null> {
  if (!anchorId) return null;
  const f = (await readFindings(root, {})).findings.find((x) => x.id === id);
  if (!f) return null;
  if (f.target.kind === "anchor") {
    return anchorId === f.target.id ? null : {
      error:
        `${id} is filed on ${f.target.id}, so that is what witnesses it — a witness on `
        + `${anchorId} would answer drift about different code while the record still named `
        + `this one. Relocate the finding if the target moved.`,
    };
  }
  // A NODE target cites several anchors and a finding about it may legitimately be
  // witnessed by any ONE of them — but not by an anchor the node does not cite. Exempting
  // node targets entirely, which the first version did, left the whole hole open on the
  // half of findings that carry the fuzzier target.
  const node = (await loadNodes(root)).find((n: { id: string }) => n.id === f.target.id);
  if (!node) return null;   // a target this store cannot resolve is not ours to judge
  return node.anchors.includes(anchorId) ? null : {
    error:
      `${id} is filed on node ${f.target.id}, which does not cite ${anchorId} — a witness `
      + `outside the node's own anchors answers drift about code the finding is not about. `
      + `Its anchors here are: ${node.anchors.slice(0, 5).join(", ")}${node.anchors.length > 5 ? ", …" : ""}.`,
  };
}

/** The anchor a finding is about, hashed as it stands now. Shared with the local path. */
export async function witnessNowFor(root: string, id: string, anchorId?: string): Promise<BugWitness | undefined> {
  const f = (await readFindings(root, {})).findings.find((x) => x.id === id);
  if (!f) return undefined;
  // A deletion's state is its absence, which the filing witness already states.
  if (!anchorId && f.witness?.deleted) return { ...f.witness };
  const a = anchorId ?? f.witness?.anchorId ?? (f.target.kind === "anchor" ? f.target.id : undefined);
  return a ? witnessNow(root, a) : undefined;
}

/** One finding's landing, decided exactly as the backlog decides it. */
export async function findingLanding(root: string, f: SharedFinding) {
  return (await findingJudge(root, [f])).landing(f);
}

/**
 * A backlog's witness as it should be READ: an older build's plain witness on a deletion
 * finding's own anchor is a deletion witness. The fold derives this for shared rows
 * (`shared-findings.ts`, `finding.backlogged`); a local row is never folded, so it is
 * derived here (triage 2026-09-19-deletion-fixes-review I5).
 */
function backlogWitnessOf(f: SharedFinding): BugWitness | undefined {
  const bw = f.backlogged?.witness;
  return bw && !bw.deleted && f.witness?.deleted && bw.anchorId === f.witness.anchorId ? { ...f.witness } : bw;
}

/**
 * A backlog's witness: the finding's anchor as it stands WHERE THE FINDING IS JUDGED
 * (`findingJudge`) — the default branch once landed, its change's head before. A deletion's
 * state is its absence, which the filing witness already states. Undefined when there is
 * nothing to read there; the deadline is then the only release condition.
 *
 * `unfetched` is reported SEPARATELY from an absent witness because the two look identical
 * here and are not: an anchor that has left the tree carries fine on its deadline alone,
 * while a change this clone does not have cannot be judged at all, so no release condition
 * could ever fire. Asked even for a deletion, whose witness short-circuits this — its wake
 * is "the deletion came back", read at the same unreachable head.
 */
export async function backlogWitnessFor(root: string, id: string): Promise<{ witness?: BugWitness; unfetched: boolean }> {
  const f = (await readFindings(root, {})).findings.find((x) => x.id === id);
  if (!f) return { unfetched: false };
  const anchorId = f.witness?.anchorId ?? (f.target.kind === "anchor" ? f.target.id : undefined);
  if (!anchorId) return { unfetched: false };
  const judge = await findingJudge(root, [f]);
  const unfetched = await judge.unfetched(f, anchorId);
  if (f.witness?.deleted) return { witness: { ...f.witness }, unfetched };
  return { witness: await judge.witnessAt(f, anchorId), unfetched };
}

/**
 * Why a carry is refused when its change is not here. The deadline would still fire, but
 * `until` is required precisely BECAUSE a deferral that can only ever be woken by a date
 * is the failure the backlog was built to prevent (`docs/finding-backlog.md`): every
 * deferral on record was asleep permanently and silently. Recording one whose drift
 * condition is structurally dead reproduces it.
 */
export const unfetchedCarryError = (id: string) =>
  `"${id}"'s change is not in this clone, so nothing here can read the code the carry would be about — `
  + `its drift condition could never fire and the deadline would be its only release. Fetch the change's head `
  + `(its pull request's branch, or the branch itself) and carry it then.`;

/**
 * Backlog a finding: real, not now, and it comes back.
 *
 * The verb that did not exist. A finding neither severe enough to hold a pull request
 * nor worth promoting had nowhere to go, so it stayed open on a merged pull request and
 * nothing looked at it again — 97 of them across two universes, 46 still exactly true of
 * the trunk. The workaround was minting a bug as a survival vehicle, which is how a bug
 * queue turns into noise; this is the place to put those instead, and nothing here
 * promotes anything to a bug.
 *
 * **The witness is snapshotted HERE, at grant time, and that is the whole subtlety.**
 * `f.witness` is from filing time, and carrying normally follows an investigation — so a
 * release condition keyed on the filing witness fires the moment it is granted, on code
 * that moved days ago. This one re-reads the anchor now, where the listing will judge it
 * (`backlogWitnessFor`), so drift against it means the exact code the decision was about
 * changed there.
 *
 * Principal-only, and the FOLD enforces that as well (see `finding.backlogged`). The refusal
 * here exists to produce a sentence rather than a silently dropped event.
 */
export const backlogFinding = homed(async function backlogFinding(
  root: string, pr: number | string, id: string,
  input: { until: string; reason: string; ref?: { system: string; key?: string; url?: string } },
) {
  const b = bind(root, {});
  if ("error" in b) return b;
  if (isAgentActor(b.actor)) {
    return {
      error:
        "carrying a finding is a person's decision, not an agent's — it is the cheapest way "
        + "to empty a review queue, so it is granted the way `debt` is. Ask for it instead, "
        + "and say what the release condition should be.",
    };
  }
  const guard = checkBacklogInput(input);
  if (guard) return guard;
  const until = backlogUntil(input.until);

  // The code as it stands NOW. Best-effort: a finding whose anchor has already left the
  // tree still carries fine, it just has the date as its only release condition — which
  // is strictly what an acknowledgement has, so nothing is lost by comparison.
  const found = (await readFindings(root, { pr })).findings.find((x) => x.id === id);
  if (!found) return { error: `no finding "${id}" on ${pr}` };
  const w = await backlogWitnessFor(root, id);
  if (w.unfetched) return { error: unfetchedCarryError(id) };
  const witness = w.witness;

  await backlogFindingEvent(b.cfg.path, prKey(b.cfg, pr), b.actor, id, { until, reason: input.reason.trim(), witness, ref: input.ref });
  const mz = await materializeFindings(root, b.cfg, pr);
  return { ...mz, ok: true, id, until, witnessed: !!witness };
});

/** Bring one back early — it returns to the ordinary queue. Principal-only, as backlogging is. */
export const releaseFindingBacklog = homed(async function releaseFindingBacklog(root: string, pr: number | string, id: string, reason: string) {
  const b = bind(root, {});
  if ("error" in b) return b;
  if (isAgentActor(b.actor)) return { error: "ending a carry is a person's, exactly as granting one is" };
  if (!reason?.trim()) return { error: "say why the carry is ending — it is the other half of the record" };
  await releaseBacklog(b.cfg.path, prKey(b.cfg, pr), b.actor, id, reason.trim());
  const mz = await materializeFindings(root, b.cfg, pr);
  return { ...mz, ok: true, id };
});

/**
 * Hand a finding back to an agent to look at again.
 *
 * The button is "re-evaluate", and what it asks for is a fresh judgement: read the code
 * as it is now, say whether the finding still holds, re-witness it if it has none, and
 * report. It is the answer to "I think this was fixed, but somebody should check" — which
 * had no verb, so the only ways to express it were closing the finding (asserting
 * something nobody had verified) or leaving it, which is how the backlog filled up.
 *
 * Ungated on purpose. It asks a question rather than answering one: nothing is closed,
 * nothing is asserted about the code, and the finding stays exactly where it was. A
 * person still disposes of it once the answer comes back.
 */
export const reassignFinding = homed(async function reassignFinding(
  root: string, pr: number | string, id: string,
  opts: { kind?: "investigate" | "fix" | "answer"; note?: string } = {},
) {
  const b = bind(root, {});
  if ("error" in b) return b;
  await assign(b.cfg.path, prKey(b.cfg, pr), b.actor, id, opts.kind ?? "investigate", opts.note);
  const mz = await materializeFindings(root, b.cfg, pr);
  return { ...mz, ok: true, id, assigned: opts.kind ?? "investigate" };
});

/**
 * Attach a witness to a finding filed without one — the one repair an AGENT may make.
 *
 * 19% of the measured backlog has no witness, so no drift question can be asked about it
 * by anything: it cannot be re-judged at merge, it cannot wake a carry, and it cannot be
 * shown as live or fixed. Leaving that to people means it is never done. It is evidence
 * rather than a disposition, which is why the gate is off — and the fold records
 * `witnessAttached` so a retro witness is never mistaken for one taken at filing time.
 */
export const rewitnessFinding = homed(async function rewitnessFinding(root: string, pr: number | string, id: string, opts: { anchorId?: string } = {}) {
  const b = bind(root, {});
  if ("error" in b) return b;
  const found = (await readFindings(root, { pr })).findings.find((x) => x.id === id);
  if (!found) return { error: `no finding "${id}" on ${pr}` };
  if (found.witness) {
    return { error: `${id} already has a witness — re-baselining one would silently move every drift answer that depends on it` };
  }
  // Named apart from `bind()` above, which is this module's sidecar binder.
  const bound = await checkWitnessTarget(root, id, opts.anchorId);
  if (bound) return bound;
  const anchorId = opts.anchorId ?? (found.target.kind === "anchor" ? found.target.id : undefined);
  if (!anchorId) return { error: `${id} targets a node, so say which anchor witnesses it (\`anchorId\`)` };
  const w = await witnessNow(root, anchorId);
  if (!w) return { error: `"${anchorId}" is not in this index — reindex, or name an anchor that is here` };
  await rewitness(b.cfg.path, prKey(b.cfg, pr), b.actor, id, w);
  const mz = await materializeFindings(root, b.cfg, pr);
  return { ...mz, ok: true, id, anchorId, note: "attached now, so it testifies from now on — not about the code when the finding was filed" };
});

/**
 * Decline the ask on a finding — the answer that had no verb.
 *
 * The badge and the queue entry cleared only when somebody DID the thing asked for, so
 * saying no left both standing indefinitely. `waitingOnYou` counting an item nobody is
 * waiting on is the failure mode that teaches people to stop trusting the queue.
 */
export const declineFindingAsk = homed(async function declineFindingAsk(root: string, pr: number | string, id: string, reason: string) {
  const b = bind(root);
  if ("error" in b) return b;
  if (!reason.trim()) {
    return { error: "say why you are declining — an ask declined without a reason is indistinguishable from one nobody got to, which is the state this clears" };
  }
  if (isAgentActor(b.actor)) {
    return { error: "an ask is a request to a PERSON, and declining it is theirs. If this is your own ask and you have changed your mind, ask for what you now think instead — that supersedes it." };
  }
  const f = (await cachedFindings(root, b.cfg, pr)).value.get(id);
  if (!f) return { error: `no finding ${id} on pr ${pr}` };
  if (!f.pending) return { error: `${id} has no outstanding ask to decline` };
  await declineAsk(b.cfg.path, prKey(b.cfg, pr), b.actor, id, reason);
  const mz = await materializeFindings(root, b.cfg, pr);
  return { ...mz, ok: true, id, declined: f.pending.ask };
});

export const promoteFinding = homed(async function promoteFinding(root: string, pr: number | string, id: string) {
  const b = bind(root);
  if ("error" in b) return b;
  await promote(b.cfg.path, prKey(b.cfg, pr), b.actor, id);
  const mz = await materializeFindings(root, b.cfg, pr);
  return { ...mz, ok: true, id, note: "surfaced for team-wide attention; it does not gate anyone's triage" };
});

export const requestOnFinding = homed(async function requestOnFinding(root: string, pr: number | string, id: string, ask: Ask, rationale: string) {
  const b = bind(root);
  if ("error" in b) return b;
  if (!rationale.trim()) return { error: `asking to ${ask} without saying why leaves the human nothing to act on` };
  await request(b.cfg.path, prKey(b.cfg, pr), b.actor, id, ask, rationale);
  const mz = await materializeFindings(root, b.cfg, pr);
  return { ...mz, ok: true, id, ask, note: "queued for a person to acknowledge" };
});

export const closeFinding = homed(async function closeFinding(root: string, pr: number | string, id: string, state: FindingState, reason?: string) {
  const b = bind(root);
  if ("error" in b) return b;
  const r = await setState(b.cfg.path, prKey(b.cfg, pr), b.actor, id, state, reason);
  if ("error" in r) return r;
  const mz = await materializeFindings(root, b.cfg, pr);
  // The state did not move — it was recorded as an ask, and saying `state` here would
  // tell the caller it landed. `asked` is what actually happened.
  const asked = (r as { asked?: string }).asked;
  if (asked) {
    return {
      ...mz, ok: true, id, asked,
      note: `${id} is confirmed or was filed by a person, so \`${state}\` is a person's to apply. `
        + `Recorded as a pending \`${asked}\` — it shows on the finding and in their queue; nothing else is needed from you.`,
    };
  }
  return { ...mz, ok: true, id, state };
});

/**
 * The sidecar and actor a decision op writes with — the same door every shared write uses.
 * Unlike a finding write it never creates the sidecar: decision records require one that
 * already exists (R24), because making `.codemap/sidecar/` here would turn comment-push off
 * (docs/plan-retire-local-findings.md).
 */
export function bindDecisions(root: string, via: Via = {}): Bound | { error: string } {
  const b = bind(root, via);
  if ("error" in b) return b;
  if (!existsSync(join(b.cfg.path, ".git"))) return { error: `decision records need a sidecar that exists; ${b.cfg.path} has not been set up (run \`codemap sync\` once), and a decision tool will not create one` };
  return b;
}

export const reportOnFinding = homed(async function reportOnFinding(root: string, pr: number | string, id: string, result: "fixed" | "answered" | "declined", detail: string, files?: string[]) {
  const b = bind(root);
  if ("error" in b) return b;
  if (result === "fixed") {
    const f = (await cachedFindings(root, b.cfg, pr)).value.get(id);
    if (!f) return { error: `no finding ${id} on pull request ${pr}` };
    const scope = findingScope(prKey(b.cfg, pr));
    const work = findingWork(await decisionsView(root), f, b.cfg.universe, { scope, review: prOfScope(scope) });
    if (!work.allowed) return { error: work.reason };
  }
  await recordOutcome(b.cfg.path, prKey(b.cfg, pr), b.actor, id, result, detail, files);
  const mz = await materializeFindings(root, b.cfg, pr);
  return { ...mz, ok: true, id, result, note: "reported — a person still has to close it" };
});

export const upstreamFinding = homed(async function upstreamFinding(root: string, pr: number | string, id: string, ref: { system?: string; key?: string; url?: string }) {
  const b = bind(root);
  if ("error" in b) return b;
  const missing = await mustExist(root, b, pr, id);
  if (missing) return { error: missing };
  await markUpstreamed(b.cfg.path, prKey(b.cfg, pr), b.actor, id, ref);
  const mz = await materializeFindings(root, b.cfg, pr);
  return { ...mz, ok: true, id, note: "tracked upstream; still open here until the code says otherwise" };
});

/**
 * One finding, as the data another op needs rather than as a view.
 *
 * `nodeAnchors` is the one derived thing it adds: a finding on a NODE cites no anchor of
 * its own, and what that node covers is a property of the reader's LOCAL graph. Resolved
 * here because this is where the store is, and returned separately from the target so a
 * caller cannot mistake this machine's answer for something the finding carried.
 */
export const findingRecord = homed(async function findingRecord(root: string, pr: number | string, id: string) {
  // A READ. `sharedFindings` degrades on a broken binding and serves what this store
  // holds; this reads the same data one record at a time and must not answer differently.
  const b = bind(root, {}, { reading: true });
  if ("error" in b) return b;
  const f = (await cachedFindings(root, b.cfg, pr)).value.get(id);
  if (!f) return { error: `no finding ${id} on pr ${pr}` };
  let nodeAnchors: string[] | undefined;
  if (f.target.kind === "node") {
    const nodes = await loadNodes(root);
    nodeAnchors = nodes.find((n) => n.id === f.target.id)?.anchors;
  }
  const presentationFinding = { ...f, pr: String(pr) };
  const repairs = await findingRepairPresentations(root, [presentationFinding]);
  return { ...f, nodeAnchors, repair: repairs.get(repairPresentationKey(presentationFinding)) };
});

export const findingToBug = homed(async function findingToBug(root: string, pr: number | string, id: string, bug: string) {
  const b = bind(root);
  if ("error" in b) return b;
  const missing = await mustExist(root, b, pr, id);
  if (missing) return { error: missing };
  await promoteToBug(b.cfg.path, prKey(b.cfg, pr), b.actor, id, bug);
  const mz = await materializeFindings(root, b.cfg, pr);
  return { ...mz, ok: true, id, bug };
});

/**
 * A finding this scope has never seen, refused rather than emitted.
 *
 * `markPosted` and `relocate` are bare `emit`s, and the fold drops an event whose
 * subject it does not know — so both returned `{ ok: true }` for an id that was never
 * recorded anywhere, and left a permanent orphan event in the log. Worse than the hard
 * error its sibling gives: `record_published`'s own description says `inbound_replies`
 * reads nothing else, so the silent no-op quietly guaranteed the replies would never
 * be shown.
 */
async function mustExist(root: string, b: Bound, pr: number | string, id: string): Promise<string | null> {
  const f = (await cachedFindings(root, b.cfg, pr)).value.get(id);
  return f ? null : `no finding ${id} on pull request ${pr} — the log has never seen it, so an event about it would be dropped by every reader`;
}

export const recordPublished = homed(async function recordPublished(root: string, pr: number | string, id: string, ref: { key?: string; url?: string }) {
  const b = bind(root);
  if ("error" in b) return b;
  const missing = await mustExist(root, b, pr, id);
  if (missing) return { error: missing };
  await markPosted(b.cfg.path, prKey(b.cfg, pr), b.actor, id, ref);
  const mz = await materializeFindings(root, b.cfg, pr);
  return { ...mz, ok: true, id };
});

/** A finding, flattened for a front-end: derived fields resolved, actors named. */
function view(f: SharedFinding) {
  // `partial` stands behind the finding too — it says real, with a correction.
  const confirms = f.corroboration.filter((c) => isStandingBehind(c.verdict));
  return {
    id: f.id,
    state: f.state,
    target: f.target,
    text: f.text,
    comment: f.comment,
    severity: f.severity,
    category: f.category,
    author: f.author.principal,
    authorModel: actorVia(f.author),
    createdAt: f.createdAt,
    needsAck: needsHumanAck(f),
    promoted: !!f.promotion,
    posted: f.posted?.url,
    upstream: f.upstream?.key,
    bug: f.bug,
    // Independent confirmations are the number worth ranking by: agreement from
    // the author's own agent is not a second opinion.
    confirms: confirms.length,
    independentConfirms: confirms.filter((c) => c.independent).length,
    refutes: f.corroboration.filter((c) => c.verdict === "refute").length,
    corroboration: f.corroboration.map((c) => ({ by: c.actor.principal, model: actorVia(c.actor), verdict: c.verdict, rationale: c.rationale, independent: c.independent, ref: c.ref })),
    thread: f.thread.map((c) => ({ id: c.id, by: c.actor.principal, model: actorVia(c.actor), at: c.at, body: c.body, inReplyTo: c.inReplyTo })),
    pending: f.pending ? { ask: f.pending.ask, by: f.pending.by.principal, rationale: f.pending.rationale } : undefined,
    outcome: f.outcome ? { result: f.outcome.result, detail: f.outcome.detail, by: f.outcome.by.principal, files: f.outcome.files } : undefined,
    // THE HISTORY, not just the last line. A multi-round verification overwrote itself
    // when this was one field — see `docs/finding-event-shape-audit.md`.
    outcomes: (f.outcomes ?? []).map((o) => ({ result: o.result, detail: o.detail, by: o.by.principal, at: o.at, files: o.files })),
    // Every ask and what became of it, so a finding closed on an agent's recommendation
    // still says whose recommendation it was and why.
    asks: (f.asks ?? []).map((a) => ({
      ask: a.ask, by: a.by.principal, at: a.at, rationale: a.rationale,
      settled: a.settled ? { as: a.settled.as, by: a.settled.by.principal, at: a.settled.at, state: a.settled.state, reason: a.settled.reason } : undefined,
    })),
    closedReason: f.closed?.reason,
    closedGranting: f.closed?.grantedAsk
      ? { ask: f.closed.grantedAsk.ask, by: f.closed.grantedAsk.by.principal, rationale: f.closed.grantedAsk.rationale }
      : undefined,
    // ALWAYS present, defaulting to `outstanding`. Absent-means-outstanding is the same
    // fact, and a field that appears only once somebody has acted is one a reader learns
    // to stop looking for.
    // Whether the TEAM has this one. A local row and a published one looked identical on
    // the shared page, so a finding nobody else can see read exactly like one everybody
    // could — and on PR 264 every row was local. Not a filter: the page lists both on
    // purpose (one canonical table), it just has to say which is which.
    published: !!f.origin,
    // Deferred with a deadline, and shown on the REVIEW surface as well as the backlog:
    // a finding somebody already decided about must not read as one nobody has touched,
    // or the next reviewer disposes of it again from scratch.
    backlogged: f.backlogged
      ? { until: f.backlogged.until, reason: f.backlogged.reason, by: f.backlogged.by.principal, ref: f.backlogged.ref?.key }
      : undefined,
    assignment: f.assignment ? { kind: f.assignment.kind, by: f.assignment.by.principal, at: f.assignment.at, note: f.assignment.note } : undefined,
    remediation: f.remediation?.state ?? "outstanding",
    // "real, but not at the severity it was filed at" — the old store's `rerated`
    // disposition, derived rather than stored so it cannot disagree with `revisions`.
    ...(reratedFrom(f) ? { reratedFrom: reratedFrom(f) } : {}),
    remediatedAt: f.remediation ? { by: f.remediation.by.principal, at: f.remediation.at, detail: f.remediation.detail, ref: f.remediation.ref } : undefined,
    closed: f.closed ? { by: f.closed.by.principal, reason: f.closed.reason } : undefined,
    relocation: f.relocation
      ? { kind: f.relocation.kind, to: f.relocation.to, by: f.relocation.by.principal, model: actorVia(f.relocation.by), rationale: f.relocation.rationale, applied: !!f.relocation.applied }
      : undefined,
  };
}

/**
 * Record where a finding's target went.
 *
 * Without `apply` this is a proposal and lands in the ack queue; an agent may only
 * propose. Re-pointing a finding at the wrong symbol is the false-provenance
 * failure `witness`/`sourceRef` exist to prevent, so applying one is a person's act.
 */
export const relocateFinding = homed(async function relocateFinding(
  root: string, pr: number | string, id: string,
  kind: "moved" | "gone", rationale: string, opts: { to?: string; apply?: boolean } = {},
) {
  const b = bind(root);
  if ("error" in b) return b;
  if (!rationale.trim()) return { error: `saying a target ${kind === "moved" ? "moved" : "is gone"} without saying why leaves nothing to check` };
  if (kind === "moved" && !opts.to?.trim()) return { error: "say WHICH anchor it moved to — \"it moved\" is not actionable" };
  if (opts.apply && isAgentActor(b.actor)) {
    return { error: "an agent may propose a relocation, not apply one — a mis-targeted finding is worse than an untriaged one" };
  }
  // An applied relocation is the ONE place a foreign anchor id gets written INTO
  // shared state: `f.target.id` becomes whatever the proposer's machine minted, and
  // ids are derived from the parse, so their `a_X` and ours can name different
  // symbols. Everything else in this design reads such an id and says "cannot tell";
  // here that is not enough, because the write outlives the reader. So the applier
  // checks it against their own index before it becomes the target.
  // See docs/anchor-id-provenance.md §4.
  // ANCHOR targets only. A finding may target a node (`{kind: "node"}`), whose ids
  // are minted locally and are not derived from the parse at all — gating those on
  // the anchor index would refuse a legitimate node-to-node relocation, with a
  // message about anchors that would not even be true.
  const targetKind = opts.apply && kind === "moved" && opts.to
    ? (await cachedFindings(root, b.cfg, pr)).value.get(id)?.target.kind
    : undefined;
  if (targetKind === "anchor" && opts.to) {
    // ONE id, one indexed lookup. This read the entire anchor store to answer a
    // membership question — the shape that produced the last performance cliff.
    const here = await liveHashes(root, [opts.to]);
    if (!here.has(opts.to)) {
      return {
        error: `${opts.to.slice(0, 12)} is not an anchor in this checkout, so applying it would point the finding at nothing. `
          + `Either the symbol is on another branch — index it and try again — or the proposal came from a build whose anchor ids are derived differently, `
          + `in which case re-target it by symbol here rather than by their id.`,
      };
    }
  }
  const gone = await mustExist(root, b, pr, id);
  if (gone) return { error: gone };
  await relocate(b.cfg.path, prKey(b.cfg, pr), b.actor, id, kind, rationale, opts);
  const mz = await materializeFindings(root, b.cfg, pr);
  return { ...mz, ok: true, id, kind, ...(opts.apply ? { applied: true } : { note: "queued for a person to apply" }) };
});

/**
 * Rewrite a finding's substance, keeping what it used to say.
 *
 * Both refusals below are the fold's rules stated at the write path, for the reason
 * `setState` gives: the fold would DROP the event either way, and a silent no-op is a
 * worse answer than an error. An agent revising a finding somebody stood behind used
 * to be accepted here, appended, synced — and then ignored by every reader.
 */
export const reviseFinding = homed(async function reviseFinding(
  root: string, pr: number | string, id: string, now: Record<string, unknown>,
  opts: { allowPostEdit?: boolean } = {},
) {
  const b = bind(root);
  if ("error" in b) return b;
  const f = (await cachedFindings(root, b.cfg, pr)).value.get(id);
  if (!f) return { error: `no finding ${id} on pr ${pr}` };
  // WHAT it says is always an agent's to improve; what it is WORTH is not. `mayRevise`
  // is now unconditional (the description is the text that gets published, and leaving a
  // wrong one standing under a correction is worse for the reader than replacing it —
  // `revisions` keeps the old wording either way). Severity is the one field where
  // "somebody stood behind this number" is the entire content, so it keeps the gate,
  // and it keeps it under the same condition as burying the finding.
  // CONFIRMATION only, and not authorship. Supplying a severity to a person's raw
  // one-liner is the write-up an agent exists for — it is re-rating a number somebody
  // has since stood behind that is theirs. (Burying the finding is the stricter act and
  // keeps the wider gate; see `agentClosureNeedsAck`.)
  const confirmed = f.corroboration.some((c) => isStandingBehind(c.verdict));
  if ("severity" in now && isAgentActor(b.actor) && confirmed && f.severity !== now.severity) {
    return {
      error: `${id}'s severity is ${f.severity ?? "unset"} and somebody has confirmed the finding, so re-rating it is theirs. `
        + "Everything else — the description, the comment, the category, the line — you may rewrite right now; "
        + "send this revision without `severity`, and say what you found with `comment`.",
    };
  }
  if (f.posted && !opts.allowPostEdit) {
    return {
      error: `${id} is already on PR ${pr}${f.posted.url ? ` (${f.posted.url})` : ""}. `
        + "Revising it here would diverge from the copy the submitter is acting on — reply on the pull request instead, "
        + "or pass allowPostEdit to change the map anyway (which does NOT edit the posted comment).",
    };
  }
  // `was` from the read the checks above judged, not a fresh one.
  await revise(b.cfg.path, prKey(b.cfg, pr), b.actor, id, now, wasOf(f, now));
  const mz = await materializeFindings(root, b.cfg, pr);
  return { ...mz, ok: true, id, changed: Object.keys(now) };
});

/**
 * A PR's findings, through the materialized cache.
 *
 * The sidecar's log stays authoritative; this is the projection of it. Reads that
 * miss re-fold and store; reads that hit answer from rows. The sidecar PATH is the
 * identity half of the cache key, so pointing a universe at a different sidecar
 * cannot reuse rows folded from the first one.
 *
 * Write paths inside `shared-findings.ts` still fold the log directly, and should:
 * they need the freshest state at the moment they append, not a projection of it.
 */
/**
 * The identity half of the cache key: the sidecar as the filesystem resolves it.
 *
 * `resolveSidecar` normalizes and absolutizes but does not follow symlinks, so a
 * stable pointer retargeted at a different sidecar keeps one lexical path — and
 * with matching shard stats the first sidecar's rows would be served for the
 * second's log indefinitely. `realpath` is what makes "cannot reuse rows" true.
 */
// Moved to `sidecar-config.ts` so `triage-publish.ts` can share the exact string —
// see the note there. Re-exported: it was module-private and several call sites below
// read better with the short name.

/**
 * What a surface says about the scope it just answered from.
 *
 * Present only when the answer is NOT authoritative, so an ordinary read keeps the
 * shape it had — a `scope: {status: "complete"}` on every response for every team
 * is noise, and noise is what a warning has to outrank. A blocked scope still
 * returns its rows: see `readScopeChecked` and PROPOSAL-provenance.md §7.
 */
const nonAuthoritative = (s: ScopeStatus): { status: "blocked"; diagnostic?: ScopeDiagnostic } | undefined =>
  s.status === "blocked" ? { status: "blocked", diagnostic: s.diagnostic } : undefined;

const cachedFindings = (root: string, cfg: { path: string; universe: string }, pr: number | string) =>
  readCached(root, cfg.path, findingScope(prKey(cfg, pr)), sidecarIdentity(cfg), foldFindings, findingsProjection);

/**
 * Record that pull request `pr` was opened from `branch`, so the branch's findings show
 * under it. Idempotent. Without a sidecar the link stays on this machine.
 */
export async function linkReviewOp(root: string, pr: number | string, branch: string, via: Via = {}) {
  const key = String(pr).trim().replace(/^#/, "");
  if (!/^\d+$/.test(key)) return { error: `"${pr}" is not a pull request number` };
  const n = normalizeBranch(root, String(branch ?? ""));
  if ("error" in n) return n;
  const name = n.name;
  // With a sidecar, a link only this machine holds is not "already" there: it is published.
  if (linkedBranches(root, key, { published: !!resolveSidecar(root) }).includes(name)) return { ok: true, pr: key, branch: name, already: true };
  if (!resolveSidecar(root)) {
    writeLocalLink(root, key, name);
    return { ok: true, pr: key, branch: name, shared: false, note: "no sidecar configured, so the link stays on this machine" };
  }
  const b = bind(root, via);
  if ("error" in b) return b;
  await ensureSidecar(b.cfg.path, b.actor);
  await linkReview(b.cfg.path, b.cfg.universe, b.actor, key, name);
  const mz = await materializeAfter(root, b.cfg, reviewScope(b.cfg.universe), foldReviews, reviewsProjection);
  return { ...mz, ok: true, pr: key, branch: name };
}

/**
 * Fold `scope` after an append to it. The event is durable whatever happens here, so a failure
 * is a warning on an `ok`, never a throw — `materializeFindings`' rule, for the writes that
 * called `ensureMaterialized` bare. A new write site uses this, not the bare call.
 */
async function materializeAfter<T>(
  root: string, cfg: SidecarConfig, scope: string, fold: (events: LogEvent[]) => T, proj: Projection<T>,
): Promise<Record<string, never> | { materialized: false; warning: string }> {
  try {
    await ensureMaterialized(root, cfg.path, scope, sidecarIdentity(cfg), fold, proj);
    return {};
  } catch (e: any) {
    return {
      materialized: false,
      warning: `the event is in the log, but this store could not materialize ${scope}: `
        + `${e?.message ?? String(e)} — it will not appear in local reads until the next sync`,
    };
  }
}

/**
 * A review mark's target in its one spelling, for the write and every read: a pull request
 * number without leading zeros, or `branch:<name>` through `normalizeBranch` (so `origin/x`
 * and `refs/heads/x` are `x`). `named` is an `origin/` spelling that was stripped, which
 * `branchHead` needs to resolve origin's copy. A topic is refused: it is walked and signed, not marked.
 */
function reviewTargetKey(root: string, input: number | string): { key: string; named?: string } | { error: string } {
  const s = String(input ?? "").trim().replace(/^#/, "");
  const raw = branchOf(s);
  if (raw !== null) {
    const n = normalizeBranch(root, raw);
    if ("error" in n) return n;
    // Only when the stripping happened, as `report_defect` does: a local branch literally
    // named `origin/x` normalizes to itself and has no `refs/remotes/origin/origin/x`.
    const given = raw.trim().replace(/^refs\/heads\//, "");
    return { key: branchKey(n.name), ...(given !== n.name && ORIGIN_SPELLING.test(given) ? { named: given } : {}) };
  }
  if (isTopicKey(s)) return { error: "a review topic is walked and signed, not marked — mark a pull request or a branch" };
  if (/^\d+$/.test(s)) {
    const k = s.replace(/^0+(?=\d)/, "");
    return k === "0" ? { error: `"${input}" is not a pull request number` } : { key: k };
  }
  try { normalizeFindingKey(s); } catch (e) { return { error: (e as Error).message }; }
  return { error: `"${input}" is not a pull request number or a branch` };
}

/**
 * Record that a review ran on a pull request or branch, findings or not (plan
 * 2026-11-24-pr-review-requests §2). The actor is resolved by the surface (`resolveActor`), so
 * MCP records an agent and the web a person; the finding count is the target's OPEN findings
 * now, counted here so a caller cannot assert it.
 *
 * `headSha` defaults to the head this process last showed for the pull request
 * (`prHeadForFinding`), else what resolving it says — the code that was reviewed, not a head
 * pushed while the review ran. A short sha is expanded locally; one that cannot be is refused,
 * since an abbreviation never equals a head and the mark would read stale for ever.
 */
export async function markReviewRan(root: string, target: number | string, opts: { headSha?: string } & Via = {}) {
  const t = reviewTargetKey(root, target);
  if ("error" in t) return t;
  const { key } = t;
  // Before resolving the head, which for a pull request can fetch and snapshot.
  if (!resolveSidecar(root)) return { error: NO_SIDECAR };
  const b = bind(root, opts);
  if ("error" in b) return b;
  const branch = branchOf(key);
  let head: string | null;
  if (opts.headSha?.trim()) {
    const given = opts.headSha.trim().toLowerCase();
    const notACommit = { error: `"${opts.headSha}" is not a commit this clone has — pass the full sha that was reviewed` };
    // A sha, never a ref: `main` would record whatever main is now. And a short one must
    // expand to itself — `revParse` prefers a branch NAMED like a sha over the sha.
    if (!/^[0-9a-f]{7,64}$/.test(given)) return notACommit;
    head = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(given) ? given : revParse(root, given);
    if (!head?.startsWith(given)) return notACommit;
  } else if (branch !== null) {
    head = branchHead(root, branch, t.named);
    if (!head) return { error: `branch "${t.named ?? branch}" is not in this clone — pass headSha` };
  } else {
    const r = await prHeadForFinding(root, key);
    if ("error" in r) return { error: `${r.error} — pass headSha` };
    head = r.sha;
  }
  // Undisposed, as the backlog counts it: a finding filed as a bug has left (`:findingBacklog`).
  const findings = (await readFindings(root, { pr: key })).findings.filter((f) => !isClosed(f.state) && !f.bug).length;
  await ensureSidecar(b.cfg.path, b.actor);
  await markReview(b.cfg.path, b.cfg.universe, b.actor, key, head, findings);
  const mz = await materializeAfter(root, b.cfg, reviewScope(b.cfg.universe), foldReviews, reviewsProjection);
  return { ...mz, ok: true, target: key, headSha: head, findings, agent: !!b.actor.via };
}

/** A mark as a surface shows it: who, agent or person, and stale against `head` (null = unknown). */
export interface ShownMark {
  target: string; headSha: string; findings: number; by: string; agent: boolean; model?: string; at: string;
  stale: boolean | null;
}
const shown = (m: ReviewMark, head: string | null | undefined): ShownMark => ({
  target: m.target, headSha: m.headSha, findings: m.findings, by: m.actor.principal, agent: !!m.actor.via,
  ...(m.actor.via?.model ? { model: m.actor.via.model } : {}), at: m.at, stale: markStale(m, head),
});

/**
 * Every mark on the record. `readCached`, like every other shared read: it folds a session's
 * staged acts on top of the log, so a mark you just made shows before it syncs.
 */
async function allMarks(root: string): Promise<{ marks: ReviewMark[] } & ScopeStatus> {
  const cfg = resolveSidecar(root);
  // No sidecar is not a blocked one: a mark cannot exist without one.
  if (!cfg) return { marks: [], status: "complete" };
  const { value, ...status } = await readCached(root, cfg.path, reviewScope(cfg.universe), sidecarIdentity(cfg), foldReviews, reviewsProjection);
  return { marks: value.marks, ...status };
}

/**
 * Each reviewer's latest mark on pull request `pr`, its own and those on the branches it was
 * opened from (`review_link`), so a review run before the pull request existed shows on it.
 */
function marksOn(root: string, marks: ReviewMark[], pr: number | string): ReviewMark[] {
  const key = String(pr);
  const targets = new Set([key, ...linkedBranches(root, key).map(branchKey)]);
  const latest = new Map<string, ReviewMark>();
  for (const m of marks) {
    if (!targets.has(m.target)) continue;
    const k = reviewerKey(m.actor);
    // Fold order is log order, so the last one standing is the latest — across the pull
    // request and its branch alike.
    latest.delete(k);
    latest.set(k, m);
  }
  return [...latest.values()];
}

/** Every mark on the record, keyed by target, for one read across a list (the hub). */
function reviewMarksByTarget(all: ReviewMark[]): Map<string, ReviewMark[]> {
  const out = new Map<string, ReviewMark[]>();
  for (const m of all) {
    const list = out.get(m.target);
    if (list) list.push(m); else out.set(m.target, [m]);
  }
  return out;
}

/**
 * The PR page's read: each reviewer's mark on `pr`, stale against the head now. `head` is the
 * caller's when it has one (the page's own pull request); otherwise a lookup (`lookup`, `gh`
 * outside tests; up to a minute old), else unknown. A branch has no head to ask for, so its
 * marks read unknown.
 */
export async function prReviewMarks(
  root: string, pr: number | string, opts: { head?: string | null; lookup?: PrLookup } = {},
): Promise<{ marks: ShownMark[]; head: string | null; scope?: ReturnType<typeof nonAuthoritative> } | { error: string }> {
  const t = reviewTargetKey(root, pr);
  if ("error" in t) return t;
  // `null` is an answer (the caller asked and nobody knew); only `undefined` means "go and ask".
  const head = opts.head !== undefined ? opts.head : currentPrHead(root, t.key, opts.lookup);
  const { marks, ...status } = await allMarks(root);
  return { marks: marksOn(root, marks, t.key).map((m) => shown(m, head)), head, scope: nonAuthoritative(status) };
}

/**
 * A pull request's head per GitHub, or null. It comes through `fetchPrMeta`'s cache, so it can
 * be up to `META_TTL_MS` (60 s) behind a push, and a mark reads "current" for that long: accepted
 * (owner, 2026-11-24-pr-review-requests-r2). Never the fetched `origin/pr/N`, which can be behind
 * by any amount.
 */
function currentPrHead(root: string, pr: string, lookup?: PrLookup): string | null {
  const slug = originSlug(root);
  if (!slug || !/^\d+$/.test(pr)) return null;
  const meta = lookupPrMeta({ ...slug, number: Number(pr) }, lookup);
  return "error" in meta ? null : meta.headSha;
}

/** Marks for a page of pull requests whose heads the caller already holds (the inbox). One read. */
export async function marksForPrs(root: string, prs: { number: number; headSha: string }[]) {
  const byPr: Record<string, ShownMark[]> = {};
  const { marks: all, ...status } = await allMarks(root);
  for (const p of all.length ? prs : []) {
    const marks = marksOn(root, all, p.number);
    if (marks.length) byPr[String(p.number)] = marks.map((m) => shown(m, p.headSha));
  }
  return { byPr, scope: nonAuthoritative(status) };
}

// --- links between pull requests (plan 2026-11-24-pr-review-requests §3) -----------------

/** `owner/repo#N` from a number (read against this universe's GitHub origin), `owner/repo#N`, or a URL. */
function resolvePrId(root: string, input: unknown): string | { error: string } {
  const slug = originSlug(root);
  const ref = parsePrRef(String(input ?? "").trim(), slug ?? undefined);
  // The door's own test, so anything it would refuse is an answer here rather than a throw.
  const id = ref ? prId(ref.owner, ref.repo, ref.number) : null;
  if (isPrId(id)) return id;
  return { error: slug
    ? `"${input}" is not a pull request — pass a number, owner/repo#N, or its GitHub URL`
    : `"${input}" is not owner/repo#N, and this universe has no GitHub origin to read a bare number against` };
}

async function readPrLinksCached(root: string, cfg: SidecarConfig): Promise<{ links: PrLink[] } & ScopeStatus> {
  const { value, ...status } = await readCached(root, cfg.path, PR_LINKS_SCOPE, sidecarIdentity(cfg), foldPrLinks, prLinksProjection);
  return { links: value, ...status };
}

/**
 * Link two pull requests that ship together, optionally saying which must merge first
 * (`needs`: one of the two, or `"together"` to clear a direction). One workspace record, read
 * from either side. Display only. With `needs` omitted an existing link keeps its direction
 * (the fold's rule, `shared-pr-links.ts`), so re-linking writes nothing; so does re-linking
 * with the direction it already has.
 *
 * `already` here, and `unlinkPrs`' "not linked", are decided from this clone's copy before the
 * write reaches the remote. After a teammate's unlink this clone has not pulled, a re-link
 * answers `already` and writes nothing, saying nothing more; an unlink of a link not yet pulled
 * is refused, and its author is told. Accepted, because links are display only (owner,
 * 2026-11-24-pr-review-requests-r2).
 */
export async function linkPrs(root: string, x: string, y: string, opts: { needs?: string } & Via = {}) {
  const a = resolvePrId(root, x), b = resolvePrId(root, y);
  if (typeof a !== "string") return a;
  if (typeof b !== "string") return b;
  if (a === b) return { error: `${a} cannot be linked to itself` };
  const asked = opts.needs?.trim();
  let needsFirst: string | undefined;
  if (asked && asked !== "together") {
    const n = resolvePrId(root, asked);
    if (typeof n !== "string") return n;
    if (n !== a && n !== b) return { error: `\`needs\` names the one of the two that must merge first — ${n} is neither ${a} nor ${b}` };
    needsFirst = n;
  }
  const pair = normalizePair(a, b, needsFirst);
  const binding = bind(root, opts);
  if ("error" in binding) return binding;
  await ensureSidecar(binding.cfg.path, binding.actor);
  const now = (await readPrLinksCached(root, binding.cfg)).links.find((l) => l.a === pair.a && l.b === pair.b);
  if (now && (!asked || now.needs === pair.needs)) {
    return { ok: true, a: pair.a, b: pair.b, needsFirst: now.needs ? now[now.needs] : null, already: true };
  }
  await linkPrsEvent(binding.cfg.path, binding.actor, { ...pair, ...(asked === "together" ? { needs: "together" as const } : {}) });
  const mz = await materializeAfter(root, binding.cfg, PR_LINKS_SCOPE, foldPrLinks, prLinksProjection);
  // Omitted keeps a direction this clone may not have seen until the write replayed on the tip.
  let first = needsFirst ?? null;
  if (!asked && !("materialized" in mz)) {
    const l = (await readPrLinksCached(root, binding.cfg)).links.find((x) => x.a === pair.a && x.b === pair.b);
    first = l?.needs ? l[l.needs] : null;
  }
  return { ...mz, ok: true, a: pair.a, b: pair.b, needsFirst: first };
}

/** Undo a link. An agent may too: a display-only link carries no authority (plan §3, L8). */
export async function unlinkPrs(root: string, x: string, y: string, opts: Via = {}) {
  const a = resolvePrId(root, x), b = resolvePrId(root, y);
  if (typeof a !== "string") return a;
  if (typeof b !== "string") return b;
  const pair = normalizePair(a, b);
  const binding = bind(root, opts);
  if ("error" in binding) return binding;
  if (!(await readPrLinksCached(root, binding.cfg)).links.some((l) => l.a === pair.a && l.b === pair.b)) return { error: `${pair.a} and ${pair.b} are not linked` };
  const ev = await unlinkPrsEvent(binding.cfg.path, binding.actor, pair);
  if ("error" in ev) return ev;
  const mz = await materializeAfter(root, binding.cfg, PR_LINKS_SCOPE, foldPrLinks, prLinksProjection);
  return { ...mz, ok: true, a: pair.a, b: pair.b, unlinked: true };
}

/** A number cannot reach `prReviewMarks`' error arm; this says so once rather than casting. */
const marksIn = (r: Awaited<ReturnType<typeof prReviewMarks>>) => ("error" in r ? { marks: [], scope: undefined } : r);

/**
 * The pull requests linked to `pr`, each with its title and state (or `unresolved` when `gh`
 * cannot look it up — the link is still shown), which must merge first, and its review marks
 * when its repository is a universe in this workspace (`universes`); otherwise it says it
 * cannot know. `lookup` is `gh` outside tests; a failed one is cached (`lookupPrMeta`).
 */
export async function prLinks(root: string, pr: string, opts: { universes?: { id: string; path: string }[]; lookup?: PrLookup } = {}) {
  const self = resolvePrId(root, pr);
  if (typeof self !== "string") return self;
  const cfg = resolveSidecar(root);
  if (!cfg) return { pr: self, links: [], shared: false as const };
  const links = [];
  const { links: all, ...status } = await readPrLinksCached(root, cfg);
  for (const l of all) {
    if (l.a !== self && l.b !== self) continue;
    const partner = l.a === self ? l.b : l.a;
    const [repoPart, num] = partner.split("#") as [string, string];
    const [owner, repo] = repoPart.split("/") as [string, string];
    const meta = lookupPrMeta({ owner, repo, number: Number(num) }, opts.lookup);
    const found = "error" in meta ? null : meta;
    const sibling = (opts.universes ?? []).find((u) => {
      const s = originSlug(u.path);
      return !!s && prId(s.owner, s.repo, Number(num)) === partner;
    });
    const theirs = sibling ? marksIn(await prReviewMarks(sibling.path, Number(num), { head: found?.headSha ?? null })) : null;
    links.push({
      pr: partner, number: Number(num),
      /** "together", or which side must merge first. */
      order: !l.needs ? "together" as const : l[l.needs] === partner ? "partner-first" as const : "this-first" as const,
      universe: sibling?.id ?? null,
      unresolved: !found,
      title: found?.title ?? null, state: found?.state ?? null, draft: found?.draft ?? false, url: found?.url ?? null,
      lookupError: found ? null : (meta as { error: string }).error,
      marks: theirs?.marks ?? null,
      marksScope: theirs?.scope,
      marksNote: sibling ? null : "review status unknown: not in this workspace",
      by: l.by.principal, agent: !!l.by.via, at: l.at,
    });
  }
  return { pr: self, links, shared: true as const, scope: nonAuthoritative(status) };
}

/**
 * Link a pull request to its head branch when `gh` has said which branch that is. Only a
 * same-repository head: a fork's branch is somebody else's code under the same name.
 * Called wherever a pull request is resolved (`prContext`), so reads reach it too.
 *
 * A write, so it takes the universe lock — briefly, and only if nobody else holds it
 * (owner, triage 2026-09-19-branch-review-round Q4): a busy lock skips the link and the
 * next read records it. Inside an operation that already holds it, it writes directly,
 * because the lock is not reentrant.
 */
export async function observePrBranch(root: string, meta: { number: number; headRef?: string; source?: string; crossRepo?: boolean }) {
  if (meta.source !== "gh" || meta.crossRepo !== false || !meta.headRef) return null;
  // The common case is a link already recorded; answering it needs no lock.
  const n = normalizeBranch(root, meta.headRef);
  if ("name" in n && linkedBranches(root, meta.number, { published: !!resolveSidecar(root) }).includes(n.name)) return null;
  const link = () => linkReviewOp(root, meta.number, meta.headRef!);
  if (holdsLock(root)) return link().catch(() => null);
  return withLock(root, link, { timeoutMs: 0 }).catch(() => null);
}

/**
 * Fold a pull request's own findings scope. Its linked branches' findings join the read
 * through `review_link` (see `readFindings`), and their scopes are folded by sync and by
 * the write that filed them — never here: a read that folds a scope sync has not seen is
 * the COMPLETENESS violation, and a linked branch with no findings has no scope at all.
 */
const ensurePrFindings = (root: string, cfg: SidecarConfig, pr: number | string) =>
  ensureMaterialized(root, cfg.path, findingScope(prKey(cfg, pr)), sidecarIdentity(cfg), foldFindings, findingsProjection);

/**
 * Fold this pull request's findings scope into rows, now.
 *
 * WRITE-THROUGH — the rule `docs/sidecar-architecture.md` lists among the consequences
 * that are decided, not open: a shared write appends its event and then materializes
 * that scope, so the row is there and the caller never observes the log. Findings were
 * the one entity kind that skipped it. All twelve write ops appended and returned, so
 * the tool that had just filed a finding read back nothing until something else
 * happened to fold, and the comment in `bugs-publish.ts` claiming otherwise was stale.
 *
 * Failure here is NOT failure of the write: the event is appended and durable, and a
 * later fold still picks it up. So it is never thrown past the caller — a write that
 * succeeded must not be reported as failed.
 *
 * But it is not silent either, and the earlier version's "the next read folds it" was
 * wrong as well as quiet: the canonical readers in `store.ts` query SQLite directly and
 * never fold, so a failed materialization leaves the finding out of every one of them
 * until a sync. Reported, so disk-full, a schema mismatch and a constraint violation do
 * not all present as success.
 */
async function materializeFindings(
  root: string, cfg: { path: string; universe: string }, pr: number | string,
): Promise<Record<string, never> | { materialized: false; warning: string }> {
  try {
    await cachedFindings(root, cfg, pr);
    return {};
  } catch (e: any) {
    return {
      materialized: false,
      warning: `the event is in the log, but this store could not materialize pr ${pr}: `
        + `${e?.message ?? String(e)} — it will not appear in local reads until the next sync`,
    };
  }
}

/** A universe's shared docs, through the cache. Same shape as findings above. */
const cachedDocs = (root: string, cfg: { path: string; universe: string }) =>
  readCached(root, cfg.path, docScope(cfg.universe), sidecarIdentity(cfg), foldDocs, docsProjection);

/**
 * One target's notes, through the cache.
 *
 * Notes shard by target into 256 buckets, so this folds ONE bucket and filters —
 * which is what `notesForTarget` does, with the fold now cached per bucket.
 */
const cachedNotes = async (root: string, cfg: { path: string; universe: string }, targetId: string) => {
  const { value, ...status } = await readCached(root, cfg.path, noteScope(cfg.universe, bucketFor(targetId)), sidecarIdentity(cfg), foldNotes, notesProjection);
  return { notes: [...value.values()].filter((n) => n.target.id === targetId), ...status };
};

/**
 * Every finding on a pull request — this machine's and the team's, in one list.
 *
 * Reads the canonical TABLE, not the fold. That is the point of the table, and it is
 * what makes a local finding visible: one filed with no sidecar configured, or moved in
 * by `migrateLocalFindings`, is a row with a null `origin` and no event behind it, so a
 * reader that folded the log saw nothing. `ensureMaterialized` still folds when the
 * shards have moved — the log stays authoritative, this is its projection.
 *
 * No sidecar is no longer an error. A store that never joined a team still has its own
 * findings, and refusing to list them was the shared/local split showing through a
 * surface that should not know about it.
 */
/**
 * The heavy half of a finding row, dropped for a triage listing.
 *
 * `view` returns 27 fields including the investigation `text`, the whole thread, every
 * corroboration and now every outcome and ask — 342,526 characters over 25 findings on
 * one real pull request, which spills to a file and turns "what is still open" into a
 * three-step detour (`docs/mcp-complaints.md` § workflow-issues §5).
 *
 * SUBTRACTED from the full row rather than built as its own shape: one declared type
 * means the web, which reads `f.thread` and `f.corroboration`, keeps typechecking
 * against the same `ApiMap` entry — and a field that stops being returned still fails
 * at the page that reads it, which is the whole point of that map. JSON drops
 * `undefined`, so the payload shrinks by the same amount either way.
 */
const HEAVY = ["text", "thread", "corroboration", "outcomes", "outcome", "asks", "closedGranting",
  "author", "authorModel", "createdAt", "posted", "upstream", "bug", "confirms", "independentConfirms",
  "refutes", "needsAck", "promoted", "settled", "ask", "closedReason", "target",
  // Measured, not guessed: these two carry the verification prose an agent writes when
  // it records a remediation or a close, and they were 36,798 of the 46,819 characters a
  // "terse" listing still cost. The STATE of each is kept (`remediation`, `state`); the
  // paragraph explaining it is what `finding` is for.
  "remediatedAt", "closed", "relocation"] as const;

export async function sharedFindings(
  root: string, pr: number | string,
  opts: { queue?: boolean; tier?: FindingTier; remediation?: Remediation; rerated?: boolean; terse?: boolean; limit?: number; offset?: number } = {},
) {
  const cfg = resolveSidecar(root);
  let scope: { status?: string; diagnostic?: ScopeDiagnostic } = { status: "complete" };
  let behind: string[] = [];
  if (cfg) {
    const { fresh, folded, ...st } = await ensurePrFindings(root, cfg, pr);
    void fresh; void folded;
    scope = st;
    // The rows include the linked branches' findings, which this read does not fold
    // (`ensurePrFindings`) — so it must not report `complete` over a branch scope that is
    // blocked or behind its log. Worst status wins; blocked outranks behind.
    if (!isBranchKey(String(pr)) && !isTopicKey(String(pr))) {
      for (const branch of linkedBranches(root, pr)) {
        const s = await scopeCurrency(root, cfg.path, findingScope(prKey(cfg, branchKey(branch))), sidecarIdentity(cfg));
        if (s.status === "blocked" && scope.status !== "blocked") scope = s;
        if (s.status === "behind") behind.push(branch);
      }
    }
  }
  const all = (await readFindings(root, { pr })).findings;
  const places = await classifyCitations(root, [...new Set(all.filter((f) => f.target.kind === "anchor").map((f) => f.target.id))]);
  // Reading order, not filing order — see `findingTier`. Applied to the queue too:
  // the queue is a narrower list of the same question, so it wants the same answer at
  // the top. `sort` mutates, so it is the already-copied array being ordered.
  let chosen = (opts.queue ? ackQueue(all) : [...all]).sort(byReadingOrder);
  if (opts.tier) chosen = chosen.filter((f) => findingTier(f) === opts.tier);
  if (opts.remediation) chosen = chosen.filter((f) => (f.remediation?.state ?? "outstanding") === opts.remediation);
  // "what did triage change its mind about" — a real question that needed reading every
  // revision list before this.
  if (opts.rerated) chosen = chosen.filter((f) => !!reratedFrom(f));
  const place = (f: SharedFinding) => places.get(f.target.id) ?? { state: "unknown" as const };
  // Marked, never dropped: this is a catalogue, and `queue` waits on a PERSON, who is exactly
  // who should see a finding their ruling holds (owner, B5.2 + H7.13).
  const holds = await decisionsView(root);
  const universe = universeKey(root);
  const offset = Math.max(0, Math.floor(opts.offset ?? 0));
  const limit = opts.limit !== undefined ? Math.max(1, Math.floor(opts.limit)) : undefined;
  const rows = limit === undefined ? chosen.slice(offset) : chosen.slice(offset, offset + limit);
  const page = { rows, offset, remaining: chosen.length - offset - rows.length, truncated: offset > 0 || rows.length < chosen.length };
  // The shape of the list, always — the queue answers "what is waiting on a person",
  // and an UNTRIAGED finding is waiting on nobody by that definition, so the most
  // ordinary triage question ("what has nobody looked at?") had no surface at all and
  // was answered by reading every finding and filtering by eye. Counting the tiers here
  // costs nothing and makes `tier` discoverable from the answer that motivates it.
  const tiers: Record<FindingTier, number> = { confirmed: 0, unconfirmed: 0, doubted: 0, settled: 0 };
  for (const f of all) tiers[findingTier(f)]++;
  // THE RATCHET, reported rather than enforced by refusal. With a sidecar configured,
  // findings the team cannot see are the split state every store-half bug came out of —
  // and the surface that would hide it is precisely this one, which lists both kinds and
  // used to render them identically. Refusing the read instead would put the fix behind
  // the surface that reports the problem.
  const unmigrated = cfg ? all.filter((f) => !f.origin) : [];
  const repairs = await findingRepairPresentations(root, page.rows);
  return {
    scope: nonAuthoritative(scope as ScopeStatus) ?? (behind.length
      ? {
        status: "behind" as const,
        diagnostic: {
          reason: "behind" as const,
          detail: `linked branch ${behind.join(", ")} has changes this map has not folded — sync, then re-read`,
          evidence: behind,
        },
      }
      : undefined),
    universe: cfg?.universe ?? null,
    pr,
    ...(unmigrated.length
      ? {
        splitStore: {
          local: unmigrated.length,
          note: "these are on this map only — the team cannot see them. `codemap unify-findings` publishes them, ids and history preserved.",
        },
      }
      : {}),
    total: all.length,
    waitingOnYou: ackQueue(all).length,
    tiers,
    // PAGED, and the page is described. A caller that got 20 of 50 and is not told so
    // reports "20 open findings", which is the shape of wrongness this whole surface
    // keeps producing — a partial answer read as a total.
    ...(page.truncated
      ? { shown: page.rows.length, offset: page.offset, more: page.remaining, nextOffset: page.offset + page.rows.length }
      : {}),
    findings: page.rows.map((f) => {
      const row = { ...view(f), repair: repairs.get(repairPresentationKey(f)), tier: findingTier(f), target: { ...f.target, where: place(f).state, at: place(f).at, lastFile: place(f).file }, ...findingMark(holds, f, universe) };
      if (!opts.terse) return row;
      const light = { ...row } as Record<string, unknown>;
      for (const k of HEAVY) light[k] = undefined;
      // The first line only, and capped: a `comment` is up to 800 characters, and fifty
      // of those is the problem this is solving. It is what identifies the row.
      light.comment = (f.comment || f.text || "").split("\n")[0]!.slice(0, 160);
      light.remediation = f.remediation?.state ?? "outstanding";
      light.reratedFrom = reratedFrom(f);
      light.pending = f.pending ? { ask: f.pending.ask, by: f.pending.by.principal, rationale: "" } : undefined;
      return light as typeof row;
    }),
  };
}

/**
 * The submitter's replies to findings this team published — inbound only.
 *
 * The direction is the design. The sidecar hosts the REVIEWERS' discussion,
 * because GitHub cannot host a conversation about code the branch never touched
 * or about an ABSENCE, which has no line anywhere. But the person who has to fix
 * it answers on the pull request, and that answer is information the reviewer
 * needs — so it is read back, attributed to the GitHub account that wrote it, and
 * never written to.
 *
 * Not folded into the thread: a reply is somebody else's utterance on another
 * system, and recording it as a sidecar event would make it look like it had been
 * said here, by an actor with a principal. It is presented alongside instead.
 */
export async function inboundReplies(root: string, pr: number | string, opts: { gh?: GhRunner } = {}) {
  const cfg = resolveSidecar(root);
  const slug = originSlug(root);
  if (!slug) return { error: "no GitHub remote on this universe, so there is no pull request to read replies from" };

  // CANONICAL, not the fold. This read used to fold the log, so it saw only findings
  // that entered through the sidecar — and answered "nothing from here has been
  // published" over a pull request whose every finding carried a posted ref, because
  // they were filed locally and pushed by the web UI. That answer is worse than an
  // empty one: it asserts a PREMISE, and an agent that believes it stops looking and
  // reports the submitter never replied.
  if (cfg) await ensurePrFindings(root, cfg, pr);
  const all = (await readFindings(root, { pr })).findings;
  const published = all.filter((f) => f.posted?.key);
  if (!published.length) {
    // Two different emptinesses, and conflating them is how this op lied before.
    // A finding posted in the review BODY, or one whose comment id the push could not
    // resolve, has a `posted` and no `key` — there is no thread to read, but something
    // is on the pull request and the reader must not be told otherwise.
    const keyless = all.filter((f) => f.posted).length;
    return {
      universe: cfg?.universe ?? null,
      pr,
      findings: [],
      note: keyless
        ? `${keyless} finding${keyless === 1 ? " is" : "s are"} on the pull request with no comment id recorded, `
          + "so no thread can be read back — `record_published` with the comment's numeric id is what ties them together"
        : "nothing from here has been published to the pull request",
    };
  }

  if (!/^\d+$/.test(String(pr))) return { error: `"${pr}" is not a pull request — a branch has no replies until its pull request is opened, and then they are read by its number` };
  const threads = fetchReviewThreads(`${slug.owner}/${slug.repo}`, Number(pr), opts.gh);
  if ("error" in threads) return threads;

  // Ours is the ROOT comment of its thread; everything after it is the reply.
  const byComment = new Map<number, typeof threads[number]>();
  for (const t of threads) for (const id of t.commentIds) byComment.set(id, t);

  const out = [];
  for (const f of published) {
    const t = byComment.get(Number(f.posted!.key));
    if (!t) continue;
    const replies = t.comments.filter((c) => c.databaseId !== Number(f.posted!.key));
    if (!replies.length && !t.isResolved) continue;
    out.push({
      id: f.id,
      comment: f.comment,
      url: f.posted!.url,
      resolvedOnGitHub: t.isResolved,
      resolvedBy: t.resolvedBy,
      truncated: t.truncated,
      replies: replies.map((c) => ({ by: c.author, at: c.createdAt, body: c.body })),
    });
  }
  return { universe: cfg?.universe ?? null, pr, findings: out };
}

// ---------------------------------------------------------------------------
// Annotations — the codebase knowledge, not the pull-request findings
// ---------------------------------------------------------------------------

/**
 * Mirror a locally-written annotation onto the sidecar.
 *
 * Called from `ops.annotate` after the local write, and silently a no-op when no
 * sidecar is configured. Local FIRST and always: codemap worked without a sidecar
 * for its whole life, and a note must never be lost because a shared repo was
 * misconfigured. The sidecar is where the note goes to be useful to somebody else.
 */

/** What the team knows about one symbol — everyone's notes, not just yours. */
/**
 * Comment on a PROPOSAL — a spec, or one operation inside it.
 *
 * Each call opens a THREAD rather than appending to one, which is where this differs
 * from `comment` on a finding, and it is deliberate: a proposal draws several
 * unrelated objections at once ("this amendment is too broad", "where did T+1 come
 * from"), and collapsing them into one running log is what makes a review thread
 * unusable. Replies go through `answer_shared_note`, the same as any other note.
 *
 * It changes NOTHING about the spec. Suggesting a change still means drafting one, so
 * the operative content stays in the operations a principal actually ratifies — the
 * §14.2 call, where the correcting agent sends a proposal rather than editing.
 *
 * Sidecar-required, and that is the honest constraint rather than a limitation: the
 * whole point is reaching a teammate, and notes are the shared record.
 */
export async function commentOnProposal(
  root: string,
  input: {
    targetKind: "spec" | "operation"; targetId: string; body: string; kind?: NoteKind;
    model?: string; harness?: string;
  },
) {
  const b = bind(root, input);
  if ("error" in b) return b;
  const text = input.body?.trim();
  if (!text) return { error: "a comment needs something in it" };
  await ensureSidecar(b.cfg.path, b.actor);
  const id = await createNote(b.cfg.path, b.cfg.universe, b.actor, {
    targetKind: input.targetKind, targetId: input.targetId,
    kind: input.kind ?? "note", text,
  });
  return {
    ok: true as const, id, target: { kind: input.targetKind, id: input.targetId },
    note: deliveryNote(root),
  };
}

export async function sharedNotes(root: string, targetId: string) {
  const cfg = resolveSidecar(root);
  if (!cfg) return { error: NO_SIDECAR };
  const { notes: all, ...scope } = await cachedNotes(root, cfg, targetId);
  // A FINDING IS NOT A NOTE. `annotate(kind:"finding")` used to mirror one into this
  // store, so the note log still carries them — 96 of them on the primary universe, 45
  // of which are also rows in `findings`. Listing those here renders the same finding
  // twice on an anchor (once as a note, once as a finding) and puts the copy with no
  // pull request, no tier and no thread beside the one that has them. `report_defect`
  // is the only door now; these are history, and history is not a second surface.
  const notes = all.filter((n) => n.kind !== "finding");
  const legacyFindings = all.length - notes.length;
  return {
    scope: nonAuthoritative(scope),
    universe: cfg.universe,
    target: targetId,
    // Said out loud rather than dropped silently: `shared_notes` returning fewer rows
    // than the log holds is exactly the shape somebody debugs from the wrong end.
    ...(legacyFindings
      ? { legacyFindings, note: `${legacyFindings} finding(s) mirrored into the note store before findings were canonical are not listed — read them with \`shared_findings\` or \`findings\`` }
      : {}),
    notes: notes.map((n) => ({
      id: n.id, kind: n.kind, text: n.text, severity: n.severity, category: n.category, line: n.line,
      by: n.author.principal, model: actorVia(n.author), at: n.createdAt,
      resolved: n.resolved ? { by: n.resolved.by.principal, reason: n.resolved.reason } : undefined,
      answers: n.answers.map((a) => ({ by: a.actor.principal, model: actorVia(a.actor), at: a.at, body: a.body })),
    })),
  };
}

export async function answerSharedNote(root: string, targetId: string, id: string, body: string) {
  const b = bind(root);
  if ("error" in b) return b;
  if (!body.trim()) return { error: "an empty answer says nothing" };
  await answerNote(b.cfg.path, b.cfg.universe, targetId, b.actor, id, body);
  return { ok: true, id };
}

/**
 * Close (or re-open) a shared note.
 *
 * The refusal covers BOTH directions, because `foldNotes` does: it refuses any
 * `note.resolved` from an agent actor, resolved or not. Refusing only the close left
 * re-opening as an append the op answered `{ok:true}` for and every reader ignored —
 * the silent no-op `mustExist` exists to end on the finding side.
 *
 * The rule itself lives in the fold and stays there, because a write-time check only
 * ever protects the honest writer. `resolve_question` deliberately lets an agent close
 * its own LOCAL question (`fde46ce`) — that is this machine's record, not the team's —
 * and `resolveAnnotation` says the shared copy is still open rather than leaving the
 * two to differ quietly.
 */
export async function resolveSharedNote(root: string, targetId: string, id: string, resolved: boolean, reason?: string) {
  const b = bind(root);
  if ("error" in b) return b;
  if (isAgentActor(b.actor)) {
    return {
      error: resolved
        ? "an agent may answer a question, not declare it settled — reply instead and let a person close it"
        : "an agent may not re-open the team's note either — the team's log refuses both",
    };
  }
  await resolveNote(b.cfg.path, b.cfg.universe, targetId, b.actor, id, resolved, reason);
  return { ok: true, id, resolved };
}

/**
 * Publish the annotations already in this universe's SQLite to the sidecar.
 *
 * The one-time step for a store that predates sharing. Idempotent by annotation
 * id: a note already on the sidecar is skipped, so running it twice — or after
 * somebody else has already published theirs — adds nothing.
 *
 * Attributed to whoever runs it, because the local `author` strings ("me",
 * "agent") cannot be resolved to a person. That is honest rather than accurate,
 * and it is the same reason legacy records were never back-filled.
 */
export async function publishLocalNotes(root: string, opts: { dryRun?: boolean } = {}) {
  const b = bind(root);
  if ("error" in b) return b;
  const local = (await readAnnotations(root)).annotations;
  const already = new Set((await allNotes(b.cfg.path, b.cfg.universe)).map((n) => n.id));
  const todo = local.filter((a) => !already.has(a.id));
  // AFTER the dry run — see `publishLocalDocs`. A count must not write.
  if (opts.dryRun) {
    return { universe: b.cfg.universe, local: local.length, alreadyShared: local.length - todo.length, wouldPublish: todo.length };
  }
  await ensureSidecar(b.cfg.path, b.actor);
  for (const a of todo) {
    await createNote(b.cfg.path, b.cfg.universe, b.actor, {
      id: a.id,
      targetKind: a.target.kind, targetId: a.target.id,
      kind: a.kind ?? "note", text: a.text,
      severity: a.severity, category: a.category, line: a.line,
    });
  }
  return {
    universe: b.cfg.universe, published: todo.length, alreadyShared: local.length - todo.length,
    note: todo.length ? deliveryNote(root, true) : "nothing new to publish",
  };
}

// ---------------------------------------------------------------------------
// Docs
// ---------------------------------------------------------------------------

/** Live body hashes for whatever this working tree currently has. */
/**
 * `@work` hashes for the ids a read actually cites.
 *
 * Was a Map over EVERY anchor in the universe, built to answer about a handful.
 * `workIndexFor` is the indexed lookup, and it takes the ref's derivations from a
 * DISTINCT over the whole ref rather than from the matched rows — see the note
 * there for why the difference matters.
 */
const liveHashes = async (root: string, ids: Iterable<string>): Promise<AnchorIndex> => workIndexFor(root, ids);

/**
 * The team's docs, each resolved against THIS checkout.
 *
 * Resolution is `winningVersionAt` — the version whose accepted hashes match the
 * code in front of you — so one linear sidecar serves every branch without branch
 * tags and without consulting git. A doc written on a feature branch and one
 * written on develop are both here, and each machine sees the one that describes
 * what it has checked out.
 *
 * `terse` drops the resolved BODY (and, with it, the per-citation detail). Both
 * `find_gaps` and `context` point an agent here, and the first such call on a
 * mature sidecar otherwise returns the entire corpus's prose — while the question
 * that sent it here ("does the team already document this?") is answered by the
 * titles, summaries and statuses. Read the body with `nodeId` once you know which.
 */
export async function sharedDocs(root: string, opts: { nodeId?: string; terse?: boolean; limit?: number } = {}) {
  const cfg = resolveSidecar(root);
  if (!cfg) return { error: NO_SIDECAR };
  const { value: docs, ...scope } = await cachedDocs(root, cfg);
  // Classified once for every citation in the catalogue: the dry run had a
  // thousand of them, and per-citation lookups would be a query each.
  const cited = [...new Set([...docs.values()].flatMap((d) => d.versions.flatMap((v) => v.citations.map((c) => c.anchorId))))];
  const live = await liveHashes(root, cited);
  const places = await classifyCitations(root, cited);
  const rows = [];
  for (const doc of docs.values()) {
    if (opts.nodeId && doc.nodeId !== opts.nodeId) continue;
    const v = resolveDoc(doc, live);
    // ONE verdict, from the same function the local path uses. Three separate
    // re-derivations of it (web's `docFresh`, `needAttention` here, the CLI) had
    // already drifted: none of them could tell an id this build cannot derive from
    // a symbol that is gone, so this surface said `lost` where `evalVersion` said
    // `unverifiable` about one doc. See PROPOSAL-sidecar-materialization.md §7.4.
    const e = v ? evalVersion(v, live) : undefined;
    rows.push({
      nodeId: doc.nodeId,
      versions: doc.versions.length,
      // Acceptances that matched no citation — retained by the fold rather than
      // dropped. Surfaced as a count so the retention is not itself silent.
      unmatchedAcceptances: doc.unmatched?.length ?? 0,
      // `winningVersionAt` picks the LEAST-BAD version and always returns one when
      // versions exist — it never signals "none of these describe your checkout".
      // The per-citation `matches`/`present` below are what actually say whether
      // the winner is fresh here, so read those rather than the fact of a winner.
      resolved: v ? {
        versionId: v.versionId, type: v.type, title: v.title, summary: v.summary, body: v.body,
        removed: !!v.removed, generatedBy: v.generatedBy,
        by: doc.authors.get(v.versionId)?.principal,
        status: e!.status,
        citations: v.citations.map((c) => {
          const at = resolveAnchor(c.anchorId, c.acceptedHashes, live);
          const now = at.at === "found" ? at.hash : undefined;
          const present = now !== undefined;
          const matches = present && c.acceptedHashes.some((h) => sameBody(h, now!));
          // A citation confirmed under an older HASH_SCHEME cannot be compared to
          // this body at all, and calling that DRIFT is the false staleness the
          // scheme exists to prevent: a migration re-hashes everything, so every
          // doc in the store would read stale on the first reindex without anyone
          // touching the code. Found doing exactly that on a real repo — 985 of 985.
          //
          // The id-derivation cause joins it: an anchor id this build could not have
          // minted is equally "cannot be decided", and it arrives as an ABSENCE
          // rather than a mismatch, which is why it needs the resolution above and
          // not a hash comparison. See docs/anchor-id-provenance.md §6.
          const unverifiable = at.at === "incomparable"
            || (present && !matches && !c.acceptedHashes.some((h) => comparableHashes(h, now)));
          // WHY it is not here, not merely that it is not. `offTree` is somebody
          // else's branch and nobody's action item; the rest are the residue.
          // `unknown`, never `lost`, when nothing was classified: claiming code is
          // gone because this machine has no index is a confident lie.
          // Never `lost` for an incomparable id. `lost` means "no record anywhere",
          // which is a claim about the code; not being able to derive the id is a
          // fact about the two builds, and `unverifiable` above already carries it.
          const place = at.at === "incomparable"
            ? { state: "unknown" as const, at: undefined, file: undefined, symbol: undefined }
            : places.get(c.anchorId) ?? { state: present ? "here" : "unknown" as const };
          return {
            anchorId: c.anchorId, accepted: c.acceptedHashes.length, present, matches, unverifiable,
            where: place.state, at: place.at, lastFile: place.file, lastSymbol: place.symbol,
          };
        }),
      } : undefined,
    });
  }
  // Terse keeps the FRESHNESS signal in scalar form. The description sends a reader
  // to `citations[].matches`; dropping the array without replacing that would make
  // the lean mode answer a different question than the full one.
  const shaped = opts.terse
    ? rows.map((r) => ({
        ...r,
        resolved: r.resolved ? {
          versionId: r.resolved.versionId, type: r.resolved.type, title: r.resolved.title,
          summary: r.resolved.summary, removed: r.resolved.removed,
          generatedBy: r.resolved.generatedBy, by: r.resolved.by, status: r.resolved.status,
          citations: r.resolved.citations.length,
          citationsMatching: r.resolved.citations.filter((c) => c.matches).length,
        } : undefined,
      }))
    : rows;
  const page = opts.limit && opts.limit > 0 ? shaped.slice(0, opts.limit) : shaped;
  return {
    scope: nonAuthoritative(scope),
    universe: cfg.universe, total: rows.length,
    // Never a silent cap: a caller that reads `docs` as the whole corpus and is
    // handed a page has been told something false about the team's map.
    ...(page.length < shaped.length ? { returned: page.length, truncated: true } : {}),
    // The number worth acting on, as opposed to the number that merely mention
    // code you do not have checked out.
    // From the one verdict, not from a second scan of the citations. `unverifiable`
    // is deliberately NOT work: its recovery is aligning builds or re-witnessing,
    // neither of which is the reader's, and rendering it as a queue item is the
    // 985-docs shape this codebase already learned once.
    needAttention: rows.filter((r) => r.resolved?.status === "stale" || r.resolved?.status === "dangling").length,
    docs: page,
  };
}

/**
 * The team's docs describing these anchors. The local surfaces answer "what
 * documents this code" from `nodes` alone, so a colleague's synced doc reads as a
 * gap. PROPOSAL-sidecar-materialization.md step 5.
 *
 * The verdict is `evalVersion`'s. A fourth re-derivation of "is this doc fresh"
 * must not appear here — the three that existed had already drifted (§7.4).
 *
 * `null`, not an error, with no sidecar: every caller is a local read that worked
 * before shared docs existed and must keep working.
 */




/**
 * Does the team's sidecar hold a doc for this node? Nothing else about it.
 *
 * For `annotate`'s target guard, which exists to refuse a node that is nowhere —
 * not one that is merely somewhere else. A doc that lives only on the sidecar has
 * no local `node_versions` row and therefore could not be queued at all, which is
 * blocker 5 of "Clearing a doc nobody can place".
 *
 * Deliberately not `sharedDocs`: that classifies every citation and re-hashes live
 * code to do it, and this is a membership test on a write path. `false` when there
 * is no sidecar, so a store without one behaves exactly as it always did.
 */




/** Why this doc version cannot be published, or null. Shape only — ids are checked live. */
function badDocVersion(v: NewDocVersion | undefined): string | null {
  if (!v || typeof v !== "object") return "no doc version given";
  for (const k of ["nodeId", "type", "title", "body"] as const) {
    if (typeof v[k] !== "string" || !v[k].trim()) return `\`${k}\` must be a non-empty string`;
  }
  if (!Array.isArray(v.citations)) return "`citations` must be an array";
  if (!v.citations.length) return "a doc must cite at least one anchor — an uncited doc can never be found stale, which is the point of writing it here";
  for (const c of v.citations) {
    if (!c || typeof c.anchorId !== "string" || !c.anchorId.trim()) return "every citation needs an `anchorId`";
  }
  return notPublishable(v) ?? null;
}

/**
 * Two kinds of doc that must not travel, and why. Both are per VERSION, not per node:
 * `type` is a version field and one node's history can mix them, so a node-granular
 * skip either drops a legitimate older `concept` version or lets a historical
 * `process` version through to be silently dropped by the fold.
 *
 * **Analyzer output.** The architecture doc always said it does not sync — it is
 * deterministic, each party regenerates it, and it is the bulk. Two things settle it
 * beyond that. A published generated doc has NO REFRESH PATH: `publishLocalDocs`
 * skips nodes the sidecar already has, so the team's copy freezes on publish day while
 * every local copy keeps tracking the code. And generated versions carry no accepted
 * hashes and short-circuit to badness 0, so a synced one can never be judged stale —
 * which breaks "staleness becomes visible" for exactly the bulk of the content.
 *
 * **Flows.** A `process` doc IS its steps, and steps are separate nodes joined by
 * `step_of` edges. No event kind carries edges, so a synced process doc arrives with
 * none and the flow-walker renders it empty under a teammate's name — which is worse
 * for a reviewer than absence, because it looks like the team mapped the flow and
 * found nothing. A lone `step` is equally orphaned; its meaning is its position.
 *
 * Edge sync is a whole entity design (edges have no id, so it needs an identity rule,
 * a G3-compatible removal story, an ordering-merge rule for `ord`, and fold ownership
 * in `edges`) for a surface with no demonstrated demand. Narrow now; design it when
 * somebody asks why they cannot share a flow.
 */
export function notPublishable(v: { type?: string; generatedBy?: string | null }): string | null {
  if (v.generatedBy) {
    return "analyzer output is regenerated by every machine from the code, so publishing it "
      + "shares a copy that can never be refreshed or judged stale. Share what you CONCLUDED "
      + "about it as a doc in your own words, or as a note.";
  }
  // `process`/`step` used to be refused here: step edges did not travel, so a shared
  // flow rendered as an empty one on every teammate's machine. Edges travel now
  // (`shared-graph.ts`), and a flow is just a node whose `step_of` set is ordered — so
  // the refusal is gone rather than being weakened, and the WALL asserting it is too.
  return null;
}

export async function shareDoc(root: string, v: NewDocVersion) {
  const b = bind(root);
  if ("error" in b) return b;
  // The MCP tool takes this as an opaque object, so it is the only gate. NO
  // FLOATING CLAIMS is the invariant that makes staleness detectable at all: a doc
  // citing nothing can never go stale, and a doc citing an id that is not an anchor
  // is a claim about code nobody can find.
  const bad = badDocVersion(v);
  if (bad) return { error: bad };
  // Refused, not stripped. Retiring a doc is a closure and `retireSharedDoc` makes
  // it a person's act; this route takes an opaque object, so without this an agent
  // publishes `removed: true` and has tombstoned it. Not inert either, though it
  // looks it: the citations must be live anchors to get past the check below, so
  // such a tombstone loses to any content version — until that code is deleted,
  // at which point it starts winning. A planted tombstone is worse than a refused
  // one. Stripping it silently would be its own lie: the caller asked to retire.
  if ((v as { removed?: unknown }).removed) {
    return { error: "a tombstone is not published through this route — retiring a doc is a closure, and `retire_shared_doc` is where a person makes it. This publishes a version that DESCRIBES code; one that claims code is gone has to say why." };
  }
  const anchors = new Set((await readAnchorStore(root)).anchors.map((a) => a.id));
  const unknown = v.citations.map((c) => c.anchorId).filter((id) => !anchors.has(id));
  if (unknown.length) {
    return { error: `not anchors in this universe: ${unknown.slice(0, 5).join(", ")}${unknown.length > 5 ? ` (+${unknown.length - 5} more)` : ""}. A doc must cite code that exists — index it first, or cite the anchor it really describes.` };
  }
  // Checked, not merely awaited. `ensureSidecar` returns an error when the path is
  // not its own git repository — and appending into a directory that is not a usable
  // sidecar, then reporting success, is the shape of failure this whole arc exists to
  // stop.
  const ready = await ensureSidecar(b.cfg.path, b.actor);
  if ("error" in ready) return ready;
  // `versionId` and `createdAt` are dropped, not honoured. This is a NEW version, so
  // there is no prior identity to preserve — the field exists for `publishLocalDocs`,
  // which republishes versions that already have one.
  //
  // Taking them here would be an unowned identity from an opaque object: version ids
  // are unique per SCOPE, not per node, so a colliding one makes `foldDocs` drop the
  // newcomer — losing that node's doc for the whole team — and a `createdAt` in the
  // future wins `selectWinner`'s tiebreak against every later version forever.
  const { versionId: _vid, createdAt: _at, ...fresh } = v as NewDocVersion & { createdAt?: string };
  const versionId = await publishDocVersion(b.cfg.path, b.cfg.universe, b.actor, {
    ...fresh,
    createdCommit: v.createdCommit ?? headCommit(root),
    createdBranch: v.createdBranch ?? currentBranch(root),
  });
  // WRITE-THROUGH: append, then materialize this scope, so the row is in SQLite
  // before this returns and the caller never observes the log. Without it a shared
  // write is invisible until something else happens to fold — which is the whole
  // difference between "the store" and "a cache somebody refreshes".
  //
  // The RESULT is checked. `docsVerdict` turns a materialization failure into a
  // blocked verdict rather than throwing, which is right for a read and wrong to
  // ignore here: the event landed, the row may not have, and saying "ok" flatly would
  // claim a condition this function advertises and did not deliver. The event is
  // durable either way, so this is a partial success, not an error.
  const after = await docsVerdict(root);
  const materialized = after.status === "complete";
  return {
    ok: true, nodeId: v.nodeId, versionId,
    ...(materialized ? {} : { materialized: false as const, scope: after.status }),
    note: materialized
      ? deliveryNote(root)
      : "recorded in the log, but this store could not fold it — the next read or sync will retry",
  };
}

/**
 * Confirm a doc against the body this checkout has.
 *
 * The act that lets one version be valid on several branches. Only for anchors
 * the version already cites, and only for bodies that are actually here.
 */
export async function confirmSharedDoc(root: string, nodeId: string, versionId?: string) {
  const b = bind(root);
  if ("error" in b) return b;
  const docs = (await cachedDocs(root, b.cfg)).value;
  const doc = docs.get(nodeId);
  if (!doc) return { error: `no shared doc ${nodeId}` };
  const live = await liveHashes(root, doc.versions.flatMap((x) => x.citations.map((c) => c.anchorId)));
  const v = versionId ? doc.versions.find((x) => x.versionId === versionId) : resolveDoc(doc, live);
  if (!v) return { error: versionId ? `no version ${versionId} on ${nodeId}` : `no version of ${nodeId} resolves against this checkout — say which one` };

  const added: string[] = [];
  // "Nothing to confirm" and "cannot confirm" are different answers, and this used
  // to give neither: a citation whose id is not resolvable here has no live hash to
  // add, so it was skipped and the caller was told how many succeeded. The UI then
  // offers a button that clears nothing. See docs/anchor-id-provenance.md §6.
  const unconfirmable: string[] = [];
  for (const c of v.citations) {
    const hash = live.get(c.anchorId);
    if (!hash && resolveAnchor(c.anchorId, c.acceptedHashes, live).at === "incomparable") {
      unconfirmable.push(c.anchorId);
    }
    // EXACT, like the insert this feeds (`shared-docs.ts`). Skipping by BODY would
    // suppress the event that carries a better-annotated spelling of a hash the set
    // already holds — so the set could never upgrade, and protecting the insert
    // while the producer stayed body-based would have been protection in name only.
    if (!hash || c.acceptedHashes.includes(hash)) continue;
    await acceptDocHash(b.cfg.path, b.cfg.universe, b.actor, nodeId, v.versionId, c.anchorId, hash);
    added.push(c.anchorId);
  }
  // Write-through, like every other shared write: the acceptances are appended as
  // events, and without folding them the confirmation is invisible to this store
  // until something else happens to materialize — so a doc confirmed a moment ago
  // still reads `stale`, and an edit on top of it carries no evidence.
  if (added.length) await docsVerdict(root);
  return {
    ok: true, nodeId, versionId: v.versionId, confirmed: added.length, anchors: added,
    ...(unconfirmable.length ? {
      unconfirmable,
      note: `${unconfirmable.length} citation(s) name ids this build cannot derive — confirming cannot clear those, and re-documenting against the current symbols is what would`,
    } : {}),
  };
}

/**
 * Publish this store's existing docs to the sidecar.
 *
 * Idempotent by NODE: a node the sidecar already has is skipped rather than given
 * a second copy of its history. Each local version is republished in order, so the
 * accepted-hash sets that make branch resolution work survive the move — losing
 * them would leave every doc reading `stale` on the branch it was written for.
 */
/**
 * Retire a shared doc whose subject is gone.
 *
 * A tombstone version, which the resolver already understands: it is `fresh` on a
 * branch where the cited anchors are ABSENT and loses to a live content version
 * where they still exist. So "removed on main, still live on the release branch"
 * resolves by presence, without branch tags and without deleting anything.
 *
 * A person's act. An agent may say a doc's subject looks gone — that is what a
 * shared note on the node is for — but retiring it is a closure, and the same
 * rule that stops an agent closing a finding applies here for the same reason.
 *
 * Refuses when the citations are still present: a doc about code that is right
 * there is not a doc whose subject was removed, and tombstoning it would hide
 * something true.
 */
export async function retireSharedDoc(root: string, nodeId: string, rationale: string) {
  const b = bind(root);
  if ("error" in b) return b;
  if (isAgentActor(b.actor)) {
    return { error: "retiring a doc is a closure — an agent may not. Leave a shared note on the node saying what you found and let a person retire it." };
  }
  if (!rationale.trim()) return { error: "say why the subject is gone — a tombstone with no reason is indistinguishable from a mistake" };

  const doc = (await cachedDocs(root, b.cfg)).value.get(nodeId);
  if (!doc) return { error: `no shared doc ${nodeId}` };
  const live = await liveHashes(root, doc.versions.flatMap((x) => x.citations.map((c) => c.anchorId)));
  const v = resolveDoc(doc, live);
  if (!v) return { error: `${nodeId} has no versions to retire` };
  if (v.removed) return { error: `${nodeId} is already retired here` };

  const places = await classifyCitations(root, v.citations.map((c) => c.anchorId));
  const stillHere = v.citations.filter((c) => places.get(c.anchorId)?.state === "here");
  if (stillHere.length) {
    return { error: `${stillHere.length} of ${v.citations.length} cited symbols are still in this checkout — that is not a removed subject. Write a new version instead.` };
  }
  const offTree = v.citations.filter((c) => places.get(c.anchorId)?.state === "offTree");
  if (offTree.length) {
    return { error: `${offTree.length} cited symbol(s) are on another branch, not gone (${offTree.map((c) => places.get(c.anchorId)?.at).join(", ")}). A tombstone here would hide a doc that is correct there.` };
  }

  await publishDocVersion(b.cfg.path, b.cfg.universe, b.actor, {
    nodeId, type: v.type, title: v.title, summary: v.summary, body: v.body,
    // The hashes ride along, and they are NOT an acceptance claim — `evalVersion`'s
    // removed branch reads their DERIVATION and never compares their bodies. They
    // are the evidence, not the assertion: a tombstone
    // asserts "this was removed", which is an inference from absence, and absence is
    // only evidence when the id could have resolved here at all. Emptied, the
    // tombstone arrives with nothing to judge that by and reads as holding against
    // any index — including one whose build mints different ids for the same code.
    // See docs/anchor-id-provenance.md §6.
    citations: v.citations.map((c) => ({ anchorId: c.anchorId, acceptedHashes: [...c.acceptedHashes] })),
    removed: true,
    createdCommit: headCommit(root), createdBranch: currentBranch(root),
  });
  return { ok: true, nodeId, retired: true, rationale, note: "a tombstone version — the doc still resolves on branches that have the code" };
}

export async function publishLocalDocs(root: string, opts: { dryRun?: boolean } = {}) {
  const b = bind(root);
  if ("error" in b) return b;
  const nodes = await loadNodes(root);
  const already = (await cachedDocs(root, b.cfg)).value;
  const todo = nodes.filter((n) => !already.has(n.id));
  // AFTER the dry run, not before. `ensureSidecar` writes — `.gitattributes`, local git
  // config, this principal's manifest — and `sharedHub` calls all three dry runs on
  // every page load, so a read of "what have I not published" was rewriting the shared
  // repo. A count is a question, not a preparation to write.
  if (opts.dryRun) {
    // The same predicate the publish uses, not a looser one. Counting nodes the
    // sidecar has not seen and then publishing only the versions `notPublishable`
    // allows made the hub advertise work the button could not do: on a real universe
    // all 746 unshared docs were analyzer output, so pressing publish appended nothing
    // and the next count said 746 again, with no reason anywhere on screen.
    const publishable = await nodeIdsWithPublishableVersions(root);
    const willPublish = todo.filter((n) => publishable.has(n.id));
    return {
      universe: b.cfg.universe, local: nodes.length,
      alreadyShared: nodes.length - todo.length,
      wouldPublish: willPublish.length,
      // Named like triage's, and rendered the same way: analyzer output is regenerated
      // by every machine, so it is local-only rather than pending.
      skippedGenerated: todo.length - willPublish.length,
    };
  }
  await ensureSidecar(b.cfg.path, b.actor);
  let versions = 0;
  const skipped = { generated: 0, flows: 0 };
  for (const n of todo) {
    for (const v of await loadNodeVersions(root, n.id)) {
      // Per version, and COUNTED. A silent narrowing is the failure this is trying to
      // avoid: a version that never travels and is never mentioned reads, from the
      // other side, exactly like one that did.
      if (notPublishable(v)) { if (v.generatedBy) skipped.generated++; else skipped.flows++; continue; }
      // Its own id and its own authorship time. A backfill is a republication of
      // history, not a new act: minting either here is what made the local and
      // shared copies indistinguishable and reordered the version tiebreak.
      await publishDocVersion(b.cfg.path, b.cfg.universe, b.actor, {
        nodeId: n.id, type: v.type, title: v.title, summary: v.summary, body: v.body,
        citations: v.citations, generatedBy: v.generatedBy, removed: v.removed,
        createdCommit: v.createdCommit, createdBranch: v.createdBranch,
        versionId: v.versionId, createdAt: v.createdAt,
      });
      versions++;
    }
  }
  return {
    universe: b.cfg.universe, publishedNodes: todo.length, publishedVersions: versions,
    alreadyShared: nodes.length - todo.length,
    ...(skipped.generated || skipped.flows ? { skipped } : {}),
    note: todo.length ? deliveryNote(root, true) : "nothing new to publish",
  };
}

export async function shareWalkthrough(root: string, w: PrWalkthrough) {
  const b = bind(root);
  if ("error" in b) return b;
  // REFUSED at the boundary, because the log is append-only and this one is permanent.
  // `PrWalkthrough` and `WalkInput` are structurally close enough that TypeScript never
  // sees one passed for the other, and every caller here crosses a JSON boundary that
  // erases the difference — an MCP argument, the unvalidated `walkthrough_share` POST,
  // or a stored row from a build that predates a field. It happened once, on `Acme.API`
  // PR 269, and the pull-request page 500'd until the fold learned to skip it.
  if (!walkthroughShaped(w)) {
    return {
      error: "that is the walkthrough INPUT, not a built walkthrough — its chapters carry no ids and no witnesses, "
        + "so nothing could ever tell you it had gone stale. Write it with `pr_walkthrough`, which builds and publishes in one act.",
    };
  }
  const ready = await ensureSidecar(b.cfg.path, b.actor);
  if ("error" in ready) return ready;
  // BEFORE the fold comes back. A local row migrated from the legacy blob has no
  // principal — a walkthrough's `by` is free text, not one — and publishing is the first
  // act that knows who. Without this the folded row cannot adopt it, and the author's
  // own reading appears twice: once as theirs, once as a stranger's.
  await attributeLocalWalkthrough(root, String(w.pr), b.actor.principal);
  await publishWalkthrough(b.cfg.path, b.actor, { ...w, pr: w.pr }, prKey(b.cfg, w.pr));
  // Write-through, same as a shared doc: append, then materialize that scope, so the
  // walkthrough is readable from SQLite the moment this returns. Reported rather than
  // swallowed — a bare `.catch(() => null)` here returned success for a write that
  // never reached the store.
  const m = await ensureMaterialized(root, b.cfg.path, walkthroughScope(prKey(b.cfg, w.pr)),
    sidecarIdentity(b.cfg), foldWalkthroughs, walkthroughsProjection).catch(() => null);
  const materialized = m?.fresh === true && m.status === "complete";
  return {
    ok: true, pr: w.pr,
    ...(materialized ? {} : { materialized: false as const }),
    note: materialized
      ? deliveryNote(root)
      : "recorded in the log, but this store could not fold it — the next read or sync will retry",
  };
}

/**
 * Publish the walkthroughs already in this universe's store to the sidecar.
 *
 * The one-time step for a store that predates sharing, and the same act
 * `publishLocalDocs` and `publishLocalTriage` are for. `pr_walkthrough` publishes on
 * every write now, so the only walkthroughs this finds are ones written before that
 * did, or before this store had a sidecar — including the ones the legacy `meta` blob
 * migrated in, which is why it exists rather than being one more thing to remember.
 *
 * Attributed to whoever runs it. A migrated row has no principal — a walkthrough's `by`
 * is free text, not one — and publishing is the first act that knows who; `shareWalkthrough`
 * stamps the row so the fold adopts it instead of duplicating it.
 *
 * Idempotent: a row the fold already owns is somebody's published reading and is skipped.
 */
export async function publishLocalWalkthroughs(root: string, opts: { dryRun?: boolean } = {}) {
  const cfg = resolveSidecar(root);
  if (!cfg) return { error: NO_SIDECAR };
  const { total, ready: todo } = await readUnpublishedWalkthroughs(root);
  if (opts.dryRun) {
    return { universe: cfg.universe, local: total, wouldPublish: todo.map((t) => t.pr) };
  }
  const published: string[] = [];
  const failed: { pr: string; error: string }[] = [];
  for (const t of todo) {
    const r = await shareWalkthrough(root, t.walkthrough) as { error?: string };
    // COUNTED, not swallowed. A walkthrough that did not travel reads, from this side,
    // exactly like one that did — which is the defect this whole area was fixing.
    if (r.error) failed.push({ pr: t.pr, error: r.error }); else published.push(t.pr);
  }
  return {
    universe: cfg.universe, local: total, published,
    ...(failed.length ? { failed } : {}),
    note: published.length ? deliveryNote(root, true) : "nothing new to publish",
  };
}

export async function sharedWalkthroughs(root: string, pr: number | string, head?: string) {
  const cfg = resolveSidecar(root);
  if (!cfg) return { error: NO_SIDECAR };
  // Through the CACHE, not `readWalkthroughs`. This was the last read that folded the
  // log on every call, which is exactly what "the log is pull/push, never read on an
  // ordinary query" rules out — opening a pull request parsed every shard in its
  // walkthrough scope.
  const { value: all, ...status } = await readCached(
    root, cfg.path, walkthroughScope(prKey(cfg, pr)), sidecarIdentity(cfg),
    foldWalkthroughs, walkthroughsProjection,
  );
  const cur = head ? currentWalkthrough(all, head) : undefined;
  return {
    universe: cfg.universe,
    pr,
    count: all.length,
    // A blocked scope still SHOWS its walkthroughs — this suppresses nothing, so it
    // reports the verdict rather than emptying the list.
    ...(status.status !== "complete" ? { scope: status } : {}),
    current: cur ? { by: cur.actor.principal, model: actorVia(cur.actor), at: cur.at, walkthrough: cur.walkthrough } : undefined,
    // Named rather than hidden: a walkthrough about another commit is not wrong,
    // it is about something else, and saying so is the point of the head stamp.
    stale: head ? staleWalkthroughs(all, head).map((s) => ({ by: s.actor.principal, head: s.walkthrough.head })) : [],
  };
}


// --- triage -------------------------------------------------------------------
//
// `docs/shared-triage.md` is normative; `shared-triage.ts` holds the fold. What lives
// here is the binding to a universe's sidecar and the write-through, because a mark
// that is only in the log until the next sync is invisible to the surface that just
// wrote it.

/**
 * What the team says about a target's stakes — everyone's receipts, not just the
 * effective value the ordinary triage surfaces show.
 */
export async function sharedTriage(root: string, targetKind?: "node" | "anchor", targetId?: string) {
  const cfg = resolveSidecar(root);
  if (!cfg) return { error: NO_SIDECAR };
  const { value, ...status } = await cachedTriage(root, cfg);
  // Tombstones are not marks — an asserted absence has nothing to show beside a
  // symbol. They are load-bearing in the TABLE (they are what stops a cleared target
  // reading as never-mentioned), and invisible here.
  const all = [...value.values()].filter((t): t is SharedTriage => !isTombstone(t)
    && (!targetKind || t.target.kind === targetKind) && (!targetId || t.target.id === targetId));
  return {
    scope: nonAuthoritative(status),
    universe: cfg.universe,
    count: all.length,
    marks: all.map(describeTriage),
  };
}

/** One folded mark, flattened for a front end. Receipts kept — they are the point. */
function describeTriage(t: SharedTriage) {
  const axis = (a: { effective: any; baseline?: any; escalation?: any } | undefined) => a && ({
    value: a.effective.value,
    by: a.effective.actor.principal,
    model: actorVia(a.effective.actor),
    at: a.effective.at,
    reason: a.effective.reason,
    likely: a.effective.likely,
    ...(a.escalation ? { escalatedByAgent: true, humanBaseline: a.baseline?.value } : {}),
  });
  return {
    ...triageOf(t),
    target: t.target,
    importance: axis(t.importance),
    complexity: axis(t.complexity),
    tripwire: axis(t.tripwire),
  };
}

/**
 * Publish this clone's own triage marks — the explicit act, attributed to the person
 * running it.
 *
 * Never automatic, and the reason is recoverable attribution rather than fastidiousness:
 * a legacy `Triage` carries a `source` but no `Actor`, so publishing on somebody's
 * behalf would put every historical judgment under whoever upgraded first. Docs made
 * the same choice for the same reason (`publishLocalDocs`).
 *
 * `graph` rows are skipped and COUNTED. They are regenerated per machine by
 * `deriveTriage`, and a silent narrowing reads, from the other side, exactly like a
 * mark that did travel.
 */
export async function publishLocalTriage(root: string, opts: { dryRun?: boolean } = {}) {
  const b = bind(root);
  if ("error" in b) return b;
  const local = (await readLocalTriage(root)).triage;
  const notGraph = local.filter((t: Triage) => t.source !== "graph");
  const skippedGraph = local.length - notGraph.length;

  // HELD BACK: a target the log already covers with a DIFFERENT value.
  //
  // `after` records what this clone had FOLDED, not what the person had READ. That gap
  // is tolerable for one interactive `setTriage` — you are looking at the thing — and
  // false for a backfill of hundreds: publishing them all would mint events that
  // causally saw a teammate's mark, so the fold would read each as a decision made
  // having compared, and silently supersede work nobody actually weighed.
  //
  // Refusing to fabricate supersession is the same rule that forbids reconstructing
  // events from projections. These want a per-target act, made after seeing both.
  // Held back: EVERY target the log already answers, whatever it answers.
  //
  // Comparing only importance was not enough, and the holes all had the same shape.
  // Shared `{important, wiring}` against a legacy `{important, deep}` matched on
  // importance and published — and the new event, having causally seen the teammate's
  // mark, superseded a complexity nobody compared. A TOMBSTONE was not in the map at
  // all, so a legacy mark republished over a target the team had deliberately cleared
  // and resurrected it as a decision. Tripwire had the hole too, and there the silent
  // outcome is a disarmed alarm.
  //
  // So the test is coverage, not difference. A target the log answers needs a
  // per-target act made after seeing both; a target it has never answered publishes
  // freely, which is the genesis case and the only one that matters on day one.
  const covered = await coveredTriageTargets(root);
  const isCovered = (t: Triage) => covered.has(`${t.target.kind}\0${t.target.id}`);
  const publishable = notGraph.filter((t) => !isCovered(t));
  const held = notGraph.filter(isCovered);
  const heldList = held.map((t) => ({
    target: t.target, yours: t.importance, theirs: covered.get(`${t.target.kind}\0${t.target.id}`),
  }));
  if (opts.dryRun) {
    return {
      universe: b.cfg.universe, local: local.length, wouldPublish: publishable.length, skippedGraph,
      ...(held.length ? { heldBack: heldList } : {}),
    };
  }
  if (!publishable.length) {
    return {
      universe: b.cfg.universe, published: 0, skippedGraph,
      ...(held.length ? { heldBack: heldList } : {}),
      note: held.length
        ? `nothing publishable — ${held.length} target(s) the team already answered differently need a per-target decision`
        : "nothing local left to publish",
    };
  }
  await ensureSidecar(b.cfg.path, b.actor);
  await assertTriageBatch(b.cfg.path, triageScope(b.cfg.universe), b.actor, publishable.map((t: Triage) => ({
    targetKind: t.target.kind, targetId: t.target.id,
    importance: t.importance, complexity: t.complexity, tripwire: t.tripwire,
    // A legacy mark's `source` is all the provenance there is, and it is preserved:
    // an agent's proposal republished as a human's would confirm a tier nobody set.
    source: t.source === "human" ? "human" : "agent",
    reason: t.reason, witnesses: t.witnesses,
  })));
  const folded = await materializeTriage(root, b.cfg);
  // The log owns the published ones now. Left behind they would keep filling a gap they
  // no longer fill. The HELD BACK rows stay: they are still this clone's only record of
  // a judgement the team has not seen.
  const publishedKeys = new Set(publishable.map((t) => `${t.target.kind}\0${t.target.id}`));
  await replaceLocalTriage(root, local.filter((t: Triage) =>
    t.source === "graph" || !publishedKeys.has(`${t.target.kind}\0${t.target.id}`)));
  return {
    universe: b.cfg.universe, published: publishable.length, skippedGraph,
    ...(held.length ? { heldBack: heldList } : {}),
    note: folded ? deliveryNote(root, true) : "recorded in the log; the next sync will fold them",
  };
}


/**
 * The onboarding and recovery view: is this universe connected, and what of mine has
 * the team never seen?
 *
 * The shape of the CLI-only gap was not random — everything needed to JOIN a team was a
 * terminal command, while day-to-day review was fully covered on every surface. So a beta
 * user could work in the browser only after somebody ran three publish commands for them.
 *
 * Every count here comes from the publish ops' own DRY RUN rather than a second
 * implementation of "what is publishable" — those rules have real exclusions (graph
 * triage never travels, `process` docs are refused, a target the team already answered
 * differently is held back) and a page that recomputed them would drift from what the
 * button actually does.
 */
export async function sharedHub(root: string) {
  const cfg = resolveSidecar(root);
  if (!cfg) return { configured: false as const, error: NO_SIDECAR };
  const status = await sharedStatus(root);
  if ("error" in status) return { configured: true as const, error: status.error };

  // Sequential, not `Promise.all`: these read and fold shared scopes, and two folds of
  // one scope racing is wasted work rather than a correctness problem — but the notes
  // dry run walks all 256 buckets, so running the three concurrently triples the peak
  // rather than the throughput.
  const docs = await publishLocalDocs(root, { dryRun: true }).catch((e: any) => ({ error: String(e?.message ?? e) }));
  const graph = await publishLocalGraph(root, { dryRun: true }).catch((e: any) => ({ error: String(e?.message ?? e) }));
  const notes = await publishLocalNotes(root, { dryRun: true }).catch((e: any) => ({ error: String(e?.message ?? e) }));
  const triage = await publishLocalTriage(root, { dryRun: true }).catch((e: any) => ({ error: String(e?.message ?? e) }));

  // Which scopes cannot be answered from. A blocked scope is rendered explicitly rather
  // than hidden: a reviewer who can see what the tool cannot read is in a better
  // position than one shown a confident empty list.
  //
  // Read from the STORED verdict, not by re-reading every shard. `shared_scope` holds
  // the status the last fold reached, and materialization writes it — so this is a
  // table scan rather than a walk over every event byte in the sidecar on every page
  // load. A scope with no row has never been folded here, which is not blocked.
  const blocked = (await readBlockedScopes(root)).filter((b) => answersFor(b.scope, cfg.universe));

  // Every pull request that has findings, from the canonical table. The hub had no
  // per-PR index at all, so there was no navigational path from here to a pull
  // request's findings — you had to already know the number and type the URL.
  //
  // One grouped query rather than a fold per scope: the table is the projection, it
  // holds local rows as well as the team's, and a hub that listed only the scopes on
  // disk would miss a finding filed on a machine with no sidecar.
  // And every target somebody marked reviewed, findings or not: "reviewed, nothing found" is
  // the row this list could not show while it was built from findings alone.
  //
  // A pull request's row counts what its page shows (owner, round 2026-11-24-pr-review-requests-r1
  // C2: "Roll marks onto PR row"): each reviewer's latest mark across it and the branches it was
  // opened from, so a branch mark gives a PR with no findings a row. The branch's own row keeps
  // its count; findings stay one row per key.
  const { marks: all } = await allMarks(root);
  const marks = reviewMarksByTarget(all);
  const counted = await findingCountsByPr(root);
  const addRow = (key: string) => { if (!counted.some((c) => c.pr === key)) counted.push({ pr: key, total: 0, waiting: 0, unshared: 0 }); };
  for (const key of marks.keys()) {
    addRow(key);
    const branch = branchOf(key);
    if (branch !== null) for (const pr of prsLinkedTo(root, branch)) addRow(pr);
  }
  const prs = counted
    .map((p) => ({ ...p, marks: /^\d+$/.test(p.pr) ? marksOn(root, all, p.pr).length : marks.get(p.pr)?.length ?? 0 }))
    // Newest first where the key is a number, which is what a pull request key is;
    // anything else sorts after rather than being dropped.
    .sort((a, b) => (Number(b.pr) || -1) - (Number(a.pr) || -1) || a.pr.localeCompare(b.pr))
    // A branch key is a review whose pull request may not exist yet; say which branch, and
    // which pull requests it has been linked to, so the hub can tell the two apart.
    .map((p) => {
      const topic = topicOf(p.pr);
      if (topic !== null) return { ...p, topic };
      const branch = branchOf(p.pr);
      return branch === null ? p : { ...p, branch, linkedPrs: prsLinkedTo(root, branch) };
    });

  return {
    configured: true as const,
    prs,
    ...status,
    unpublished: { docs, notes, triage, graph },
    blocked,
  };
}


// --- the graph ----------------------------------------------------------------

/**
 * Publish this store's own wiring — the graph half of a genesis publish.
 *
 * By node, because that is the unit. Analyzer-generated edges are skipped and COUNTED:
 * they are regenerated per machine, and a silent narrowing reads from the other side
 * exactly like wiring that did travel.
 */
export async function publishLocalGraph(root: string, opts: { dryRun?: boolean } = {}) {
  const b = bind(root);
  if ("error" in b) return b;
  const { readLocalGraph } = await import("./store.js");
  const edges = (await readLocalGraph(root)).edges;
  const generated = new Set((await loadNodes(root)).filter((n) => n.generatedBy).map((n) => n.id));
  const { isAnalyzerNodeId } = await import("./analyzers/node-ids.js");
  const fromAnalyzer = (e: { from: string }) => generated.has(e.from) || isAnalyzerNodeId(e.from);
  // Analyzer nodes are not published (owner, Q2), so neither is wiring a person drew FROM one.
  const skippedAnalyzerSource = edges.filter((e) => !e.generatedBy && fromAnalyzer(e)).length;
  const mine = edges.filter((e) => !e.generatedBy && !fromAnalyzer(e));
  const skippedGenerated = edges.length - mine.length - skippedAnalyzerSource;
  const nodes = [...new Set(mine.map((e) => e.from))];

  // How much of this depends on the OTHER side having run an analyzer. A human edge can
  // cite an analyzer-generated node, and those never travel — measured at 30% of the
  // shareable edges on the primary target, so it is a precondition rather than a corner
  // case and the publisher should see it before their teammate does.
  const needsAnalyzer = mine.filter((e) => generated.has(e.to)).length;

  // What is NOT already said. This counted every node with a human edge, published all
  // of them, and counted the same number again afterwards — so the hub read "96
  // unpublished" for ever and each press appended 96 more events. Measured on a real
  // sidecar: 480 `graph.published` events over exactly 96 subjects, five presses of a
  // button that looked like it had done nothing.
  //
  // A node is done when the WINNING receipt is already this principal's and says the
  // same thing. A teammate holding it is not done: republishing is how you state what
  // the wiring is, and that is a real act — but only until it is your receipt that wins.
  const { cachedGraph } = await import("./graph-publish.js");
  const shared = (await cachedGraph(root, b.cfg)).value;
  const byNode = new Map<string, typeof mine>();
  for (const e of mine) (byNode.get(e.from) ?? byNode.set(e.from, []).get(e.from)!).push(e);
  const edgeKey = (edges: { to: string; type: string; order?: number }[]) =>
    edges.map((e) => `${e.to}\0${e.type}\0${e.order ?? ""}`).sort().join("\n");
  const todo = nodes.filter((id) => {
    const w = shared.get(id)?.winner;
    if (!w || w.actor.principal !== b.actor.principal) return true;
    return edgeKey(w.edges) !== edgeKey(byNode.get(id) ?? []);
  });

  if (opts.dryRun) {
    return {
      universe: b.cfg.universe, wouldPublish: todo.length, edges: mine.length,
      alreadyShared: nodes.length - todo.length,
      skippedGenerated, skippedAnalyzerSource, needsAnalyzer,
    };
  }
  const { mirrorWiring } = await import("./graph-publish.js");
  if (!todo.length) {
    return {
      universe: b.cfg.universe, published: 0, edges: mine.length,
      alreadyShared: nodes.length, skippedGenerated, skippedAnalyzerSource, needsAnalyzer,
      note: "the team already has this wiring — nothing to send",
    };
  }
  const r = await mirrorWiring(root, todo);
  if (r.configured && !r.shared) return { error: r.error ?? "the wiring could not be published" };
  return {
    universe: b.cfg.universe, published: todo.length, edges: mine.length,
    alreadyShared: nodes.length - todo.length,
    skippedGenerated, skippedAnalyzerSource, needsAnalyzer,
    note: needsAnalyzer
      ? `run \`codemap sync\` to send them — ${needsAnalyzer} edge(s) cite analyzer-generated nodes, so a teammate needs the same analyzer to resolve them`
      : deliveryNote(root, true),
  };
}

/** The team's wiring, with who published each node's. */
export async function sharedGraph(root: string) {
  const cfg = resolveSidecar(root);
  if (!cfg) return { error: NO_SIDECAR };
  const { cachedGraph } = await import("./graph-publish.js");
  const { value, ...status } = await cachedGraph(root, cfg);
  const all = [...value.values()];
  return {
    scope: nonAuthoritative(status),
    universe: cfg.universe,
    nodes: all.length,
    edges: all.reduce((n, w) => n + w.winner.edges.length, 0),
  };
}
