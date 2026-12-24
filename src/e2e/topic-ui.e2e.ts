/**
 * The topic page in a browser: a real walkthrough renders, a chapter signs and stays signed
 * across a reload (the walk's own history, not a cached click), and the snapshot picker
 * moves between walks with each keeping its own sign-off state. Prose and summaries are the
 * team's text and render as untrusted markdown; a finding's link lands focused.
 */
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { resolvePlaywright, launchPlaywright, startServer, watchErrors, type Server } from "./harness.js";
import { discard } from "../test-tmp.js";

const pw = resolvePlaywright();

/** Markdown links need no HTML, so escaping it does not stop a script URL. */
const JS = "javascript:void(window.__xss=2)";
const LINKS = [
  `[bad-plain](${JS})`, `[bad-case](JaVaScRiPt:void(window.__xss=2))`, `[bad-entity](javascript&#58;void(window.__xss=2))`,
  `[bad-ref][r]`, `[bad-data](data:text/html,x)`, `[bad-vb](vbscript:x)`, `![bad-img](${JS})`,
  `[ok-web](https://example.com/a?b=1&c=2)`, `[ok-mail](mailto:a@example.com)`, `[ok-page](#/u/x)`, `[ok-file](docs/a.md)`,
].join(" ") + `\n\n[r]: ${JS}\n\nreturns List<Fee> & more\n\n\`\`\`js\nconst a = '<img src=x onerror="window.__xss=3">';\n\`\`\``;

describe("review topic page", { skip: pw ? false : "playwright not resolvable (set CODEMAP_E2E_PLAYWRIGHT)" }, () => {
  let root: string, side: string, server: Server, browser: any, universe: string, walk1: string, walk2: string, findingId: string;

  before(async () => {
    root = mkdtempSync(join(tmpdir(), "codemap-tui-"));
    side = mkdtempSync(join(tmpdir(), "codemap-tui-side-"));
    const git = (...a: string[]) => spawnSync("git", a, { cwd: root });
    git("init", "-q", "-b", "main");
    git("config", "user.email", "izzie@x.com"); git("config", "user.name", "izzie");
    mkdirSync(join(root, ".codemap"), { recursive: true });
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(join(root, "src", "fees.ts"), "export class Fees {\n  calc(c: number) {\n    return c * 2;\n  }\n}\n");
    writeFileSync(join(root, ".codemap", "sidecar"), side, "utf8");
    writeFileSync(join(root, ".gitignore"), ".codemap/\n");
    git("add", "-A"); git("commit", "-qm", "seed");

    const ops = await import("../ops.js");
    await ops.init(root);
    const { readAnchorStore } = await import("../store.js");
    const fees = (await readAnchorStore(root)).anchors.find((a) => a.symbolPath.at(-1) === "Fees")!.id;
    await ops.topicDefine(root, { slug: "fees", title: "Fee rules", selector: { paths: ["src/fees.ts"] } });
    // Prose arrives through the team's sidecar: HTML in it is text, never markup (R2).
    const features = [{ title: "Fees", summary: "how a **fee** is computed", chapters: [{ title: "the class", blocks: [
      { kind: "prose" as const, text: 'Read the class; calc is the whole rule. <b>bold-probe</b> <img src=x onerror="window.__xss=1">\n\n' + LINKS },
      { kind: "symbol" as const, anchorId: fees }] }] }];
    walk1 = ((await ops.topicWalkthroughSet(root, "fees", features)) as { walk: string }).walk;
    walk2 = ((await ops.topicWalkthroughSet(root, "fees", features, { whole: true })) as { walk: string }).walk;
    const calc = (await readAnchorStore(root)).anchors.find((a) => a.symbolPath.at(-1) === "calc")!.id;
    const f = await ops.reportDefect(root, {
      context: { kind: "topic", topic: "fees", walk: walk1 }, targetKind: "anchor", targetId: calc,
      text: "calc doubles where it should add", comment: "calc doubles the amount",
    }) as { id?: string; error?: string };
    assert.equal(f.error, undefined, String(f.error));
    findingId = f.id!;
    // An indicator: the page must render its banners, which once threw on every load that had one.
    await ops.topicRevise(root, "fees", { selector: { paths: ["src/fees.ts", "src/more.ts"] } });

    server = await startServer(root);
    browser = await launchPlaywright(pw);
    universe = (await (await fetch(`${server.url}/api/universes`)).json()).primary;
  });

  after(async () => {
    await browser?.close();
    server?.stop();
    discard(root); discard(side);
  });

  test("a link in untrusted prose cannot run a script, and an ordinary one still works", async () => {
    const page = await browser.newPage();
    try {
      await page.goto(`${server.url}/#/u/${universe}/topic/fees/?walk=${walk1}`, { waitUntil: "networkidle" });
      await page.waitForSelector("main .wkprose a", { timeout: 15_000 });
      const links: { text: string; href: string | null; protocol: string }[] = await page.$$eval("main .wkprose a",
        (as: any[]) => as.map((a) => ({ text: a.textContent, href: a.getAttribute("href"), protocol: a.protocol })));
      const href = (text: string) => links.find((l) => l.text === text)?.href;
      assert.equal(href("ok-web"), "https://example.com/a?b=1&c=2");
      assert.equal(href("ok-mail"), "mailto:a@example.com");
      assert.equal(href("ok-page"), "#/u/x");
      assert.equal(href("ok-file"), "docs/a.md");
      for (const l of links) assert.ok(["http:", "https:", "mailto:", ":", ""].includes(l.protocol), `${l.text}: ${l.href}`);
      assert.deepEqual(links.filter((l) => l.text.startsWith("bad-")), [], "an address that is no web page or mail is no link");
      const prose = await page.textContent("main .wkprose");
      for (const text of ["bad-plain", "bad-case", "bad-entity", "bad-ref", "bad-data", "bad-vb", "bad-img"]) assert.match(prose, new RegExp(text), `${text} keeps its text`);
      assert.equal(await page.locator("main .wkprose img").count(), 0, "an image source too");
      assert.match(prose, /returns List<Fee> & more/, "a type parameter is not a tag, and & is shown once");
      assert.equal(await page.locator("main .wkprose pre code .hljs-keyword").count(), 1, "a fenced block is highlighted");
      assert.match(await page.textContent("main .wkprose pre"), /<img src=x onerror/, "and its text escaped");
      assert.equal(await page.evaluate(() => (window as any).__xss), undefined, "nothing ran");
    } finally { await page.close(); }
  });

  test("a chapter signed in walk 1 stays signed there across a reload, and walk 2 has its own state", async () => {
    const page = await browser.newPage();
    const { errors } = watchErrors(page);
    try {
      const open = async (walk: string) => {
        await page.goto(`${server.url}/#/u/${universe}/topic/fees/?walk=${walk}`, { waitUntil: "networkidle" });
        await page.waitForFunction(() => !document.querySelector("main .loading"), null, { timeout: 15_000 });
      };
      await open(walk1);
      assert.match(await page.textContent("main"), /Fee rules/);
      assert.match(await page.textContent("main"), /calc is the whole rule/, "prose renders between symbols");
      assert.equal(await page.locator("main .dnav a").count(), 2, "the snapshot picker lists both walks");
      assert.match(await page.textContent("main"), /selector changed/i, "the indicator banner renders");

      assert.match(await page.textContent("main .wkprose"), /<b>bold-probe<\/b>/, "prose HTML renders as text");
      assert.equal(await page.evaluate(() => (window as any).__xss), undefined, "and never runs");
      assert.equal(await page.textContent("main .wkfsummary strong"), "fee", "a summary is markdown");

      // The class covers calc: the chapter accounts for both, and signing it signs both.
      const head = page.locator("main .wkchapter .prchead");
      assert.match(await head.textContent(), /0\/2 signed/);
      await page.locator("main .wkchapter .wkacts button", { hasText: "sign all" }).click();
      await page.waitForFunction(() => /2\/2 signed/.test(document.querySelector("main .wkchapter .prchead")?.textContent ?? ""), null, { timeout: 15_000 });

      await open(walk1);
      assert.match(await head.textContent(), /2\/2 signed/, "read back from the walk's history");
      await open(walk2);
      assert.match(await head.textContent(), /0\/2 signed/, "walk 2 never signed anything");

      // A finding's link lands on the shared page with it focused, whatever the default filter (R7).
      await page.locator(`main a`, { hasText: findingId }).click();
      await page.waitForSelector(`.frow[data-f="${findingId}"].ffocus`, { timeout: 15_000 });
      assert.deepEqual(errors, []);
    } finally { await page.close(); }
  });
});
