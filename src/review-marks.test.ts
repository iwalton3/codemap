/**
 * "A review ran" marks (plan 2026-11-24-pr-review-requests §2), by RUNNING the fold on
 * hand-built events (CLAUDE.md, "To review a fold, RUN it").
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readScope } from "./eventlog.js";
import { appendUnfolded } from "./test-door.js";
import { testEvent } from "./test-events.js";
import { foldReviews, foldReviewsReport, markReview, markStale, reviewScope } from "./shared-reviews.js";
import { reviewsProjection } from "./shared-projections.js";
import { db } from "./db.js";
import type { Actor } from "./schema.js";
import { discard } from "./test-tmp.js";

const U = "acme-api";
const ana: Actor = { principal: "ana@x.com" };
const ben: Actor = { principal: "ben@x.com" };
const anaAgent: Actor = { principal: "ana@x.com", via: { kind: "agent", model: "m" } };
const SHA1 = "1".repeat(40), SHA2 = "2".repeat(40);

let n = 0;
const ran = (actor: Actor, data: Record<string, unknown>) =>
  testEvent({ id: `e${String(++n).padStart(4, "0")}`, kind: "review.ran", subject: String(data.target), actor, at: `2026-11-24T00:00:${String(n % 60).padStart(2, "0")}Z`, data });
const summary = (events: any[]) => foldReviews(events).marks.map((m) => `${m.target} ${m.actor.principal}${m.actor.via ? "/agent" : ""} ${m.headSha[0]} ${m.findings}`);

test("two reviewers on one pull request both show", () => {
  assert.deepEqual(summary([
    ran(ana, { target: "12", headSha: SHA1, findings: 0 }),
    ran(ben, { target: "12", headSha: SHA1, findings: 3 }),
  ]), ["12 ana@x.com 1 0", "12 ben@x.com 1 3"]);
});

test("a reviewer's re-review replaces their own earlier mark, and only theirs", () => {
  assert.deepEqual(summary([
    ran(ana, { target: "12", headSha: SHA1, findings: 2 }),
    ran(ben, { target: "12", headSha: SHA1, findings: 0 }),
    ran(ana, { target: "12", headSha: SHA2, findings: 0 }),
  ]), ["12 ben@x.com 1 0", "12 ana@x.com 2 0"]);
});

test("an agent acting for a person is a different reviewer from that person", () => {
  assert.deepEqual(summary([
    ran(ana, { target: "12", headSha: SHA1, findings: 0 }),
    ran(anaAgent, { target: "12", headSha: SHA2, findings: 1 }),
  ]), ["12 ana@x.com 1 0", "12 ana@x.com/agent 2 1"]);
});

test("the same mark twice is one row; a branch and a pull request are separate targets", () => {
  const e = ran(ana, { target: "branch:feat", headSha: SHA1, findings: 0 });
  assert.deepEqual(summary([e, e, ran(ana, { target: "12", headSha: SHA1, findings: 0 })]),
    ["branch:feat ana@x.com 1 0", "12 ana@x.com 1 0"]);
});

test("a malformed mark is refused as a shape, and reads carry on", () => {
  const bad = [
    { target: "topic:payments", headSha: SHA1, findings: 0 },
    { target: "#12", headSha: SHA1, findings: 0 },
    { target: "0012", headSha: SHA1, findings: 0 },
    { target: "0", headSha: SHA1, findings: 0 },
    { target: "branch:", headSha: SHA1, findings: 0 },
    { target: "12", headSha: "abc1234", findings: 0 },
    { target: "12", findings: 0 },
    { target: "12", headSha: SHA1, findings: -1 },
    { target: "12", headSha: SHA1, findings: 1.5 },
    { target: "12", headSha: SHA1 },
  ];
  const r = foldReviewsReport([...bad.map((d) => ran(ana, d)), ran(ben, { target: "12", headSha: SHA1, findings: 0 })]);
  assert.deepEqual(r.refused.map((x) => x.cls), bad.map(() => "shape"));
  assert.deepEqual(r.value.marks.map((m) => m.actor.principal), ["ben@x.com"]);
});

test("stale is derived against the head now, and unknown when there is no head", () => {
  assert.equal(markStale({ headSha: SHA1 }, SHA1), false);
  assert.equal(markStale({ headSha: SHA1 }, SHA2), true, "a push after the review");
  assert.equal(markStale({ headSha: SHA1 }, null), null, "could not ask is never fresh");
});

test("the door refuses a malformed mark at write time; a planted one is refused on read", async () => {
  const root = mkdtempSync(join(tmpdir(), "codemap-marks-"));
  try {
    await assert.rejects(markReview(root, U, ana, "12", "abc1234", 0), /full commit sha/);
    await assert.rejects(markReview(root, U, ana, "topic:x", SHA1, 0), /target/);
    await markReview(root, U, ana, "12", SHA1, 0);
    await appendUnfolded(root, reviewScope(U), ana, "review.ran", "12", { target: "12", headSha: SHA1, findings: -2 });
    const events = await readScope(root, reviewScope(U));
    assert.deepEqual(foldReviewsReport(events).refused.map((r) => r.cls), ["shape"]);
  } finally { discard(root); }
});

test("the projection round-trips the fold", () => {
  const root = mkdtempSync(join(tmpdir(), "codemap-marks-db-"));
  try {
    const value = foldReviews([
      testEvent({ id: "l1", kind: "review.linked", subject: "pr-12", actor: ana, data: { pr: "12", branch: "feat" } }),
      ran(ana, { target: "12", headSha: SHA1, findings: 0 }),
      ran(anaAgent, { target: "branch:feat", headSha: SHA2, findings: 4 }),
    ]);
    const d = db(root);
    reviewsProjection.write(d, reviewScope(U), value);
    assert.deepEqual(JSON.parse(JSON.stringify(reviewsProjection.read(d, reviewScope(U)))), JSON.parse(JSON.stringify(value)));
  } finally { discard(root); }
});

// --- the ops: through a real (local) sidecar ------------------------------------------

import { mkdirSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { init } from "./ops.js";
import * as shared from "./ops-shared.js";
import { reportDefect } from "./ops.js";

/** A repo on `main` with a `feature` branch two commits ahead, and (optionally) a sidecar path. */
async function repo(withSidecar = true) {
  const base = mkdtempSync(join(tmpdir(), "codemap-marks-ops-"));
  const root = join(base, "repo");
  mkdirSync(join(root, "src"), { recursive: true });
  mkdirSync(join(root, ".codemap"), { recursive: true });
  const git = (...a: string[]) => {
    const r = spawnSync("git", ["-c", "user.email=izzie@x.com", "-c", "user.name=izzie", ...a], { cwd: root, encoding: "utf8" });
    if (r.status !== 0) throw new Error(`git ${a.join(" ")}: ${r.stderr}`);
    return r.stdout.trim();
  };
  git("init", "-q", "-b", "main");
  git("config", "user.email", "izzie@x.com"); git("config", "user.name", "izzie");
  writeFileSync(join(root, "src/pay.ts"), "export function transfer(cents: number) {\n  return cents;\n}\n");
  writeFileSync(join(root, ".gitignore"), ".codemap/\n");
  if (withSidecar) writeFileSync(join(root, ".codemap", "sidecar"), join(base, "side"), "utf8");
  git("add", "-A"); git("commit", "-q", "-m", "main");
  git("checkout", "-q", "-b", "feature");
  writeFileSync(join(root, "src/pay.ts"), "export function transfer(cents: number) {\n  return cents * 2;\n}\n");
  git("commit", "-qam", "one");
  const first = git("rev-parse", "HEAD");
  writeFileSync(join(root, "src/pay.ts"), "export function transfer(cents: number) {\n  return cents * 3;\n}\n");
  git("commit", "-qam", "two");
  const second = git("rev-parse", "HEAD");
  git("checkout", "-q", "main");
  await init(root);
  return { root, first, second, cleanup: () => discard(base) };
}

test("a branch mark carries onto the pull request once linked, stale against a later head", async () => {
  const r = await repo();
  try {
    const m = await shared.markReviewRan(r.root, "branch:feature", { headSha: r.first.slice(0, 9) }) as any;
    assert.equal(m.error, undefined, m.error);
    assert.equal(m.headSha, r.first, "a short sha is expanded, never stored short");
    assert.equal(m.findings, 0);
    assert.deepEqual((await marksAt(r.root, "12", r.second)), [], "not linked yet");
    await shared.linkReviewOp(r.root, "12", "feature");
    const carried = (await marksAt(r.root, "12", r.second));
    assert.equal(carried.length, 1);
    assert.equal(carried[0]!.target, "branch:feature");
    assert.equal(carried[0]!.stale, true, "the pull request moved past the reviewed commit");
    assert.equal((await marksAt(r.root, "12", r.first))[0]!.stale, false);
    // The same reviewer re-reviews on the pull request: one mark, the newer one.
    await shared.markReviewRan(r.root, "12", { headSha: r.second });
    const after = (await marksAt(r.root, "12", r.second));
    assert.deepEqual(after.map((x) => [x.target, x.stale]), [["12", false]]);
    // The inbox's read: one call for a page of rows, stale against each row's head.
    assert.deepEqual(Object.keys((await shared.marksForPrs(r.root, [{ number: 12, headSha: r.first }, { number: 13, headSha: r.first }])).byPr), ["12"]);
    assert.equal((await shared.marksForPrs(r.root, [{ number: 12, headSha: r.first }])).byPr["12"]![0]!.stale, true);
  } finally { r.cleanup(); }
});

test("the finding count is the target's open findings, counted by the op", async () => {
  const r = await repo();
  try {
    const { readAnchorStore } = await import("./store.js");
    const id = (await readAnchorStore(r.root)).anchors[0]!.id;
    const f = await reportDefect(r.root, { context: { kind: "branch", branch: "feature" }, targetKind: "anchor", targetId: id,
      text: "evidence", comment: "a defect", severity: "low" } as any) as any;
    assert.equal(f.error, undefined, f.error);
    assert.equal((await shared.markReviewRan(r.root, "branch:feature") as any).findings, 1);
    // On the pull request, the branch's findings are its findings too.
    await shared.linkReviewOp(r.root, "12", "feature");
    assert.equal((await shared.markReviewRan(r.root, "12", { headSha: r.second }) as any).findings, 1);
  } finally { r.cleanup(); }
});

test("refusals: a topic, an unknown commit, and no sidecar", async () => {
  const r = await repo();
  const bare = await repo(false);
  try {
    assert.match(String((await shared.markReviewRan(r.root, "topic:payments", { headSha: r.first }) as any).error), /topic/);
    assert.match(String((await shared.markReviewRan(r.root, "12", { headSha: "nope" }) as any).error), /not a commit/);
    assert.match(String((await shared.markReviewRan(r.root, "branch:gone") as any).error), /not in this clone/);
    assert.match(String((await shared.markReviewRan(bare.root, "12", { headSha: bare.first }) as any).error), /no sidecar/);
    assert.deepEqual((await marksAt(bare.root, "12", bare.first)), []);
  } finally { r.cleanup(); bare.cleanup(); }
});

test("a staged mark reads back before it is synced", async () => {
  const r = await repo();
  try {
    await shared.markReviewRan(r.root, "branch:feature", { headSha: r.first });  // makes the sidecar
    const t = await shared.beginTransaction(r.root) as any;
    assert.equal(t.error, undefined, t.error);
    try {
      const staged = await shared.markReviewRan(r.root, "12", { headSha: r.second }) as any;
      assert.equal(staged.error, undefined, staged.error);
      assert.deepEqual((await marksAt(r.root, "12", r.second)).map((m) => m.target), ["12"]);
    } finally { await shared.discardTransaction(r.root); }
  } finally { r.cleanup(); }
});

// --- review round 1 (2026-11-24-pr-review-requests-r1) -----------------------------------

/** `prReviewMarks`'s marks, or a failed assertion naming its error. */
async function marksAt(root: string, target: string, head: string | null = null) {
  const r = await shared.prReviewMarks(root, target, { head });
  assert.ok(!("error" in r), "error" in r ? r.error : "");
  return r.marks;
}
const gitIn = (root: string, ...a: string[]) => {
  const r = spawnSync("git", a, { cwd: root, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${a.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
};

test("C1b: a zero-padded pull request number is the same pull request, and 0 is none", async () => {
  const r = await repo();
  try {
    const m = await shared.markReviewRan(r.root, "0012", { headSha: r.first }) as any;
    assert.equal(m.error, undefined, m.error);
    assert.equal(m.target, "12");
    assert.equal((await marksAt(r.root, "12")).length, 1);
    assert.match(String((await shared.markReviewRan(r.root, "0", { headSha: r.first }) as any).error), /not a pull request/);
    const long = await shared.markReviewRan(r.root, "1".repeat(30), { headSha: r.first }) as any;
    assert.equal(long.target, "1".repeat(30), "a long number is a key, not an exponent");
  } finally { r.cleanup(); }
});

test("C1a: an origin/ spelling of a branch keys the branch, and resolves origin's copy", async () => {
  const r = await repo();
  try {
    const m = await shared.markReviewRan(r.root, "branch:origin/feature", { headSha: r.second }) as any;
    assert.equal(m.error, undefined, m.error);
    assert.equal(m.target, "branch:feature");
    await shared.linkReviewOp(r.root, "12", "feature");
    assert.equal((await marksAt(r.root, "12")).length, 1, "shows on the pull request opened from the branch");
    // origin's copy is behind the local branch: an explicit origin/ spelling means origin's.
    gitIn(r.root, "update-ref", "refs/remotes/origin/feature", r.first);
    const o = await shared.markReviewRan(r.root, "branch:origin/feature") as any;
    assert.equal(o.error, undefined, o.error);
    assert.equal(o.headSha, r.first);
    // A local branch literally named `origin/x` is itself, and resolves locally (`report_defect`'s rule).
    gitIn(r.root, "branch", "origin/lit", r.second);
    const lit = await shared.markReviewRan(r.root, "branch:origin/lit") as any;
    assert.deepEqual([lit.error, lit.target, lit.headSha], [undefined, "branch:origin/lit", r.second]);
  } finally { r.cleanup(); }
});

test("C13: with no sidecar, the answer is the sidecar's, before any head lookup", async () => {
  const bare = await repo(false);
  try {
    gitIn(bare.root, "remote", "add", "origin", join(bare.root, "..", "nowhere"));
    assert.match(String((await shared.markReviewRan(bare.root, "12") as any).error), /no sidecar/);
  } finally { bare.cleanup(); }
});

test("C5a: headSha is a commit sha, not a ref, even a hex-looking one", async () => {
  const r = await repo();
  try {
    assert.match(String((await shared.markReviewRan(r.root, "12", { headSha: "main" }) as any).error), /not a commit/);
    gitIn(r.root, "branch", "abc1234", r.first);
    assert.match(String((await shared.markReviewRan(r.root, "12", { headSha: "abc1234" }) as any).error), /not a commit/,
      "a branch named like a sha is still a branch");
    assert.equal((await shared.markReviewRan(r.root, "12", { headSha: r.first.slice(0, 8).toUpperCase() }) as any).headSha, r.first);
  } finally { r.cleanup(); }
});

test("C9: the finding count leaves out findings filed as bugs", async () => {
  const r = await repo();
  try {
    const { readAnchorStore } = await import("./store.js");
    const id = (await readAnchorStore(r.root)).anchors[0]!.id;
    const file = async (comment: string) => await reportDefect(r.root, { context: { kind: "branch", branch: "feature" }, targetKind: "anchor", targetId: id,
      text: "evidence", comment, severity: "low" } as any) as any;
    const one = await file("one"), two = await file("two");
    assert.equal(one.error ?? two.error, undefined);
    await shared.linkReviewOp(r.root, "12", "feature");
    const { reportBug } = await import("./ops/bugs.js");
    const bug = await reportBug(r.root, { title: "t", description: "d", anchors: [id] }) as { id: string };
    const p = await shared.findingToBug(r.root, 12, String(one.id), bug.id) as any;
    assert.equal(p.error, undefined, p.error);
    assert.equal((await shared.markReviewRan(r.root, "12", { headSha: r.second }) as any).findings, 1);
  } finally { r.cleanup(); }
});

test("A': every spelling of a target reads its marks", async () => {
  const r = await repo();
  try {
    await shared.markReviewRan(r.root, "12", { headSha: r.first });
    await shared.markReviewRan(r.root, "branch:feature", { headSha: r.second });
    for (const s of ["12", "0012", "#12", " 12"]) assert.deepEqual((await marksAt(r.root, s)).map((m) => m.target), ["12"], s);
    for (const s of ["branch:feature", "branch:origin/feature", "branch:refs/heads/feature"]) {
      assert.deepEqual((await marksAt(r.root, s)).map((m) => m.target), ["branch:feature"], s);
    }
    const bad = await shared.prReviewMarks(r.root, "topic:payments") as any;
    assert.match(String(bad.error), /topic/);
  } finally { r.cleanup(); }
});

/** Make the next write of `table` fail, as a full disk or a schema mismatch would. */
async function failWrites(root: string, table: string, op: "INSERT" | "DELETE") {
  const { db } = await import("./db.js");
  db(root).exec(`CREATE TRIGGER fail_${table} BEFORE ${op} ON ${table} BEGIN SELECT RAISE(ABORT, 'disk full'); END`);
  return () => db(root).exec(`DROP TRIGGER IF EXISTS fail_${table}`);
}

test("C10a: a mark that could not be materialized is recorded, with a warning", async () => {
  const r = await repo();
  try {
    await shared.markReviewRan(r.root, "branch:feature", { headSha: r.first });
    const undo = await failWrites(r.root, "review_marks", "INSERT");
    try {
      const m = await shared.markReviewRan(r.root, "12", { headSha: r.second }) as any;
      assert.equal(m.ok, true);
      assert.equal(m.materialized, false);
      assert.match(m.warning, /disk full/);
    } finally { undo(); }
  } finally { r.cleanup(); }
});

test("C10a: a review link that could not be materialized is recorded, with a warning", async () => {
  const r = await repo();
  try {
    await shared.markReviewRan(r.root, "branch:feature", { headSha: r.first });
    const undo = await failWrites(r.root, "review_link", "INSERT");
    try {
      const l = await shared.linkReviewOp(r.root, "12", "feature") as any;
      assert.equal(l.ok, true);
      assert.equal(l.materialized, false);
      assert.match(l.warning, /disk full/);
    } finally { undo(); }
  } finally { r.cleanup(); }
});

/** A repo whose origin names GitHub (never fetched), with every `gh` spawn pointed nowhere. */
async function githubRepo() {
  const r = await repo();
  gitIn(r.root, "remote", "add", "origin", "https://github.com/acme/api.git");
  const before = process.env.CODEMAP_GH;
  process.env.CODEMAP_GH = join(r.root, "no-such-gh");
  return { ...r, cleanup: () => {
    if (before === undefined) delete process.env.CODEMAP_GH; else process.env.CODEMAP_GH = before;
    r.cleanup();
  } };
}

test("C3: a failed live lookup reads unknown, never fresh from a fetched ref", async () => {
  const r = await githubRepo();
  try {
    await shared.markReviewRan(r.root, "12", { headSha: r.first });
    gitIn(r.root, "update-ref", "refs/remotes/origin/pr/12", r.first);
    const failing = () => ({ error: "gh: offline" });
    const got = await shared.prReviewMarks(r.root, "12", { lookup: failing }) as any;
    assert.equal(got.head, null);
    assert.equal(got.marks[0].stale, null);
    const live = await shared.prReviewMarks(r.root, "12", { lookup: () => ({ headSha: r.first }) as any }) as any;
    assert.equal(live.marks[0].stale, false, "a live answer is used");
  } finally { r.cleanup(); }
});

test("C12: a failed head lookup is asked once across reads", async () => {
  const r = await githubRepo();
  try {
    await shared.markReviewRan(r.root, "12", { headSha: r.first });
    let calls = 0;
    const failing = () => { calls++; return { error: "gh: offline" }; };
    for (let i = 0; i < 2; i++) await shared.prReviewMarks(r.root, "12", { lookup: failing } as any);
    assert.equal(calls, 1);
  } finally { r.cleanup(); }
});

test("C11: an agent reads back the mark it wrote, by any spelling of the branch", async () => {
  const r = await repo();
  try {
    const { rpc } = await import("./test-mcp.js");
    const [wrote, read] = await rpc(r.root, [
      { name: "mark_pr_reviewed", arguments: { branch: "feature", headSha: r.first } },
      { name: "pr_review_marks", arguments: { branch: "origin/feature" } },
    ], { env: { CODEMAP_AGENT_MODEL: "claude-test", CODEMAP_GH: join(r.root, "no-such-gh") } });
    assert.doesNotMatch(wrote!, /"error"/, wrote!);
    const marks = JSON.parse(read!).marks;
    assert.deepEqual(marks.map((m: any) => [m.target, m.headSha, m.agent]), [["branch:feature", r.first, true]], read!);
  } finally { r.cleanup(); }
});

test("C2: the hub counts a branch's mark on the pull request it was linked to", async () => {
  const r = await repo();
  try {
    await shared.markReviewRan(r.root, "branch:feature", { headSha: r.first });
    await shared.linkReviewOp(r.root, "41", "feature");
    const hub = await shared.sharedHub(r.root) as any;
    const row = (k: string) => hub.prs.find((p: any) => p.pr === k);
    assert.deepEqual([row("41")?.marks, row("41")?.total], [1, 0], "a PR with no findings gets a row for the mark it carries");
    assert.equal(row("branch:feature")?.marks, 1, "the branch row keeps its own");
  } finally { r.cleanup(); }
});

// --- review round 2 (2026-11-24-pr-review-requests-r2) -----------------------------------

test("I7: a numeric headSha or relocation target over MCP reads as its string form", async () => {
  const r = await repo();
  try {
    const { readAnchorStore } = await import("./store.js");
    const here = (await readAnchorStore(r.root)).anchors[0]!.id;
    const filed = await shared.shareFinding(r.root, 264, { targetKind: "anchor", targetId: here, text: "evidence", comment: "the ask" }) as any;
    assert.equal(filed.error, undefined, filed.error);
    const { rpc } = await import("./test-mcp.js");
    const [mark, moved] = await rpc(r.root, [
      { name: "mark_pr_reviewed", arguments: { pr: "7", headSha: 123 } },
      { name: "relocate_finding", arguments: { id: filed.id, kind: "moved", to: 5, rationale: "checked" } },
    ], { env: { CODEMAP_AGENT_MODEL: "claude-test", CODEMAP_GH: join(r.root, "no-such-gh") } });
    assert.match(JSON.parse(mark!).error ?? "", /"123" is not a commit/, mark!);
    assert.match(moved!, /queued for a person/, moved!);
  } finally { r.cleanup(); }
});

test("I1: marks read from a missing sidecar say they are not authoritative, not \"none\"", async () => {
  const r = await repo();   // `.codemap/sidecar` names a path no write has created yet
  try {
    // No write before the asserts: a write on this never-folded store would create the sidecar.
    const page = await shared.prReviewMarks(r.root, "7", { head: null }) as any;
    assert.equal(page.scope?.status, "blocked", JSON.stringify(page));
    assert.equal(page.scope?.diagnostic?.reason, "sidecar-missing");
    const inbox = await shared.marksForPrs(r.root, [{ number: 7, headSha: r.first }]) as any;
    assert.equal(inbox.scope?.status, "blocked", JSON.stringify(inbox));
  } finally { r.cleanup(); }
});
