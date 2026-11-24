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
    assert.deepEqual((await shared.prReviewMarks(r.root, "12", { head: r.second })).marks, [], "not linked yet");
    await shared.linkReviewOp(r.root, "12", "feature");
    const carried = (await shared.prReviewMarks(r.root, "12", { head: r.second })).marks;
    assert.equal(carried.length, 1);
    assert.equal(carried[0]!.target, "branch:feature");
    assert.equal(carried[0]!.stale, true, "the pull request moved past the reviewed commit");
    assert.equal((await shared.prReviewMarks(r.root, "12", { head: r.first })).marks[0]!.stale, false);
    // The same reviewer re-reviews on the pull request: one mark, the newer one.
    await shared.markReviewRan(r.root, "12", { headSha: r.second });
    const after = (await shared.prReviewMarks(r.root, "12", { head: r.second })).marks;
    assert.deepEqual(after.map((x) => [x.target, x.stale]), [["12", false]]);
    // The inbox's read: one call for a page of rows, stale against each row's head.
    assert.deepEqual(Object.keys(await shared.marksForPrs(r.root, [{ number: 12, headSha: r.first }, { number: 13, headSha: r.first }])), ["12"]);
    assert.equal((await shared.marksForPrs(r.root, [{ number: 12, headSha: r.first }]))["12"]![0]!.stale, true);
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
    assert.deepEqual((await shared.prReviewMarks(bare.root, "12", { head: bare.first })).marks, []);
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
      assert.deepEqual((await shared.prReviewMarks(r.root, "12", { head: r.second })).marks.map((m) => m.target), ["12"]);
    } finally { await shared.discardTransaction(r.root); }
  } finally { r.cleanup(); }
});
