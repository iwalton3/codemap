import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { db } from "./db.js";
import { discard } from "./test-tmp.js";

/**
 * A store written by an older codemap, at the schema before the provenance columns.
 *
 * The whole point is that `node_versions` exists WITHOUT them: `CREATE TABLE IF NOT
 * EXISTS` is then a no-op, so anything in the create block that assumes a new column
 * runs against the old table.
 */
function legacyStore(): string {
  const root = mkdtempSync(join(tmpdir(), "codemap-legacy-"));
  mkdirSync(join(root, ".codemap"), { recursive: true });
  const d = new DatabaseSync(join(root, ".codemap", "codemap.db"));
  d.exec(`
    CREATE TABLE node_versions (
      version_id TEXT PRIMARY KEY, node_id TEXT NOT NULL,
      type TEXT, title TEXT, summary TEXT, body TEXT, generated_by TEXT,
      created_commit TEXT, created_branch TEXT, created_at TEXT,
      citations TEXT, removed INTEGER DEFAULT 0
    );
    INSERT INTO node_versions(version_id,node_id,type,title,summary,body,created_at,citations)
      VALUES('nv_old','n_old','concept','Old','s','b','2026-01-01T00:00:00Z','[]');
  `);
  d.close();
  return root;
}

test("a store from before the provenance columns still opens", () => {
  // Found by opening a real one, not by a test: an index on `source_scope` sat in the
  // CREATE block, which runs BEFORE the ALTER ladder that adds the column. Fresh
  // databases were fine — their CREATE TABLE has it — so the entire suite passed while
  // no existing store could be opened at all. Every test starting from empty is
  // exactly the blind spot.
  const root = legacyStore();
  try {
    const d = db(root);
    const cols = (d.prepare("PRAGMA table_info(node_versions)").all() as unknown as { name: string }[])
      .map((c) => c.name);
    for (const col of ["origin", "source_scope", "publication_state", "ord", "author"]) {
      assert.ok(cols.includes(col), `the ladder added ${col}`);
    }
    // CONTROL — the row that was already there is still there, with its content. A
    // "migration" that dropped and recreated the table would pass the check above.
    const row = d.prepare("SELECT node_id, body, origin FROM node_versions WHERE version_id = 'nv_old'")
      .get() as { node_id: string; body: string; origin: string | null };
    assert.equal(row.node_id, "n_old");
    assert.equal(row.body, "b");
    assert.equal(row.origin, null, "and an existing local row is not retroactively fold-owned");
  } finally { discard(root); }
});

/**
 * The scrub policy is the only record in the standard whose id is a CONSTANT, so
 * "replaces only what it owns" cannot be expressed by scope alone.
 *
 * A store that set a policy locally and then joined a team holds `pol_standard` with a null
 * `source_scope`. The scoped DELETE does not touch it and a plain INSERT then raises a
 * UNIQUE violation inside `readCached`'s transaction — the fold throws, nothing moves the
 * fingerprint, and it never self-heals. Worse than a crash here: `standardScopeWarning`
 * catches it and reports `stale`, so the machine stops syncing the standard silently.
 */
test("the fold adopts a locally-set scrub policy instead of colliding with it", async () => {
  const root = mkdtempSync(join(tmpdir(), "codemap-pol-"));
  try {
    mkdirSync(join(root, ".codemap"), { recursive: true });
    const { writeLocalScrubPolicy, readScrubPolicy } = await import("./store.js");
    const { standardProjection } = await import("./shared-projections.js");
    const { emptyStandard } = await import("./shared-standard.js");
    const izzie = { principal: "izzie@x.com" };

    await writeLocalScrubPolicy(root, { coverageDays: 30, minObservations: 3, setBy: izzie, setAt: "2026-08-01T00:00:00.000Z" });
    assert.equal((await readScrubPolicy(root))!.coverageDays, 30);

    standardProjection.write(db(root), "standard/acme/api", {
      ...emptyStandard(),
      scrubPolicy: { coverageDays: 7, minObservations: 5, setBy: izzie, setAt: "2026-08-02T00:00:00.000Z" },
    });
    // Adopted, not duplicated and not crashed. The team's decision is the one that stands.
    const rows = db(root).prepare("SELECT id, source_scope FROM scrub_policy").all() as unknown as { source_scope: string | null }[];
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.source_scope, "standard/acme/api");
    assert.equal((await readScrubPolicy(root))!.coverageDays, 7);
  } finally { discard(root); }
});

/**
 * Changing what the standard fold PROJECTS requires bumping `MATERIALIZER_VERSION`.
 *
 * The fingerprint is over the sidecar's shards, which do not move when the fold's mind
 * changes — so a store that has already folded a scope keeps serving its cached rows under
 * the old number for ever. That is stated at 6 -> 7 and again at 12 -> 13, and it was still
 * missed when six tables were added to this scope at once: nothing failed, because nothing
 * checked. Here is the check.
 *
 * It cannot know whether a fold's LOGIC changed — only a reader can — but the table set is
 * the coarse signal that catches the case that has actually happened twice.
 */
test("the standard projection's table set is pinned to a materializer version", async () => {
  const { MATERIALIZER_VERSION } = await import("./materialize.js");
  const src = readFileSync("src/shared-projections.ts", "utf8");
  const block = src.slice(src.indexOf("export const standardProjection"));
  const tables = [...new Set([...block.matchAll(/INSERT (?:OR REPLACE )?INTO (\w+)\(/g)].map((m) => m[1]!))].sort();

  // Bump BOTH when the standard fold starts projecting something new. If you are reading
  // this because the assertion failed: the table list changing means clones with cached
  // rows will not re-fold unless the version moves.
  assert.deepEqual(tables, [
    "acknowledgements", "audits", "criteria", "operations", "pointers", "populations",
    "problems", "proposal_witnesses", "requirements", "scrub_policy", "specs", "vacuity_checks",
  ], "the standard projection's tables changed — bump MATERIALIZER_VERSION with them");
  // 16: the standard folds from TWO scopes now (law + evidence), so a store that cached
  // the single-scope fold holds rows describing a different input set — and only the
  // shards move a fingerprint. The table set did NOT change, which is exactly why the
  // version has to be recorded here as well: this test's coarse signal would not have
  // caught it.
  // 17: a draft spec has a correction path — three new law events fold, and the
  // withdrawal gate admits an agent's own draft. Table set unchanged again, same reason.
  // 18: `proposal_witnesses` — this time the table set DID change, which is the case this
  // assertion was written for, and the fold refuses an unwitnessed ratification with it.
  // 19: nothing to do with the standard at all — `foldFindings` learned `finding.backlogged`,
  // `finding.backlogReleased` and `finding.rewitnessed`. Recorded here because this is where
  // the number lives, and pinned in its own right by the test below.
  // 20: nor this one — `foldBugs` learned `bug.backlogged` and `bug.backlogReleased`, the
  // same third exit one record kind over. Pinned by the bugs test below.
  // 21: no new event and no new table — both backlog folds changed what an EXISTING event
  // means (`until` is stored as its DATE part). A fold-mind change on already-folded
  // scopes, which the vocabulary pins below cannot see, which is why it is recorded here.
  // 27: a stamped close applies in the findings fold — an agent carrying out a person's
  // answer to a decision. No new event kind and no new table here — a fold-mind change the
  // pins cannot see. The new `decisions/` scope is pinned by its own test below.
  // 28: both the decisions and the findings fold change what existing events derive
  // (`settledBy`; round-bound answers). Fold-mind again, invisible to the pins.
  // 37: scoped ruling revision and explicit finding/bug application change existing projections.
  // 29: both again — ranking from the set, readings from the reader's own hand-back, and the
  // stamped-close path removed from the findings fold. No new event kind, no new table.
  // 53: the linear log (online-only sync, phase 6). The standard lost its held-spec and
  // held-problem arms and `lateActs`; `*.conflict.resolved` is skipped, never applied. The
  // fold orders by `seq` and every refusal is classed. Fold-mind, invisible to the pins.
  // 57: the repair fold accepts a stamped one-session dual sort and refuses a correction that
  // drops `restsOn` without a ruling. Fold-mind, invisible to the pins.
  // 58: a rule carries its standing (level, interim, authority, lapsesWhen) and the fold
  // learned `amend_standing`. Rows keep their shape (standing rides in `body`), so the
  // operation-kind pin below is what sees it.
  assert.equal(MATERIALIZER_VERSION, 61, "and record the new number here");
});

/**
 * The standard's OPERATION kinds, pinned the same way. A new kind arrives on the existing
 * `spec.operation` event, so neither the event-kind pins nor the table set can see it.
 */
test("the standard fold's operation kinds are pinned to a materializer version", async () => {
  const { MATERIALIZER_VERSION } = await import("./materialize.js");
  const { OPERATION_KINDS } = await import("./schema.js");
  assert.deepEqual([...OPERATION_KINDS].sort(), [
    "add_criterion", "add_requirement", "amend_standing", "amend_statement", "move_section", "retire_requirement",
  ], "the standard fold learned or forgot an operation kind — bump MATERIALIZER_VERSION with it");
  assert.equal(MATERIALIZER_VERSION, 61, "and record the new number here");
});

/**
 * The FINDINGS fold's event vocabulary, pinned to the same version.
 *
 * The sibling of the assertion above, for the fold that carries the other half of the
 * shared state — and the case it was written for is real rather than hypothetical. A
 * teammate on the old build pulls a carry, folds it into nothing (unknown kinds are
 * dropped, which is the correct degradation), and then upgrades. Their shards have not
 * moved since that fold, so without a bump the new build reads its cached rows and shows
 * the finding as undisposed for ever, while the log has said otherwise the whole time.
 * The finding then reads as debt on one machine and as a decision on another.
 *
 * Vocabulary rather than table set, because a finding's new state lives inside the
 * `findings.body` JSON: no column moved when `carry` was added, so the coarse signal the
 * standard test uses would not have caught this one.
 */
test("the findings fold's event vocabulary is pinned to a materializer version", async () => {
  const { MATERIALIZER_VERSION } = await import("./materialize.js");
  const src = readFileSync("src/shared-findings.ts", "utf8");
  const fold = src.slice(src.indexOf("function foldFindingsInternal"));
  const kinds = [...new Set([...fold.matchAll(/case "(finding\.[a-zA-Z]+)"|kind === "(finding\.[a-zA-Z]+)"/g)]
    .map((m) => m[1] ?? m[2]!))].sort();

  // If you are reading this because it failed: teaching the fold a new event changes what
  // an ALREADY-FOLDED scope should say, and only the shards move a fingerprint. Bump
  // `MATERIALIZER_VERSION` so every clone re-folds, then update both lists here.
  assert.deepEqual(kinds, [
    "finding.askDeclined", "finding.assigned", "finding.backlogReleased", "finding.backlogged",
    "finding.commented", "finding.corroborated", "finding.created", "finding.outcome",
    "finding.posted", "finding.promoted", "finding.promotedToBug", "finding.relocation",
    "finding.remediated", "finding.reopened", "finding.repairApplied", "finding.requested", "finding.revised", "finding.rewitnessed", "finding.rulingApplied",
    "finding.stateChanged", "finding.upstreamed",
  ], "the findings fold learned or forgot an event — bump MATERIALIZER_VERSION with it");
  // A witness FIELD is the same hazard: `deleted` changes what `landed` says for a row an
  // older fold already wrote (22 -> 23).
  const wo = src.slice(src.indexOf("const witnessOf"), src.indexOf("};", src.indexOf("const witnessOf")));
  assert.deepEqual([...new Set([...wo.matchAll(/str\(w, "(\w+)"\)|w!\.(\w+)/g)].map((m) => m[1] ?? m[2]!))].sort(),
    ["anchorId", "bodyHash", "deleted"], "the fold reads a new witness field — bump MATERIALIZER_VERSION with it");
  assert.equal(MATERIALIZER_VERSION, 61, "and record the new number here");
});

/**
 * The DECISIONS fold's event vocabulary and tables, pinned the same way. A new event kind
 * or table changes what an already-folded `decisions/` scope should say, and only the
 * shards move a fingerprint.
 */
test("the decisions fold's event vocabulary is pinned to a materializer version", async () => {
  const { MATERIALIZER_VERSION } = await import("./materialize.js");
  const src = readFileSync("src/shared-decisions.ts", "utf8");
  const fold = src.slice(src.indexOf("export function foldDecisions"));
  const kinds = [...new Set([...fold.matchAll(/case "(decision\.[a-zA-Z.]+)"|kind [!=]== "(decision\.[a-zA-Z.]+)"/g)]
    .map((m) => m[1] ?? m[2]!))].sort();
  assert.deepEqual(kinds, [
    "decision.answer.recorded", "decision.answer.revised", "decision.comparison.judged", "decision.comparison.nominated", "decision.comparison.requested", "decision.comparison.resolved", "decision.confirm.posted", "decision.conflict.resolved", "decision.question.logged", "decision.questionnaire.submitted", "decision.reading.recorded", "decision.round.posted", "decision.withdrawn",
  ], "the decisions fold learned or forgot an event — bump MATERIALIZER_VERSION with it");
  const proj = readFileSync("src/shared-projections.ts", "utf8");
  const block = proj.slice(proj.indexOf("export const decisionsProjection"), proj.indexOf("/** Shared notes"));
  assert.deepEqual([...new Set([...block.matchAll(/INSERT INTO (\w+)/g)].map((m) => m[1]!))].sort(),
    ["decision_comparisons", "decision_records", "decision_rounds", "logged_questions"], "the decisions projection's tables changed — bump MATERIALIZER_VERSION with them");
  assert.equal(MATERIALIZER_VERSION, 61, "and record the new number here");
});

/**
 * The `reviews/` fold's vocabulary and tables, pinned the same way: a teammate a day behind
 * folds `review.ran` into nothing, upgrades, and without a bump serves those cached rows for ever.
 */
test("the reviews fold's event vocabulary is pinned to a materializer version", async () => {
  const { MATERIALIZER_VERSION } = await import("./materialize.js");
  const src = readFileSync("src/shared-reviews.ts", "utf8");
  const fold = src.slice(src.indexOf("export function foldReviewsReport"), src.indexOf("export function foldReviewLinksReport"));
  const kinds = [...new Set([...fold.matchAll(/kind === "(review\.[a-zA-Z]+)"/g)].map((m) => m[1]!))].sort();
  assert.deepEqual(kinds, ["review.linked", "review.ran"], "the reviews fold learned or forgot an event — bump MATERIALIZER_VERSION with it");
  const proj = readFileSync("src/shared-projections.ts", "utf8");
  const body = proj.slice(proj.indexOf("export const reviewsProjection"), proj.indexOf("export const prLinksProjection"));
  assert.deepEqual([...new Set([...body.matchAll(/(?:FROM|INTO) (\w+)/g)].map((m) => m[1]!))].sort(),
    ["review_link", "review_marks"], "the reviews projection's tables changed — bump MATERIALIZER_VERSION with them");
  assert.equal(MATERIALIZER_VERSION, 61, "and record the new number here");
});

/** The `links/prs` fold's vocabulary and table, pinned the same way (plan 2026-11-24 §3, rides 61). */
test("the pull-request links fold's vocabulary is pinned to a materializer version", async () => {
  const { MATERIALIZER_VERSION } = await import("./materialize.js");
  const src = readFileSync("src/shared-pr-links.ts", "utf8");
  const fold = src.slice(src.indexOf("export function foldPrLinksReport"), src.indexOf("registerReport("));
  assert.deepEqual([...new Set([...fold.matchAll(/"(pr\.[a-zA-Z]+)"/g)].map((m) => m[1]!))].sort(), ["pr.linked", "pr.unlinked"],
    "the links fold learned or forgot an event — bump MATERIALIZER_VERSION with it");
  const proj = readFileSync("src/shared-projections.ts", "utf8");
  const body = proj.slice(proj.indexOf("export const prLinksProjection"), proj.indexOf("/** Review topics"));
  assert.deepEqual([...new Set([...body.matchAll(/(?:FROM|INTO) (\w+)/g)].map((m) => m[1]!))], ["pr_links"]);
  assert.equal(MATERIALIZER_VERSION, 61, "and record the new number here");
});

/**
 * The BUGS fold's event vocabulary, pinned the same way.
 *
 * Written when the backlog reached bugs, and the skew it protects against is the one the
 * findings entry measured rather than a hypothetical: a teammate on the old build pulls a
 * backlogged bug, folds it into nothing, and upgrades. Their shards have not moved since
 * that fold, so without a bump the new build serves its cached rows and keeps the bug in
 * the working queue for ever — the queue the deferral was supposed to take it out of.
 *
 * Vocabulary rather than table set, again: `backlogged` lives inside the `bugs.body`
 * JSON, so no column moved and the coarse signal would not have caught it.
 */
test("the bugs fold's event vocabulary is pinned to a materializer version", async () => {
  const { MATERIALIZER_VERSION } = await import("./materialize.js");
  const src = readFileSync("src/shared-bugs.ts", "utf8");
  const fold = src.slice(src.indexOf("function foldBugsInternal"));
  const kinds = [...new Set([...fold.matchAll(/case "(bug\.[a-zA-Z]+)"|kind === "(bug\.[a-zA-Z]+)"/g)]
    .map((m) => m[1] ?? m[2]!))].sort();

  assert.deepEqual(kinds, [
    "bug.anchored", "bug.assigned", "bug.backlogReleased", "bug.backlogged", "bug.commented",
    "bug.corroborated", "bug.filed", "bug.outcome", "bug.promoted", "bug.reopened", "bug.requested", "bug.revised",
    "bug.rulingApplied", "bug.stateChanged", "bug.tracked", "bug.unanchored",
  ], "the bugs fold learned or forgot an event — bump MATERIALIZER_VERSION with it");
  assert.equal(MATERIALIZER_VERSION, 61, "and record the new number here");
});

/**
 * No backticks inside the DDL, which is a template literal they would close.
 *
 * This has bitten three times — twice before it was written down in
 * `codemap-requirement-kernel`'s defect shapes, and once after. The failure is loud (a
 * syntax error) but the cost is a debugging round every time, and the habit that causes it
 * is the ordinary one of quoting an identifier in a comment. A lint costs nothing.
 */
test("the schema DDL contains no backticks", () => {
  const src = readFileSync("src/db.ts", "utf8");
  // The literal itself, from `d.exec(\`` to its closing backtick — not a text window, which
  // would sweep in the ordinary prose comments around it and fail on every one of them.
  const open = src.indexOf("d.exec(`");
  const close = src.indexOf("\n  `);", open);
  assert.ok(open > 0 && close > open, "the DDL literal moved — this lint is looking in the wrong place");
  const ddl = src.slice(open + "d.exec(`".length, close);
  assert.ok(ddl.includes("CREATE TABLE"), "found something that is not the DDL");
  const offenders = ddl.split("\n")
    .map((line, i) => ({ line, n: i }))
    .filter((x) => x.line.includes("`"));
  assert.deepEqual(offenders.map((x) => x.line.trim()), [],
    "a backtick inside db.ts's DDL closes the template literal — quote identifiers with \"double quotes\" instead");
});


test("legacy held verdicts gain nullable receipt columns without losing their pending evidence", () => {
  const root = legacyStore();
  try {
    const path = join(root, ".codemap", "codemap.db");
    const old = new DatabaseSync(path);
    old.exec(`CREATE TABLE reader_verdicts (seq INTEGER PRIMARY KEY AUTOINCREMENT, answer TEXT NOT NULL,
      verdict TEXT NOT NULL, held_at TEXT NOT NULL, state TEXT NOT NULL, why TEXT, call TEXT);
      INSERT INTO reader_verdicts(answer, verdict, held_at, state) VALUES('a-old', 'D1 → A', '2026-09-23T00:00:00Z', 'pending');`);
    old.close();
    const current = db(root);
    const row = current.prepare("SELECT answer, verdict, state, receipt, known_replacements FROM reader_verdicts WHERE answer = 'a-old'").get() as any;
    assert.equal(row.verdict, "D1 → A");
    assert.equal(row.state, "pending");
    assert.equal(row.receipt, null);
    assert.equal(row.known_replacements, null);
    assert.ok(readdirSync(join(root, ".codemap", "backups")).length > 0, "the upgrade kept a pre-migration backup");
  } finally { discard(root); }
});


test("repair fold event vocabulary and projection are pinned to the materializer", async () => {
  const { MATERIALIZER_VERSION } = await import("./materialize.js");
  const src = readFileSync("src/repair-records.ts", "utf8");
  const kinds = [...new Set([...src.matchAll(/kind === "(repair\.[a-z-]+)"/g)].map(m => m[1]))].sort();
  assert.deepEqual(kinds, ["repair.claims-recorded", "repair.evidence-recorded", "repair.sort-recorded"]);
  assert.match(readFileSync("src/shared-projections.ts", "utf8"), /INSERT OR REPLACE INTO repair_records/);
  // The close-out rules (stakes, the evidence bar at filing, mutation runs) are the fold's
  // vocabulary too: they change what an already-folded scope should say (59 -> 60).
  assert.match(readFileSync("src/leftover-findings.ts", "utf8"), /export const CLOSEOUT_SCHEMA = 6;/);
  assert.match(src, /phase: "witness" \| "fix" \| "regression" \| "mutation";/, "a new execution phase is fold vocabulary");
  assert.equal(MATERIALIZER_VERSION, 61);
});

test("repair verification event vocabulary and projection are pinned to the materializer", async () => {
  const { MATERIALIZER_VERSION } = await import("./materialize.js");
  const src = readFileSync("src/repair-verification.ts", "utf8");
  const kinds = [...new Set([...src.matchAll(/"(repair\.verification-[a-z-]+)"/g)].map(m => m[1]))].sort();
  assert.deepEqual(kinds, ["repair.verification-arbitrated", "repair.verification-recorded", "repair.verification-requested"]);
  assert.match(readFileSync("src/shared-projections.ts", "utf8"), /INSERT OR REPLACE INTO repair_verifications/);
  assert.match(readFileSync("src/db.ts", "utf8"), /CREATE TABLE IF NOT EXISTS repair_verifications/);
  assert.equal(MATERIALIZER_VERSION, 61);
});

test("the upgrade drops the merge era's contest and divergence questions, and only those", async () => {
  const root = mkdtempSync(join(tmpdir(), "codemap-retired-q-"));
  try {
    mkdirSync(join(root, ".codemap"), { recursive: true });
    const anns = [
      { id: "q1", kind: "question", category: "contested-triage", text: "x" },
      { id: "q2", kind: "question", category: "diverged-wiring", text: "y" },
      { id: "q3", kind: "question", category: "other", text: "z" },
      { id: "n4", kind: "note", text: "w" },
    ];
    // Written before the store is opened, so the migration at open is the one under test.
    const d = new DatabaseSync(join(root, ".codemap", "codemap.db"));
    d.exec("CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT)");
    d.prepare("INSERT INTO meta(k,v) VALUES('annotations', ?)").run(JSON.stringify({ schemaVersion: 1, annotations: anns }));
    d.close();
    const { readAnnotations } = await import("./store.js");
    assert.deepEqual((await readAnnotations(root)).annotations.map((a) => a.id), ["q3", "n4"]);
  } finally { discard(root); }
});

/**
 * The review-topic families' vocabularies (docs/review-topics.md §4), pinned the same
 * way. Registered by kind rather than parsed from source: both families are new, so the lists
 * here are the whole vocabulary, and a kind added later changes what a folded scope says.
 */
test("the topic families' event vocabularies are pinned to a materializer version", async () => {
  const { MATERIALIZER_VERSION } = await import("./materialize.js");
  const { kindsFor, SKIPPED_KINDS } = await import("./eventlog.js");
  await import("./shared-topics.js");
  const own = (scope: string) => [...(kindsFor(scope)?.kinds ?? [])].filter((k) => !SKIPPED_KINDS.includes(k)).sort();
  assert.deepEqual(own("topics/acme-api"), ["topic.defined", "topic.retired", "topic.revised"],
    "the topics fold learned or forgot an event — bump MATERIALIZER_VERSION with it");
  assert.deepEqual(own("topic-walkthrough/acme-api/t-ab"), ["topic.walkthrough.published"],
    "the topic walkthrough fold learned or forgot an event — bump MATERIALIZER_VERSION with it");
  assert.equal(MATERIALIZER_VERSION, 61, "and record the new number here");
});
