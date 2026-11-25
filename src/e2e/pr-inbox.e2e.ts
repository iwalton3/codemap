/**
 * The PR inbox as a landing page, and its ordering.
 *
 * `/api/prs` is answered by the browser (`page.route`), so no `gh` is needed. What is NOT
 * faked is `views.prs`: it is the server's `originSlug`, so the fixture's origin is set to a
 * github.com URL — a `--local` clone's origin is a path and would read as "no inbox".
 */

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolvePlaywright, launchPlaywright, startServer, makeFixture, type Server, type Fixture } from "./harness.js";

const pw = resolvePlaywright();

const PRS = {
  truncated: false,
  prs: [
    { number: 11, title: "eleven", author: "bo", createdAt: "2026-11-01T00:00:00Z", updatedAt: "2026-11-20T00:00:00Z" },
    { number: 12, title: "twelve", author: "al", createdAt: "2026-11-03T00:00:00Z", updatedAt: "2026-11-05T00:00:00Z" },
    { number: 13, title: "thirteen", author: "bo", createdAt: "2026-11-02T00:00:00Z", updatedAt: "2026-11-10T00:00:00Z" },
  ].map((p) => ({ ...p, url: "", baseRef: "main", headRef: `b${p.number}`, baseSha: "a", headSha: "b", draft: false,
    state: "OPEN", additions: 1, deletions: 1, changedFiles: 1, commits: 0, source: "gh" })),
};

describe("PR inbox: landing page and ordering", { skip: pw ? false : "playwright not resolvable (set CODEMAP_E2E_PLAYWRIGHT)" }, () => {
  let gh: Fixture, plain: Fixture, ghServer: Server, plainServer: Server, browser: any;

  before(async () => {
    gh = await makeFixture();
    spawnSync("git", ["remote", "add", "origin", "https://github.com/acme/fixture.git"], { cwd: gh.root });
    plain = await makeFixture();
    ghServer = await startServer(gh.root);
    plainServer = await startServer(plain.root);
    browser = await launchPlaywright(pw);
  });
  after(async () => {
    await browser?.close();
    ghServer?.stop(); plainServer?.stop();
    gh?.cleanup(); plain?.cleanup();
  });

  const rowNumbers = (page: any) => page.$$eval("main .prrow .prnum", (els: Element[]) => els.map((e) => e.textContent));

  test("/ lands on the PR inbox of a universe with a GitHub origin", async () => {
    const page = await browser.newPage();
    try {
      await page.route("**/api/prs*", (r: any) => r.fulfill({ json: PRS }));
      await page.goto(`${ghServer.url}/#/`);
      await page.waitForFunction((u: string) => location.hash === `#/u/${u}/prs/`, gh.universe, { timeout: 15_000 });
      await page.waitForSelector("main .prrow");
    } finally { await page.close(); }
  });

  test("/ lands on the dashboard of a universe without one", async () => {
    const page = await browser.newPage();
    try {
      await page.goto(`${plainServer.url}/#/`);
      await page.waitForFunction((u: string) => location.hash === `#/u/${u}/`, plain.universe, { timeout: 15_000 });
    } finally { await page.close(); }
  });

  test("the inbox orders, groups, and remembers the choice", async () => {
    const page = await browser.newPage();
    try {
      await page.route("**/api/prs*", (r: any) => r.fulfill({ json: PRS }));
      await page.goto(`${ghServer.url}/#/u/${gh.universe}/prs/`);
      await page.waitForSelector("main .prrow");
      assert.deepEqual(await rowNumbers(page), ["#12", "#13", "#11"], "default is newest created");
      assert.equal(await page.getAttribute("main .todash", "href"), `#/u/${gh.universe}/`, "the dashboard is one click from the landing page");
      await page.selectOption("main .prorder-sel", "created-asc");
      await page.waitForFunction(() => document.querySelector("main .prrow .prnum")?.textContent === "#11");
      assert.deepEqual(await rowNumbers(page), ["#11", "#13", "#12"]);
      await page.check("main .prorder-group");
      await page.waitForSelector("main .prgroup");
      assert.deepEqual(await page.$$eval("main .prgroup-author", (els: Element[]) => els.map((e) => e.textContent)), ["al", "bo"]);
      assert.deepEqual(await rowNumbers(page), ["#12", "#11", "#13"]);
      await page.reload();
      await page.waitForSelector("main .prgroup");
      assert.deepEqual(await rowNumbers(page), ["#12", "#11", "#13"], "the choice survives a reload");
    } finally { await page.close(); }
  });

  test("a capped list never states the cap as the open count", async () => {
    const page = await browser.newPage();
    try {
      await page.route("**/api/prs*", (r: any) => r.fulfill({ json: { ...PRS, truncated: true } }));
      await page.goto(`${ghServer.url}/#/u/${gh.universe}/prs/`);
      await page.waitForSelector("main .prrow");
      const crumb = await page.textContent("main .crumbs");
      assert.doesNotMatch(crumb, /·\s*3 open/, "3 is the cap here, not how many are open");
      assert.match(crumb, /more than 3 open/);
      assert.match(crumb, /showing the 3 newest/);
    } finally { await page.close(); }
  });

  test("an inbox whose gh call fails links to the dashboard", async () => {
    const page = await browser.newPage();
    try {
      await page.route("**/api/prs*", (r: any) => r.fulfill({ json: { error: "gh pr list failed: not logged in" } }));
      await page.goto(`${ghServer.url}/#/u/${gh.universe}/prs/`);
      await page.waitForSelector("main .prs-unavailable");
      assert.match(await page.textContent("main .prs-unavailable"), /not logged in/);
      assert.equal(await page.getAttribute("main .prs-unavailable a", "href"), `#/u/${gh.universe}/`);
    } finally { await page.close(); }
  });
});

// --- review round 2 (2026-11-24-pr-review-requests-r2), I1 -------------------------------

test("I1: an inbox whose review marks come from a missing sidecar says they are not authoritative", {
  skip: !pw ? "playwright not resolvable (set CODEMAP_E2E_PLAYWRIGHT)" : process.platform === "win32" ? "a fake `gh` cannot be a script on Windows" : false,
}, async () => {
  // Nothing mocked: a stub `gh` answers `gh pr list`, and the configured sidecar is not there.
  const dir = mkdtempSync(join(tmpdir(), "codemap-inbox-gh-"));
  const bin = join(dir, "gh"), list = join(dir, "list.json");
  writeFileSync(list, JSON.stringify([{ number: 41, url: "", title: "forty-one", author: { login: "ana" }, baseRefName: "main", headRefName: "x",
    baseRefOid: "0".repeat(40), headRefOid: "1".repeat(40), isDraft: false, state: "OPEN", createdAt: "2026-11-24T00:00:00Z",
    updatedAt: "2026-11-24T00:00:00Z", additions: 1, deletions: 0, changedFiles: 1 }]));
  writeFileSync(bin, `#!/bin/sh\n[ "$1" = --version ] && exit 0\n[ "$2" = list ] && exec cat '${list}'\nexit 1\n`); chmodSync(bin, 0o755);
  const fx = await makeFixture();
  spawnSync("git", ["remote", "add", "origin", "https://github.com/acme/fixture.git"], { cwd: fx.root });
  writeFileSync(join(fx.root, ".codemap", "sidecar"), join(fx.root, "not-cloned-yet"));
  const was = process.env.CODEMAP_GH;
  let server: Server | undefined, browser: any;
  try {
    process.env.CODEMAP_GH = bin;   // inherited by the server it starts
    server = await startServer(fx.root);
    browser = await launchPlaywright(pw);
    const page = await browser.newPage();
    await page.goto(`${server.url}/#/u/${fx.universe}/prs/`);
    await page.waitForSelector("main .prrow", { timeout: 30_000 });
    assert.match(await page.textContent("main"), /not authoritative/);
    await page.close();
  } finally {
    if (was === undefined) delete process.env.CODEMAP_GH; else process.env.CODEMAP_GH = was;
    await browser?.close(); server?.stop(); fx.cleanup(); rmSync(dir, { recursive: true, force: true });
  }
});
