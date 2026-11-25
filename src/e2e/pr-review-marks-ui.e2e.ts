/**
 * The PR page's "mark reviewed" button and "Linked PRs" box, driven in a browser (plan
 * 2026-11-24-pr-review-requests §2, §3). An oracle member's repo is served: its pull request is a
 * pushed `refs/pull/N/head`, which resolves without `gh`.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { team, edit, commit, branch, pushBranch, openPr, type Team, type Member } from "../oracle.js";
import { resolvePlaywright, launchPlaywright, startServer, type Server } from "./harness.js";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const pw = resolvePlaywright();
const skip = pw ? false : "playwright not resolvable (set CODEMAP_E2E_PLAYWRIGHT)";

test("a person marks a pull request reviewed and links another to it", { skip }, async () => {
  const t: Team = await team(["ana@acme.test"]);
  let server: Server | undefined, browser: any;
  try {
    const ana = t.all[0] as Member;
    branch(ana, "feature/x", { create: true });
    edit(ana, { "src/x.ts": "export function x(n: number) {\n  return n + 1;\n}\n" });
    const head = commit(ana, "x");
    pushBranch(ana, "feature/x");
    branch(ana, "main");
    openPr(ana, 41, { branch: "feature/x" });

    server = await startServer(ana.repo);
    const u = (await (await fetch(`${server.url}/api/universes`)).json()).primary;
    browser = await launchPlaywright(pw);
    const page = await browser.newPage();
    const errors: string[] = [];
    page.on("pageerror", (e: Error) => errors.push(e.message));
    await page.goto(`${server.url}/#/u/${u}/pr/41/`);
    await page.waitForSelector("main .prmarks", { timeout: 60_000 });
    assert.match(await page.textContent("main .prmarks"), /no review marked yet/);

    await page.click("main .markrev");
    await page.waitForSelector("main .prmarks .rmark");
    const mark = await page.textContent("main .prmarks .rmark");
    assert.match(mark, new RegExp(`reviewed at ${head.slice(0, 7)} by person`));
    assert.match(mark, /0 open findings/);
    // C6's other direction: reads that succeed never render as failed.
    await page.click("main button:text-matches('^findings \\\\(')");
    await page.waitForSelector("main .prfindings");
    await page.waitForLoadState("networkidle");
    assert.doesNotMatch(await page.textContent("main") ?? "", /could not be read/);
    await page.click("main button:text-matches('^hide findings')");

    // The links box, with its server half mocked: this universe's origin is a local path, so it has
    // no owner/repo#N of its own (the real refusal is asserted first). Linking itself is
    // `pr-links.test.ts` and `oracle-pr-links.test.ts`; this is the page's wiring.
    assert.match(await page.textContent("main .prlinks"), /no GitHub origin/);
    const self = "acme/api#41", other = "codemap-e2e-none/no-such-repo#12";
    let linked = false;
    const posts: any[] = [];
    await page.route("**/api/pr/links*", (r: any) => r.fulfill({ json: { pr: self, shared: true, links: linked ? [{
      pr: other, number: 12, order: "partner-first", universe: null, unresolved: true, lookupError: "not found",
      marks: null, marksNote: "review status unknown: not in this workspace", by: "ana@acme.test", agent: false, at: "2026-11-24T00:00:00Z",
    }] : [] } }));
    for (const act of ["link_prs", "unlink_prs"]) {
      await page.route(`**/api/shared/${act}`, (r: any) => {
        posts.push({ act, ...JSON.parse(r.request().postData() ?? "{}") });
        linked = act === "link_prs";
        return r.fulfill({ json: { ok: true } });
      });
    }
    await page.reload();
    await page.waitForSelector("main .prlink-form");
    await page.fill("main .prlink-other", other);
    await page.selectOption("main .prlink-needs", "that");
    await page.click("main .prlink-add");
    await page.waitForSelector("main .prlink");
    assert.deepEqual(posts.map((p) => [p.act, p.a, p.b, p.needs]), [["link_prs", self, other, other]], "`needs` names the one to merge first");
    const row = await page.textContent("main .prlink");
    assert.match(row, /needs codemap-e2e-none\/no-such-repo#12 merged first/);
    assert.match(row, /not in this workspace/);
    await page.click("main .prlink-unlink");
    await page.waitForFunction(() => !document.querySelector("main .prlink"));
    assert.deepEqual(posts.at(-1).act, "unlink_prs");

    // C8 (owner: "Keep unless changed"): untouched, the form sends no `needs`, so a re-link keeps
    // the pair's direction; "merge together" is an explicit clear.
    const posted = async (count: number) => {
      for (let i = 0; i < 300 && posts.length < count; i++) await new Promise((r) => setTimeout(r, 50));
      assert.equal(posts.length, count, "the form posted");
      return posts.at(-1);
    };
    await page.fill("main .prlink-other", other);
    await page.click("main .prlink-add");
    assert.equal("needs" in await posted(3), false, "the dropdown untouched posts no `needs`");
    // The form clears itself after a link; fill it again only once it has.
    await page.waitForFunction(() => !!document.querySelector("main .prlink")
      && (document.querySelector("main .prlink-other") as HTMLInputElement).value === "");
    await page.fill("main .prlink-other", other);
    await page.selectOption("main .prlink-needs", "together");
    await page.click("main .prlink-add");
    assert.equal((await posted(4)).needs, "together");
    assert.deepEqual(errors, []);
    await page.close();
  } finally { await browser?.close(); server?.stop(); t.dispose(); }
});

test("C6: a read that failed says so, it does not render as nothing", { skip }, async () => {
  const t: Team = await team(["ana@acme.test"]);
  let server: Server | undefined, browser: any;
  try {
    const ana = t.all[0] as Member;
    branch(ana, "feature/x", { create: true });
    edit(ana, { "src/x.ts": "export function x(n: number) {\n  return n + 1;\n}\n" });
    commit(ana, "x");
    pushBranch(ana, "feature/x");
    branch(ana, "main");
    openPr(ana, 41, { branch: "feature/x" });
    server = await startServer(ana.repo);
    const u = (await (await fetch(`${server.url}/api/universes`)).json()).primary;
    browser = await launchPlaywright(pw);
    const page = await browser.newPage();
    const fail = (path: string, body?: unknown) => page.route((url: URL) => url.pathname === path,
      (r: any) => body ? r.fulfill({ json: body }) : r.fulfill({ status: 500, body: "boom" }));
    await fail("/api/pr/marks");
    await fail("/api/pr/links");
    await fail("/api/shared");
    await fail("/api/pr/findings");
    await page.goto(`${server.url}/#/u/${u}/pr/41/`);
    await page.waitForSelector("main .prmarks", { timeout: 60_000 });
    assert.match(await page.textContent("main .prmarks"), /review marks could not be read: HTTP 500/);
    assert.match(await page.textContent("main .prlinks") ?? "", /linked pull requests could not be read: HTTP 500/);
    await page.click("main button:text-matches('^findings \\\\(')");
    // The off-story read starts when the panel opens, so wait for its answer, not the panel.
    await page.waitForSelector("main .prfindings:has-text('off this pull request')");
    const panel = await page.textContent("main .prfindings");
    assert.match(panel, /the team's findings could not be read: HTTP 500/);
    assert.match(panel, /findings off this pull request's code could not be read: HTTP 500/);
    assert.doesNotMatch(panel, /No findings raised/);

    // An answer that is an error is a failure too, not an empty list.
    await page.unroute((url: URL) => url.pathname === "/api/pr/marks");
    await fail("/api/pr/marks", { error: "not a pull request" });
    await page.reload();
    await page.waitForSelector("main .prmarks");
    assert.match(await page.textContent("main .prmarks"), /review marks could not be read: not a pull request/);
    await page.close();
  } finally { await browser?.close(); server?.stop(); t.dispose(); }
});

// --- review round 2 (2026-11-24-pr-review-requests-r2), I1 -------------------------------

test("I1: marks read from a missing sidecar say \"not authoritative\", not \"no review marked yet\"", { skip }, async () => {
  const t: Team = await team(["ana@acme.test"]);
  let server: Server | undefined, browser: any;
  try {
    const ana = t.all[0] as Member;
    branch(ana, "feature/x", { create: true });
    edit(ana, { "src/x.ts": "export function x(n: number) {\n  return n + 1;\n}\n" });
    commit(ana, "x");
    pushBranch(ana, "feature/x");
    branch(ana, "main");
    openPr(ana, 41, { branch: "feature/x" });
    // Blocked for real: the configured sidecar is not there. Nothing writes after this, or the
    // write would create it.
    const missing = join(ana.repo, "not-cloned-yet");
    writeFileSync(join(ana.repo, ".codemap", "sidecar"), missing);

    server = await startServer(ana.repo);
    const u = (await (await fetch(`${server.url}/api/universes`)).json()).primary;
    browser = await launchPlaywright(pw);
    const page = await browser.newPage();
    await page.goto(`${server.url}/#/u/${u}/pr/41/`);
    await page.waitForSelector("main .prmarks", { timeout: 60_000 });
    await page.waitForSelector("main .prhead .blocked");
    const head = await page.textContent("main .prhead");
    assert.match(head, /not authoritative/);
    assert.doesNotMatch(head, /no review marked yet/);
    assert.equal(existsSync(missing), false, "the page load made no sidecar, so the scope stayed blocked");
    await page.close();
  } finally { await browser?.close(); server?.stop(); t.dispose(); }
});

test("I1: a blocked links scope and a blocked partner say so in the links box", { skip }, async () => {
  const t: Team = await team(["ana@acme.test"]);
  let server: Server | undefined, browser: any;
  try {
    const ana = t.all[0] as Member;
    branch(ana, "feature/x", { create: true });
    edit(ana, { "src/x.ts": "export function x(n: number) {\n  return n + 1;\n}\n" });
    commit(ana, "x");
    pushBranch(ana, "feature/x");
    branch(ana, "main");
    openPr(ana, 41, { branch: "feature/x" });
    server = await startServer(ana.repo);
    const u = (await (await fetch(`${server.url}/api/universes`)).json()).primary;
    browser = await launchPlaywright(pw);
    const page = await browser.newPage();
    // Mocked: a GitHub-origin page would reach the network. `tsc -p web` ties these field names
    // to the op through `ApiMap`.
    const scope = { status: "blocked", diagnostic: { reason: "sidecar-missing", detail: "the configured sidecar is not at /nowhere", evidence: ["/nowhere"] } };
    await page.route((url: URL) => url.pathname === "/api/pr/links", (r: any) => r.fulfill({ json: { pr: "acme/api#41", shared: true, scope, links: [{
      pr: "acme/web#3", number: 3, order: "together", universe: "web", unresolved: true, lookupError: "offline", title: null, state: null,
      draft: false, url: null, marks: [], marksScope: scope, marksNote: null, by: "ana@acme.test", agent: false, at: "2026-11-24T00:00:00Z",
    }] } }));
    await page.goto(`${server.url}/#/u/${u}/pr/41/`);
    await page.waitForSelector("main .prlink", { timeout: 60_000 });
    const box = await page.textContent("main .prlinks");
    assert.match(box, /not authoritative/, "the links scope");
    assert.match(await page.textContent("main .prlink"), /review status not authoritative/, "the partner's marks");
    assert.doesNotMatch(box, /not reviewed|none — link/);
    await page.close();
  } finally { await browser?.close(); server?.stop(); t.dispose(); }
});
