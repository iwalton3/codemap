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
