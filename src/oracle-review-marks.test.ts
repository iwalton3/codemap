/**
 * Workflow — "a review ran" travels to a teammate, carries from a branch onto its pull request,
 * and reads stale after a push (plan 2026-11-24-pr-review-requests §2).
 *
 * The oracle has no `gh`, so the pull request's head is passed in as a page or the inbox would
 * have it from `gh`, and the link is made by hand (`link_review`).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { team, who, settle, edit, commit, branch, pushBranch, openPr, type Team } from "./oracle.js";
import { Ledger, checkAlways, checkSettled } from "./oracle-properties.js";
import { linkReviewOp, markReviewRan, prReviewMarks, sharedSync, type ShownMark } from "./ops-shared.js";

const OWNER = "izzie@acme.test";
const MATE = "ben@acme.test";

test("a review mark reaches a teammate, carries onto the pull request, and goes stale on a push", async () => {
  const t: Team = await team([OWNER, MATE]);
  const ledger = new Ledger();
  const step = async (what: string, fn: () => Promise<void>) => {
    await fn();
    try { await checkAlways(t, ledger); }
    catch (e) { throw new Error(`after "${what}": ${(e as Error).message}`); }
  };
  const seen = async (pr: number, head: string) =>
    ((await prReviewMarks(who(t, MATE).repo, pr, { head })) as { marks: ShownMark[] }).marks.map((m) => `${m.by} ${m.target} ${m.stale}`);

  try {
    const izzie = who(t, OWNER);
    let first = "", second = "";

    await step("izzie reviews her branch before its pull request exists, and finds nothing", async () => {
      branch(izzie, "feature/limits", { create: true });
      edit(izzie, { "src/limits.ts": "export function cap(amount: number) {\n  return Math.min(amount, 100);\n}\n" });
      first = commit(izzie, "cap transfers");
      pushBranch(izzie, "feature/limits");
      const m = await markReviewRan(izzie.repo, "branch:feature/limits") as Record<string, unknown>;
      assert.equal(m.error, undefined, String(m.error));
      assert.equal(m.headSha, first);
      assert.equal(m.findings, 0);
      await sharedSync(izzie.repo);
    });

    await settle(t);
    await checkSettled(t, ledger);

    await step("ben cannot see it on a pull request that is not linked yet", async () => {
      assert.deepEqual(await seen(41, first), []);
    });

    await step("izzie opens the pull request and links it", async () => {
      openPr(izzie, 41, { branch: "feature/limits" });
      const l = await linkReviewOp(izzie.repo, "41", "feature/limits") as Record<string, unknown>;
      assert.equal(l.error, undefined, String(l.error));
      await sharedSync(izzie.repo);
    });

    await settle(t);
    await checkSettled(t, ledger);

    await step("ben sees izzie's branch mark on the pull request, current", async () => {
      assert.deepEqual(await seen(41, first), [`${OWNER} branch:feature/limits false`]);
    });

    await step("izzie pushes again", async () => {
      edit(izzie, { "src/limits.ts": "export function cap(amount: number) {\n  return Math.max(0, Math.min(amount, 100));\n}\n" });
      second = commit(izzie, "reject negatives");
      pushBranch(izzie, "feature/limits");
      openPr(izzie, 41, { branch: "feature/limits" });
    });

    await step("ben sees the mark stale against the new head", async () => {
      assert.deepEqual(await seen(41, second), [`${OWNER} branch:feature/limits true`]);
    });

    await step("izzie re-reviews the pull request at the new head", async () => {
      // No headSha: the default an agent is told to rely on resolves the pull request's head.
      const m = await markReviewRan(izzie.repo, 41) as Record<string, unknown>;
      assert.equal(m.error, undefined, String(m.error));
      assert.equal(m.headSha, second, "the head the pull request is at now that it was resolved");
      await sharedSync(izzie.repo);
    });

    await settle(t);
    await checkSettled(t, ledger);

    await step("ben sees one mark from izzie, current again", async () => {
      assert.deepEqual(await seen(41, second), [`${OWNER} 41 false`]);
    });
  } finally {
    t.dispose();
  }
});
