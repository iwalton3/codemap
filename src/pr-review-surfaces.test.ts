/**
 * One branch mark carried onto a pull request, and one directed link, read back from every
 * surface: the PR page's API, the hub's row, and MCP. They must agree on who reviewed what and
 * which partner merges first (review round 2026-11-24-pr-review-requests-r1, the goal's measure:
 * "every mark and link reads back the same on every surface").
 *
 * `stale` is not compared: the page passes its head and MCP has none offline, so it differs on
 * purpose. Nothing here reaches GitHub — `CODEMAP_GH` points every spawned `gh` nowhere.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:net";
import { init } from "./ops.js";
import * as shared from "./ops-shared.js";
import { rpc } from "./test-mcp.js";
import { discard } from "./test-tmp.js";

async function workspace() {
  const base = mkdtempSync(join(tmpdir(), "codemap-surfaces-"));
  const make = async (name: string) => {
    const root = join(base, name);
    mkdirSync(join(root, "src"), { recursive: true });
    mkdirSync(join(root, ".codemap"), { recursive: true });
    const git = (...a: string[]) => spawnSync("git", ["-c", "user.email=ana@x.com", "-c", "user.name=ana", ...a], { cwd: root, encoding: "utf8" }).stdout.trim();
    git("init", "-q", "-b", "main");
    git("config", "user.email", "ana@x.com"); git("config", "user.name", "ana");
    git("remote", "add", "origin", `https://github.com/acme/${name}.git`);   // never fetched
    writeFileSync(join(root, "src/x.ts"), `export const ${name} = 1;\n`);
    writeFileSync(join(root, ".gitignore"), ".codemap/\n");
    writeFileSync(join(root, ".codemap", "sidecar"), join(base, "side"), "utf8");
    git("add", "-A"); git("commit", "-q", "-m", "init");
    git("branch", "feature");
    await init(root);
    return { id: name, path: root, head: git("rev-parse", "HEAD") };
  };
  const api = await make("api"), web = await make("web");
  const manifest = join(base, "codemap.workspace.json");
  writeFileSync(manifest, JSON.stringify({ universes: [{ id: "api", path: api.path, primary: true }, { id: "web", path: web.path }] }));
  return { api, web, manifest, noGh: join(base, "no-such-gh"), cleanup: () => discard(base) };
}

const freePort = () => new Promise<number>((ok) => {
  const s = createServer().listen(0, () => { const p = (s.address() as { port: number }).port; s.close(() => ok(p)); });
});

async function serve(target: string, env: Record<string, string>) {
  const port = await freePort();
  const child = spawn(process.execPath, [resolve("dist/serve.js"), target, String(port)], { stdio: "ignore", env: { ...process.env, ...env } });
  const url = `http://localhost:${port}`;
  for (const deadline = Date.now() + 20_000; ;) {
    if (child.exitCode !== null) throw new Error(`serve.js exited early (${child.exitCode})`);
    try { if ((await fetch(`${url}/api/universes`)).ok) break; } catch { /* not listening yet */ }
    if (Date.now() > deadline) { child.kill("SIGKILL"); throw new Error("serve.js did not become ready"); }
    await new Promise((r) => setTimeout(r, 100));
  }
  const get = async (path: string) => (await fetch(url + path)).json() as Promise<any>;
  // Resolve on exit: the server holds the store open, and Windows cannot delete it until then.
  const stop = () => new Promise<void>((ok) => { if (child.exitCode !== null) return ok(); child.on("exit", () => ok()); child.kill(); });
  return { get, stop };
}

const marksSeen = (marks: any[]) => marks.map((m) => `${m.by} ${m.agent ? "agent" : "person"} ${m.target} ${m.headSha}`).sort();
const linksSeen = (links: any[]) => links.map((l) => `${l.pr} ${l.order} ${l.universe}`).sort();

test("a carried branch mark and a directed link read the same on the PR page, the hub and MCP", async () => {
  const w = await workspace();
  let server: Awaited<ReturnType<typeof serve>> | undefined;
  try {
    const m = await shared.markReviewRan(w.api.path, "branch:feature", { headSha: w.api.head }) as any;
    assert.equal(m.error, undefined, m.error);
    await shared.linkReviewOp(w.api.path, "41", "feature");
    const l = await shared.linkPrs(w.api.path, "41", "acme/web#3", { needs: "acme/web#3" }) as any;
    assert.equal(l.error, undefined, l.error);

    server = await serve(w.manifest, { CODEMAP_GH: w.noGh });
    const page = await server.get(`/api/pr/marks?u=api&pr=41&head=${w.api.head}`);
    const pageLinks = await server.get(`/api/pr/links?u=api&pr=41`);
    const hub = await server.get(`/api/shared/hub?u=api`);
    await server.stop(); server = undefined;
    const [mcpMarks, mcpLinks] = await rpc(w.manifest, [
      { name: "pr_review_marks", arguments: { pr: "41" } },
      { name: "pr_links", arguments: { pr: "41" } },
    ], { env: { CODEMAP_GH: w.noGh } });

    const expectMarks = [`ana@x.com person branch:feature ${w.api.head}`];
    assert.deepEqual(marksSeen(page.marks), expectMarks, "the PR page");
    assert.deepEqual(marksSeen(JSON.parse(mcpMarks!).marks), expectMarks, `MCP: ${mcpMarks}`);
    assert.equal(hub.prs?.find((p: any) => p.pr === "41")?.marks, expectMarks.length, "the hub's row for the pull request");

    const expectLinks = ["acme/web#3 partner-first web"];
    assert.deepEqual(linksSeen(pageLinks.links), expectLinks, "the PR page");
    assert.deepEqual(linksSeen(JSON.parse(mcpLinks!).links ?? []), expectLinks, `MCP: ${mcpLinks}`);
  } finally { await server?.stop(); w.cleanup(); }
});

// --- review round 2 (2026-11-24-pr-review-requests-r2), I5 ------------------------------
//
// Which `gh` waits get the web server's 8 s, and which keep the full 120 s. Each stub answers
// `--version` (so `gh` is available) and otherwise sleeps; `exec` makes the timeout kill the
// sleep itself. PR numbers are unique to these tests: a failed lookup is cached suite-wide.

import { chmodSync } from "node:fs";
import { fetchPrMeta, prTriage, useServeGhTimeout, clearServeGhTimeout } from "./pr.js";
import { prsFor } from "./ops/pr.js";

const NO_SCRIPT_GH = process.platform === "win32" && "a fake `gh` cannot be a script on Windows";

/** A `gh` that sleeps `seconds`, with `CODEMAP_GH` pointing at it for the duration of `body`. */
async function withSleepingGh<T>(seconds: number, body: (bin: string) => Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), "codemap-slow-gh-"));
  const bin = join(dir, "gh");
  writeFileSync(bin, `#!/bin/sh\n[ "$1" = --version ] && exit 0\nexec sleep ${seconds}\n`); chmodSync(bin, 0o755);
  const was = process.env.CODEMAP_GH;
  process.env.CODEMAP_GH = bin;
  try { return await body(bin); }
  finally { if (was === undefined) delete process.env.CODEMAP_GH; else process.env.CODEMAP_GH = was; discard(dir); }
}

async function timed<T>(f: () => Promise<T> | T): Promise<{ ms: number; value: T }> {
  const t0 = Date.now(); const value = await f(); return { ms: Date.now() - t0, value };
}

test("I5: in the web server, the inbox and a partner lookup give up on a hung gh after 8 s, and say so", { skip: NO_SCRIPT_GH }, async () => {
  const w = await workspace();
  useServeGhTimeout();
  try {
    await shared.linkPrs(w.api.path, "9101", "acme/web#9102");
    await withSleepingGh(15, async () => {
      const inbox = await timed(() => prsFor(w.api.path));
      assert.match(String((inbox.value as any).error), /timed out/, JSON.stringify(inbox.value));
      assert.ok(inbox.ms < 12_000, `the inbox waited ${inbox.ms} ms`);
      const links = await timed(() => shared.prLinks(w.api.path, "9101"));
      const partner = (links.value as any).links?.[0];
      assert.equal(partner?.unresolved, true, JSON.stringify(links.value));
      assert.match(String(partner?.lookupError), /timed out/);
      assert.ok(links.ms < 12_000, `the partner lookup waited ${links.ms} ms`);
    });
  } finally { clearServeGhTimeout(); w.cleanup(); }
});

test("I5: the served PR page's own lookup gives up after 8 s", { skip: NO_SCRIPT_GH }, async () => {
  const w = await workspace();
  let server: Awaited<ReturnType<typeof serve>> | undefined;
  try {
    await withSleepingGh(15, async (bin) => {
      server = await serve(w.manifest, { CODEMAP_GH: bin });
      const story = await timed(() => server!.get(`/api/pr/story?u=api&pr=9103&fetch=0`));
      assert.match(String(story.value.error), /timed out/, JSON.stringify(story.value));
      assert.ok(story.ms < 12_000, `the PR page waited ${story.ms} ms`);
    });
  } finally { await server?.stop(); w.cleanup(); }
});

test("I5: a fresh read in the server, and every read outside it, wait the full time", { skip: NO_SCRIPT_GH }, async () => {
  const w = await workspace();
  try {
    await shared.linkPrs(w.api.path, "9104", "acme/web#9105");
    await withSleepingGh(9, async () => {
      useServeGhTimeout();
      try {
        const fresh = await timed(() => fetchPrMeta({ owner: "acme", repo: "api", number: 9106 }, { fresh: true }));
        assert.doesNotMatch(JSON.stringify(fresh.value), /timed out/, "the publish path's head check is never shortened");
        assert.ok(fresh.ms >= 9_000, `the fresh read gave up after ${fresh.ms} ms`);
      } finally { clearServeGhTimeout(); }
      // The setting is off: the CLI and MCP.
      const triage = await timed(() => prTriage(w.api.path, "9107", { fetch: false }));
      assert.doesNotMatch(JSON.stringify(triage.value), /timed out/);
      assert.ok(triage.ms >= 9_000, `prTriage gave up after ${triage.ms} ms`);
      const links = await timed(() => shared.prLinks(w.api.path, "9104"));
      assert.doesNotMatch(JSON.stringify(links.value), /timed out/);
      assert.ok(links.ms >= 9_000, `pr_links gave up after ${links.ms} ms`);
    });
  } finally { w.cleanup(); }
});
