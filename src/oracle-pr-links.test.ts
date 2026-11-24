/**
 * Workflow — a link between two pull requests reaches a teammate, reads from both sides, and an
 * unlink reaches back (plan 2026-11-24-pr-review-requests §3).
 *
 * The oracle's origins are local paths, so pull requests are named `owner/repo#N` in full, and
 * `lookup` stands in for `gh` (which would otherwise go to the network for these names).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { team, who, settle, type Team } from "./oracle.js";
import { Ledger, checkAlways, checkSettled } from "./oracle-properties.js";
import { linkPrs, unlinkPrs, prLinks, sharedSync } from "./ops-shared.js";

const OWNER = "izzie@acme.test";
const MATE = "ben@acme.test";
const API = "acme/api#41", REACT = "acme/react#12";
const lookup = () => ({ error: "no gh in the oracle" });

test("a link between two pull requests reaches a teammate from both sides, and so does an unlink", async () => {
  const t: Team = await team([OWNER, MATE]);
  const ledger = new Ledger();
  const step = async (what: string, fn: () => Promise<void>) => {
    await fn();
    try { await checkAlways(t, ledger); }
    catch (e) { throw new Error(`after "${what}": ${(e as Error).message}`); }
  };
  const partners = async (principal: string, pr: string) =>
    ((await prLinks(who(t, principal).repo, pr, { lookup })) as { links: { pr: string; order: string }[] }).links.map((l) => `${l.pr} ${l.order}`);

  try {
    await step("izzie links the React PR to the API PR it needs merged first", async () => {
      const r = await linkPrs(who(t, OWNER).repo, REACT, API, { needs: API }) as Record<string, unknown>;
      assert.equal(r.error, undefined, String(r.error));
      await sharedSync(who(t, OWNER).repo);
    });

    await settle(t);
    await checkSettled(t, ledger);

    await step("ben sees it from both pull requests", async () => {
      assert.deepEqual(await partners(MATE, REACT), [`${API} partner-first`]);
      assert.deepEqual(await partners(MATE, API), [`${REACT} this-first`]);
    });

    await step("ben unlinks it", async () => {
      const r = await unlinkPrs(who(t, MATE).repo, API, REACT) as Record<string, unknown>;
      assert.equal(r.error, undefined, String(r.error));
      await sharedSync(who(t, MATE).repo);
    });

    await settle(t);
    await checkSettled(t, ledger);

    await step("izzie sees it gone from both", async () => {
      assert.deepEqual(await partners(OWNER, REACT), []);
      assert.deepEqual(await partners(OWNER, API), []);
    });
  } finally {
    t.dispose();
  }
});

test("C10b: an unlink that lost the race to a teammate's answers an error, it does not throw", async () => {
  const t: Team = await team([OWNER, MATE]);
  try {
    assert.equal((await linkPrs(who(t, OWNER).repo, REACT, API) as Record<string, unknown>).error, undefined);
    await settle(t);
    await prLinks(who(t, OWNER).repo, API, { lookup });   // izzie has folded the link
    const ben = await unlinkPrs(who(t, MATE).repo, API, REACT) as Record<string, unknown>;
    assert.equal(ben.error, undefined, String(ben.error));
    // izzie has not pulled: her pre-check sees the link, the replay on ben's tip does not.
    const izzie = await unlinkPrs(who(t, OWNER).repo, API, REACT) as Record<string, unknown>;
    assert.match(String(izzie.error), /not linked/);
  } finally { t.dispose(); }
});

test("C8: a teammate's undirected link, raced against a direction, keeps the direction", async () => {
  const t: Team = await team([OWNER, MATE]);
  const ledger = new Ledger();
  try {
    const ben = await linkPrs(who(t, MATE).repo, REACT, API, { needs: API }) as Record<string, unknown>;
    assert.equal(ben.error, undefined, String(ben.error));
    // izzie has not pulled, so her clone holds no link and her act is a real write.
    const izzie = await linkPrs(who(t, OWNER).repo, REACT, API) as Record<string, unknown>;
    assert.equal(izzie.error, undefined, String(izzie.error));
    assert.equal(izzie.already, undefined, "written, not answered from her clone");
    assert.equal(izzie.needsFirst, API, "she is told the direction the record kept");
    await checkAlways(t, ledger);
    await settle(t);
    await checkSettled(t, ledger);
    for (const p of [OWNER, MATE]) {
      const links = ((await prLinks(who(t, p).repo, REACT, { lookup })) as { links: { pr: string; order: string }[] }).links;
      assert.deepEqual(links.map((l) => `${l.pr} ${l.order}`), [`${API} partner-first`], p);
    }
  } finally { t.dispose(); }
});
