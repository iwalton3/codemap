/**
 * Links between pull requests (plan 2026-11-24-pr-review-requests §3): the fold RUN on
 * hand-built events, then the ops through a real (local) sidecar. `lookup` stands in for `gh`.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { readScope } from "./eventlog.js";
import { testEvent } from "./test-events.js";
import { appendUnfolded } from "./test-door.js";
import { foldPrLinks, foldPrLinksReport, linkPrsEvent, unlinkPrsEvent, PR_LINKS_SCOPE } from "./shared-pr-links.js";
import { prLinksProjection } from "./shared-projections.js";
import { db } from "./db.js";
import { init } from "./ops.js";
import * as shared from "./ops-shared.js";
import type { Actor } from "./schema.js";
import { discard } from "./test-tmp.js";

const ana: Actor = { principal: "ana@x.com" };
const API = "acme/api#7", WEB = "acme/web#3";
let n = 0;
const ev = (kind: string, data: Record<string, unknown>) =>
  testEvent({ id: `e${String(++n).padStart(4, "0")}`, kind, subject: "s", actor: ana, data });
const rows = (events: any[]) => foldPrLinks(events).map((l) => `${l.a} ${l.b}${l.needs ? " " + l.needs : ""}`);

test("link, re-link with a direction, unlink", () => {
  assert.deepEqual(rows([ev("pr.linked", { a: API, b: WEB })]), [`${API} ${WEB}`]);
  assert.deepEqual(rows([ev("pr.linked", { a: API, b: WEB }), ev("pr.linked", { a: API, b: WEB, needs: "b" })]), [`${API} ${WEB} b`],
    "a changed direction replaces, one row");
  assert.deepEqual(rows([ev("pr.linked", { a: API, b: WEB, needs: "a" }), ev("pr.unlinked", { a: API, b: WEB })]), []);
});

test("an unlink with no link is refused; malformed pairs are refused as shapes", () => {
  const r = foldPrLinksReport([
    ev("pr.unlinked", { a: API, b: WEB }),
    ev("pr.linked", { a: WEB, b: API }),              // out of order: the writer normalizes, so this is malformed
    ev("pr.linked", { a: API, b: API }),
    ev("pr.linked", { a: "Acme/API#7", b: WEB }),     // not lowercased
    ev("pr.linked", { a: "7", b: WEB }),
    ev("pr.linked", { a: API, b: WEB, needs: "both" }),
  ]);
  assert.deepEqual(r.refused.map((x) => x.cls), ["state", "shape", "shape", "shape", "shape", "shape"]);
  assert.deepEqual(r.value, []);
});

test("the door refuses an unlink of nothing at write time; a planted one is refused on read", async () => {
  const side = mkdtempSync(join(tmpdir(), "codemap-links-"));
  try {
    await linkPrsEvent(side, ana, { a: API, b: WEB });
    const refused = await unlinkPrsEvent(side, ana, { a: API, b: "acme/web#9" });
    assert.match(String("error" in refused ? refused.error : "written"), /not linked/, "the registered door refuses it");
    await appendUnfolded(side, PR_LINKS_SCOPE, ana, "pr.unlinked", "s", { a: API, b: "acme/web#9" });
    const events = await readScope(side, PR_LINKS_SCOPE);
    assert.deepEqual(foldPrLinksReport(events).refused.map((x) => x.cls), ["state"]);
  } finally { discard(side); }
});

test("the projection round-trips the fold", () => {
  const root = mkdtempSync(join(tmpdir(), "codemap-links-db-"));
  try {
    const value = foldPrLinks([ev("pr.linked", { a: API, b: WEB, needs: "a" }), ev("pr.linked", { a: "acme/api#8", b: WEB })]);
    prLinksProjection.write(db(root), PR_LINKS_SCOPE, value);
    assert.deepEqual(JSON.parse(JSON.stringify(prLinksProjection.read(db(root), PR_LINKS_SCOPE))), JSON.parse(JSON.stringify(value)));
  } finally { discard(root); }
});

// --- the ops ---------------------------------------------------------------------------

/** Two universes on one sidecar, `acme/api` and `acme/web`, each with a GitHub origin and a commit. */
async function workspace() {
  const base = mkdtempSync(join(tmpdir(), "codemap-links-ops-"));
  const make = async (name: string) => {
    const root = join(base, name);
    mkdirSync(join(root, "src"), { recursive: true });
    mkdirSync(join(root, ".codemap"), { recursive: true });
    const git = (...a: string[]) => spawnSync("git", ["-c", "user.email=ana@x.com", "-c", "user.name=ana", ...a], { cwd: root, encoding: "utf8" }).stdout.trim();
    git("init", "-q", "-b", "main");
    git("config", "user.email", "ana@x.com"); git("config", "user.name", "ana");
    // Never fetched or pushed: only `originSlug` reads it.
    git("remote", "add", "origin", `https://github.com/Acme/${name}.git`);
    writeFileSync(join(root, "src/x.ts"), `export const ${name} = 1;\n`);
    writeFileSync(join(root, ".gitignore"), ".codemap/\n");
    writeFileSync(join(root, ".codemap", "sidecar"), join(base, "side"), "utf8");
    git("add", "-A"); git("commit", "-q", "-m", "init");
    await init(root);
    return { id: name, path: root, head: git("rev-parse", "HEAD") };
  };
  const api = await make("api"), web = await make("web");
  return { api, web, universes: [api, web], cleanup: () => discard(base) };
}

const lookup = (ref: { owner: string; repo: string; number: number }) =>
  ref.number === 404 ? { error: "gh: not found" }
    : { number: ref.number, title: `${ref.repo} change`, state: "OPEN", draft: false, url: `https://github.com/${ref.owner}/${ref.repo}/pull/${ref.number}`, headSha: "f".repeat(40) } as any;

test("a link reads from both pull requests, with the partner's title, order and review marks", async () => {
  const w = await workspace();
  try {
    const l = await shared.linkPrs(w.api.path, "7", "acme/web#3", { needs: "acme/web#3" }) as any;
    assert.equal(l.error, undefined, l.error);
    assert.deepEqual([l.a, l.b, l.needsFirst], [API, WEB, WEB], "a bare number reads against this universe's origin, lowercased");
    // The web universe marks its PR reviewed at the head the partner lookup reports.
    const m = await shared.markReviewRan(w.web.path, 3, { headSha: "f".repeat(40) }) as any;
    assert.equal(m.error, undefined, m.error);

    const fromApi = await shared.prLinks(w.api.path, "7", { universes: w.universes, lookup }) as any;
    assert.deepEqual(fromApi.links.map((x: any) => [x.pr, x.order, x.title, x.universe, x.marks.map((k: any) => k.stale)]),
      [[WEB, "partner-first", "web change", "web", [false]]]);
    const fromWeb = await shared.prLinks(w.web.path, "3", { universes: w.universes, lookup }) as any;
    assert.deepEqual(fromWeb.links.map((x: any) => [x.pr, x.order, x.marks]), [[API, "this-first", []]], "the other side sees it too");

    assert.equal((await shared.linkPrs(w.web.path, "3", "acme/api#7", { needs: "acme/web#3" }) as any).already, true, "B↔A is A↔B");
    const kept = await shared.linkPrs(w.api.path, "7", "acme/web#3") as any;
    assert.deepEqual([kept.already, kept.needsFirst], [true, WEB], "omitted keeps the direction");
    assert.equal((await shared.prLinks(w.api.path, "7", { universes: w.universes, lookup }) as any).links[0].order, "partner-first");
    await shared.linkPrs(w.api.path, "7", "acme/web#3", { needs: "together" });
    assert.equal((await shared.prLinks(w.api.path, "7", { universes: w.universes, lookup }) as any).links[0].order, "together",
      "an explicit \"together\" clears it");
  } finally { w.cleanup(); }
});

test("an unresolvable or out-of-workspace partner is kept and says what it cannot know", async () => {
  const w = await workspace();
  try {
    await shared.linkPrs(w.api.path, "7", "other/repo#404");
    const r = await shared.prLinks(w.api.path, "7", { universes: w.universes, lookup }) as any;
    assert.equal(r.links.length, 1);
    assert.equal(r.links[0].unresolved, true);
    assert.equal(r.links[0].marks, null);
    assert.match(r.links[0].marksNote, /not in this workspace/);
  } finally { w.cleanup(); }
});

test("refusals: itself, a needs that is neither, an unlink of nothing, and no GitHub origin for a bare number", async () => {
  const w = await workspace();
  try {
    assert.match(String((await shared.linkPrs(w.api.path, "7", "acme/api#7") as any).error), /itself/);
    assert.match(String((await shared.linkPrs(w.api.path, "7", WEB, { needs: "acme/web#4" }) as any).error), /neither/);
    assert.match(String((await shared.unlinkPrs(w.api.path, "7", WEB) as any).error), /not linked/);
    for (const bad of ["acme/api#0", "acme/a:pi#3", "#0"]) {
      assert.match(String((await shared.linkPrs(w.api.path, "7", bad) as any).error), /not a pull request/, `${bad} is an answer, not a throw`);
    }
    spawnSync("git", ["remote", "remove", "origin"], { cwd: w.api.path });
    assert.match(String((await shared.linkPrs(w.api.path, "7", WEB) as any).error), /no GitHub origin/);
    assert.equal((await shared.linkPrs(w.api.path, API, WEB) as any).error, undefined, "a full id needs no origin");
    assert.equal((await shared.unlinkPrs(w.api.path, WEB, API) as any).unlinked, true);
  } finally { w.cleanup(); }
});

// --- review round 1 (2026-11-24-pr-review-requests-r1) -----------------------------------

test("C8: a re-link without a direction keeps the one it has; \"together\" clears it", () => {
  assert.deepEqual(rows([ev("pr.linked", { a: API, b: WEB, needs: "b" }), ev("pr.linked", { a: API, b: WEB })]), [`${API} ${WEB} b`]);
  assert.deepEqual(rows([ev("pr.linked", { a: API, b: WEB }), ev("pr.linked", { a: API, b: WEB, needs: "b" }), ev("pr.linked", { a: API, b: WEB })]),
    [`${API} ${WEB} b`]);
  assert.deepEqual(rows([ev("pr.linked", { a: API, b: WEB, needs: "a" }), ev("pr.linked", { a: API, b: WEB, needs: "together" })]), [`${API} ${WEB}`]);
  assert.deepEqual(rows([ev("pr.linked", { a: API, b: WEB, needs: "a" }), ev("pr.unlinked", { a: API, b: WEB }), ev("pr.linked", { a: API, b: WEB })]),
    [`${API} ${WEB}`], "an unlink ends the direction with the link");
  assert.deepEqual(rows([ev("pr.linked", { a: API, b: WEB, needs: "together" })]), [`${API} ${WEB}`]);
  const last = foldPrLinks([ev("pr.linked", { a: API, b: WEB, needs: "b" }), ev("pr.linked", { a: API, b: WEB })])[0]!;
  assert.equal(last.id, `e${String(n).padStart(4, "0")}`, "the latest act's id and by stand");
});

/** Make the next write of `table` fail, as a full disk or a schema mismatch would. */
function failWrites(root: string, table: string, op: "INSERT" | "DELETE") {
  db(root).exec(`CREATE TRIGGER fail_${table} BEFORE ${op} ON ${table} BEGIN SELECT RAISE(ABORT, 'disk full'); END`);
  return () => db(root).exec(`DROP TRIGGER IF EXISTS fail_${table}`);
}

test("C10a: a link or unlink that could not be materialized is recorded, with a warning", async () => {
  const w = await workspace();
  try {
    await shared.linkPrs(w.api.path, "7", "acme/web#4");
    let undo = failWrites(w.api.path, "pr_links", "INSERT");
    try {
      const l = await shared.linkPrs(w.api.path, "7", WEB) as any;
      assert.deepEqual([l.ok, l.materialized], [true, false]);
      assert.match(l.warning, /disk full/);
    } finally { undo(); }
    await shared.linkPrs(w.api.path, "7", "acme/web#5");   // folds the scope, so the unlink's pre-check sees WEB
    undo = failWrites(w.api.path, "pr_links", "DELETE");
    try {
      const u = await shared.unlinkPrs(w.api.path, "7", WEB) as any;
      assert.deepEqual([u.ok, u.materialized], [true, false]);
      assert.match(u.warning, /disk full/);
    } finally { undo(); }
  } finally { w.cleanup(); }
});

test("C12: a failed partner lookup is asked once across reads, not once per read", async () => {
  const w = await workspace();
  try {
    await shared.linkPrs(w.api.path, "7", WEB);
    let calls = 0;
    const failing = () => { calls++; return { error: "gh: offline" }; };
    for (let i = 0; i < 2; i++) {
      const r = await shared.prLinks(w.api.path, "7", { universes: w.universes, lookup: failing }) as any;
      assert.equal(r.links[0].lookupError, "gh: offline", "the cached failure still says why");
    }
    assert.equal(calls, 1);
  } finally { w.cleanup(); }
});

test("C11: an agent reads a link over MCP with the partner's universe and marks", async () => {
  const w = await workspace();
  try {
    await shared.linkPrs(w.api.path, "7", WEB, { needs: WEB });
    await shared.markReviewRan(w.web.path, 3, { headSha: w.web.head });
    const manifest = join(w.api.path, "..", "codemap.workspace.json");
    writeFileSync(manifest, JSON.stringify({ universes: [{ id: "api", path: w.api.path, primary: true }, { id: "web", path: w.web.path }] }));
    const { rpc } = await import("./test-mcp.js");
    const [read] = await rpc(manifest, [{ name: "pr_links", arguments: { pr: "7" } }],
      { env: { CODEMAP_GH: join(w.api.path, "no-such-gh") } });
    const link = JSON.parse(read!).links?.[0];
    assert.deepEqual([link?.pr, link?.order, link?.universe, link?.marks?.length], [WEB, "partner-first", "web", 1], read!);
  } finally { w.cleanup(); }
});

test("C7b: a blocked links scope shows on the hub and the dashboard", async () => {
  const w = await workspace();
  try {
    await shared.linkPrs(w.api.path, "7", WEB);
    const n = db(w.api.path).prepare("UPDATE shared_scope SET status = 'blocked' WHERE scope = ?").run(PR_LINKS_SCOPE).changes;
    assert.equal(n, 1, "the link folded the scope here");
    const hub = await shared.sharedHub(w.api.path) as any;
    assert.deepEqual(hub.blocked.map((b: any) => b.scope), [PR_LINKS_SCOPE]);
    const { dashboard } = await import("./ops/overview.js");
    assert.equal(((await dashboard(w.api.path)) as any).review.sidecar.blocked, 1);
  } finally { w.cleanup(); }
});

// --- review round 2 (2026-11-24-pr-review-requests-r2) -----------------------------------

test("I7: a numeric `needs` over MCP is the pull request it names, not a TypeError", async () => {
  const w = await workspace();
  try {
    const { rpc } = await import("./test-mcp.js");
    const [out] = await rpc(w.api.path, [{ name: "link_prs", arguments: { a: "1", b: "acme/web#2", needs: 1 } }],
      { env: { CODEMAP_AGENT_MODEL: "claude-test", CODEMAP_GH: join(w.api.path, "no-such-gh") } });
    assert.equal(JSON.parse(out!).needsFirst, "acme/api#1", out!);
  } finally { w.cleanup(); }
});

test("I1: links and a partner's marks read from a missing sidecar say they are not authoritative", async () => {
  const w = await workspace();
  try {
    // Both universes share one sidecar path; no write has created it yet.
    const own = await shared.prLinks(w.api.path, "7", { universes: w.universes, lookup }) as any;
    assert.equal(own.scope?.status, "blocked", JSON.stringify(own));
    // A partner in a sibling universe whose sidecar is missing, linked from one that has it.
    writeFileSync(join(w.api.path, ".codemap", "sidecar"), join(w.api.path, "..", "api-side"), "utf8");
    await shared.linkPrs(w.api.path, "7", WEB);
    const r = await shared.prLinks(w.api.path, "7", { universes: w.universes, lookup }) as any;
    assert.equal(r.scope, undefined, "this universe's links are complete");
    assert.equal(r.links[0]?.marksScope?.status, "blocked", JSON.stringify(r.links[0]));
  } finally { w.cleanup(); }
});
