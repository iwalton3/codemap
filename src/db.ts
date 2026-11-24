/**
 * SQLite backing store (node:sqlite, zero-dep). One DB per universe at
 * `<root>/.codemap/codemap.db`, gitignored so it never pollutes a branch/PR diff.
 *
 * Anchors are keyed by `ref` — `@work` is the live/working index (what the app
 * reads today); committed shas will be cached here for branch-diff (Phase 2), so
 * a commit maps to an immutable anchor snapshot and stale data is never lost.
 *
 * On first open, any pre-existing JSON `.codemap/` is imported so no map is lost.
 */

import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, existsSync, writeFileSync, renameSync, rmSync, statSync } from "node:fs";
import { mkdirSync } from "node:fs";
import { join, sep } from "node:path";
import { randomBytes } from "node:crypto";
import { admitStore } from "./store-door.js";

export const WORK_REF = "@work";
/**
 * Where an anchor goes when the tree no longer has it but somebody's work still
 * points at it.
 *
 * Reserved like `@work`, and deliberately NOT a snapshot: a snapshot is a cache of
 * a commit and can be rebuilt or dropped, whereas this is the last surviving record
 * of what a finding was about. Nothing a human wrote should be able to disappear
 * because a machine re-read the tree.
 */
export const ORPHAN_REF = "@orphan";

const cache = new Map<string, DatabaseSync>();

export function db(root: string): DatabaseSync {
  let d = cache.get(root);
  if (d) return d;
  admitStore(root);
  const dir = join(root, ".codemap");
  mkdirSync(dir, { recursive: true });
  // Ensure the whole .codemap/ is git-ignored (DB must not be tracked).
  const gi = join(dir, ".gitignore");
  if (!existsSync(gi)) writeFileSync(gi, "# codemap store — never commit; regenerate with `codemap init`\n*\n");
  d = new DatabaseSync(join(dir, "codemap.db"));
  d.exec("PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;");
  try { upgrade(root, d); } catch (e) { d.close(); throw e; }
  pruneBackups(dir);
  cache.set(root, d);
  return d;
}

function runMigrations(root: string, d: DatabaseSync): void {
  migrate(d);
  importLegacy(root, d);
  migrateNodesToVersions(d);
  migrateTriageBlob(d);
  migrateBugsBlob(d);
  migrateWalkthroughBlob(d);
  compactLegacySnapshots(d);
  dropRetiredQueueItems(d);
}

/** How long a pre-upgrade copy of the store is kept. */
export const BACKUP_RETENTION_MS = 2 * 24 * 60 * 60 * 1000;
export const BACKUP_DIR = "backups";

/**
 * Run the migrations, copying the store first whenever they would change it.
 *
 * An upgrade can be one-way: the snapshot compaction leaves a store an older build reads
 * as holding EMPTY snapshots, so its diffs silently report nothing. The copy is the way
 * back (owner, 2026-09-19: a backup on every migration that is not a no-op, kept 2 days).
 *
 * Whether they would change it is found by running them inside a savepoint and comparing
 * the schema and `total_changes()` — so a future migration is covered without anyone
 * having to remember a version number. That is why every migration's transaction is
 * `tx`, a savepoint: a raw BEGIN inside the probe throws.
 */
function upgrade(root: string, d: DatabaseSync): void {
  // A new store has nothing to lose, and a legacy JSON import leaves its JSON in place.
  if (!d.prepare("SELECT 1 FROM sqlite_master LIMIT 1").get()) { runMigrations(root, d); return; }
  const shape = () => {
    const schema = (d.prepare("SELECT type, name, sql FROM sqlite_master ORDER BY type, name").all() as { sql: string | null }[])
      .map((r) => JSON.stringify(r)).join("\n");
    const changes = (d.prepare("SELECT total_changes() n").get() as { n: number }).n;
    return `${changes}\0${schema}`;
  };
  const before = shape();
  // BEGIN IMMEDIATE, not SAVEPOINT: this probe RUNS the migrations, so it reads and then
  // writes, and a deferred transaction doing that fails with `SQLITE_BUSY_SNAPSHOT` —
  // which `busy_timeout` cannot wait out. A second process opening the same store at the
  // same moment now waits for this one instead of throwing `database is locked`.
  d.exec("BEGIN IMMEDIATE");
  let changed: boolean;
  try {
    runMigrations(root, d);
    changed = shape() !== before;
  } catch (e) {
    d.exec("ROLLBACK");
    throw e;
  }
  // Rolled back either way: when nothing changed there is nothing to keep, and the lock
  // has to go before `backupStore`, whose `VACUUM INTO` cannot run inside a transaction.
  d.exec("ROLLBACK");
  if (!changed) return;
  backupStore(join(root, ".codemap"), d);
  runMigrations(root, d);
}

/**
 * `VACUUM INTO` a temp name, then rename: a crash mid-copy must not leave a file that
 * looks like a good backup. No backup, no upgrade — migrating without the way back is
 * the thing this exists to prevent.
 */
function backupStore(dir: string, d: DatabaseSync): void {
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
  const target = join(dir, BACKUP_DIR, `codemap-${stamp}-${process.pid}.db`);
  const tmp = `${target}.tmp`;
  try {
    mkdirSync(join(dir, BACKUP_DIR), { recursive: true });
    d.prepare("VACUUM INTO ?").run(tmp);
    renameSync(tmp, target);
  } catch (e) {
    try { rmSync(tmp, { force: true }); } catch { /* best effort */ }
    throw new Error(`codemap could not back up ${join(dir, "codemap.db")} before upgrading it, so it has not been upgraded: ${(e as Error).message}`);
  }
}

function pruneBackups(dir: string): void {
  const backups = join(dir, BACKUP_DIR);
  let names: string[];
  try { names = readdirSync(backups); } catch { return; }
  const cutoff = Date.now() - BACKUP_RETENTION_MS;
  for (const name of names) {
    if (!/^codemap-.*\.db(\.tmp)?$/.test(name)) continue;
    const p = join(backups, name);
    try { if (statSync(p).mtimeMs < cutoff) rmSync(p, { force: true }); } catch { /* raced another process */ }
  }
}

/**
 * A transaction that nests: a savepoint, which is also a transaction at top level.
 * `fn` returning `false` rolls back without throwing.
 *
 * At TOP LEVEL it takes the write lock up front (`BEGIN IMMEDIATE`), and that is what
 * makes concurrency here survivable rather than merely unlikely. A bare `SAVEPOINT`
 * starts a DEFERRED transaction: the first read takes a read snapshot, and the first
 * write then tries to upgrade it — which fails with `SQLITE_BUSY_SNAPSHOT` if anyone
 * else wrote in between, and `busy_timeout` does NOT apply to that error. Every
 * transaction in this codebase reads before it writes, so the deferred form turned two
 * processes opening one store into `database is locked` on whichever lost. Taking the
 * lock first makes the loser WAIT instead (owner, Ruling 8: transactional + wait).
 */
let savepoints = 0;
export function tx(d: DatabaseSync, fn: () => void | false): void {
  const outermost = !d.isTransaction;
  const name = `codemap_tx_${++savepoints}`;
  d.exec(outermost ? "BEGIN IMMEDIATE" : "SAVEPOINT " + name);
  const undo = outermost ? "ROLLBACK" : `ROLLBACK TO ${name}; RELEASE ${name}`;
  let keep: void | false;
  try { keep = fn(); } catch (e) { d.exec(undo); throw e; }
  if (keep === false) { d.exec(undo); return; }
  d.exec(outermost ? "COMMIT" : "RELEASE " + name);
}

/**
 * Close a root's cached handle and forget it. **Tests only — production has no
 * caller, deliberately:** a handle is meant to live as long as the process.
 *
 * It exists because POSIX and Windows disagree about deleting an open file. A test
 * that ends `rmSync(root, …)` on a temp dir holding an open `codemap.db` is fine on
 * Linux, which unlinks it happily, and throws `EPERM` on Windows. That one
 * difference was 398 of the 454 Windows failures — every one of them a passing test
 * whose teardown could not run. See COD-7 §1.
 *
 * Safe to call for a root that was never opened, which is most of them: plenty of
 * temp dirs in the suite are sidecars or plain fixtures with no store at all.
 */
export function closeDb(root: string): void {
  const d = cache.get(root);
  if (!d) return;
  cache.delete(root);
  // A handle closed twice, or one whose file has already gone, must not turn a
  // teardown into a failure — the point of this is to make cleanup reliable.
  try { d.close(); } catch { /* already gone */ }
}

/**
 * A root and every store beneath it.
 *
 * The reason teardown needs this rather than `closeDb`: a temp directory is often a
 * PARENT of the stores, not a store itself. `oracle.ts` builds a whole team under one
 * `codemap-oracle-*` — two bare origins and a clone per person — so closing the root
 * would close nothing and the tree would still refuse to delete on Windows.
 */
export function closeDbUnder(root: string): void {
  const prefix = root.endsWith(sep) ? root : root + sep;
  for (const k of [...cache.keys()]) if (k === root || k.startsWith(prefix)) closeDb(k);
}

/** Every cached handle, for a process about to exit or re-open a tree. */
export function closeAll(): void {
  for (const root of [...cache.keys()]) closeDb(root);
}

/**
 * One-time: `meta["triage"]` becomes rows in the `triage` table.
 *
 * The blob was one JSON document holding every mark. It has to become a table before a
 * teammate's stakes can be an ordinary row with an `origin` — the one-canonical-table
 * rule that removed the parallel `shared_doc_*` tables. See `docs/shared-triage.md`.
 *
 * Every migrated mark is LOCAL (`source_scope IS NULL`), and stays local until somebody
 * publishes it deliberately. That is not fastidiousness: a legacy `Triage` carries a
 * `source` but no `Actor`, so publishing automatically would attribute every historical
 * judgment to whoever happened to upgrade first.
 *
 * Idempotent by construction — the key is dropped in the same transaction that writes
 * the rows, so a second open has nothing to import. If rows already exist the blob is
 * stale (something has written since) and is dropped without being read: the table has
 * already won, and re-importing would resurrect marks a later write removed.
 */
/** One stored anchor row, as both layouts hold it. */
export interface AnchorSetRow {
  id: string; file: string; symbol_path: string; kind: string; disambiguator: string | null;
  body_hash: string; last_commit: string | null; derivation: number | null;
  start_byte: number | null; end_byte: number | null; start_line: number | null; end_line: number | null;
}

/**
 * The key a file's anchor set is stored under: a hash of its PATH and every stored value.
 *
 * The path is in it because an anchor id is — the same bytes at two paths are two sets.
 * Computed from the row values, never from the source, so a legacy snapshot migrated in
 * place and a fresh index of the same file land on one key and share one copy. The
 * derivation is an interned id, which is local to this store; so is the table.
 */
export function anchorSetKey(file: string, rows: AnchorSetRow[]): string {
  const h = createHash("sha256").update(file);
  for (const r of [...rows].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
    h.update("\0" + JSON.stringify([r.id, r.symbol_path, r.kind, r.disambiguator, r.body_hash, r.last_commit,
      r.derivation, r.start_byte, r.end_byte, r.start_line, r.end_line]));
  }
  return h.digest("hex").slice(0, 32);
}

/**
 * Store a snapshot's rows as shared anchor sets, replacing whatever `ref` had. One
 * transaction, which `within` joins: a caller's per-file writes are otherwise one
 * autocommit each.
 */
export function putSnapshotSets(
  d: DatabaseSync, ref: string, rows: AnchorSetRow[], within?: (keyOf: Map<string, string>) => void,
): Map<string, string> {
  const byFile = new Map<string, AnchorSetRow[]>();
  for (const r of rows) (byFile.get(r.file) ?? byFile.set(r.file, []).get(r.file)!).push(r);
  const keyOf = new Map<string, string>();
  const ins = d.prepare("INSERT OR IGNORE INTO anchor_sets(fkey,id,file,symbol_path,kind,disambiguator,body_hash,last_commit,derivation,start_byte,end_byte,start_line,end_line) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)");
  const link = d.prepare("INSERT OR IGNORE INTO snapshot_sets(ref,fkey) VALUES(?,?)");
  const previous = (d.prepare("SELECT fkey FROM snapshot_sets WHERE ref = ?").all(ref) as { fkey: string }[]).map((r) => r.fkey);
  tx(d, () => {
    d.prepare("DELETE FROM snapshot_sets WHERE ref = ?").run(ref);
    d.prepare("DELETE FROM anchors WHERE ref = ?").run(ref);   // a legacy copy of this ref, if any
    for (const [file, fileRows] of byFile) {
      const k = anchorSetKey(file, fileRows);
      keyOf.set(file, k);
      for (const r of fileRows) {
        ins.run(k, r.id, r.file, r.symbol_path, r.kind, r.disambiguator, r.body_hash, r.last_commit,
          r.derivation, r.start_byte, r.end_byte, r.start_line, r.end_line);
      }
      link.run(ref, k);
    }
    collectAnchorSets(d, previous);
    within?.(keyOf);
  });
  return keyOf;
}

/**
 * Drop the anchor sets among `fkeys` that no snapshot references any more, and the blob
 * cache entries pointing at them — a cache entry naming a deleted set would read as "this
 * blob has no anchors". Runs inside the caller's transaction.
 */
export function collectAnchorSets(d: DatabaseSync, fkeys: string[]): void {
  const inUse = d.prepare("SELECT 1 FROM snapshot_sets WHERE fkey = ? LIMIT 1");
  for (const k of new Set(fkeys)) {
    if (inUse.get(k)) continue;
    d.prepare("DELETE FROM anchor_sets WHERE fkey = ?").run(k);
    d.prepare("DELETE FROM blob_index WHERE fkey = ?").run(k);
  }
}

/**
 * Convert snapshots stored the old way (one `anchors` row per anchor per commit) into
 * shared anchor sets, once per store. Only the storage moves: every row reads back the same.
 * The freed pages are reused by SQLite; the FILE shrinks only after a `VACUUM`, which is
 * not run here because it rewrites the whole database on the open path.
 */
function compactLegacySnapshots(d: DatabaseSync): void {
  const refs = (d.prepare("SELECT DISTINCT ref FROM anchors WHERE ref NOT IN (?, ?)").all(WORK_REF, ORPHAN_REF) as { ref: string }[])
    .map((r) => r.ref);
  for (const ref of refs) {
    tx(d, () => {
      // READ INSIDE THE TRANSACTION THAT REWRITES THIS REF. It used to be read in
      // autocommit, and `putSnapshotSets` opens by DELETING the ref's sets — so a second
      // process reading a ref the first had already converted got zero rows and wrote that
      // empty result over a complete snapshot. The `snapshots` row survived with its
      // original count and correct scheme columns, so nothing refused and nothing rebuilt:
      // a diff against that commit reported every symbol as removed, silently.
      const rows = d.prepare("SELECT id,file,symbol_path,kind,disambiguator,body_hash,last_commit,derivation,start_byte,end_byte,start_line,end_line FROM anchors WHERE ref = ?")
        .all(ref) as unknown as AnchorSetRow[];
      // Nothing legacy left under this ref: somebody else converted it. Not "convert it to
      // nothing" — that is the wipe.
      if (!rows.length) return false;
      putSnapshotSets(d, ref, rows);
    });
  }
}

function migrateTriageBlob(d: DatabaseSync): void {
  const row = d.prepare("SELECT v FROM meta WHERE k = 'triage'").get() as { v: string } | undefined;
  if (!row) return;
  tx(d, () => {
    // The guard, inside the transaction it guards (owner, Ruling 14). Absorbed by
    // `INSERT OR IGNORE` here rather than fatal, but the rule is the same one at all five
    // migrations, and a reader should not have to work out which ones it is load-bearing for.
    const existing = (d.prepare("SELECT COUNT(*) c FROM triage").get() as { c: number }).c;
    if (!existing) {
      let parsed: { triage?: unknown[] } | undefined;
      // A blob this build cannot parse is not a reason to refuse to open the store. It
      // is left in `meta` rather than dropped, so nothing is destroyed and a later build
      // can still look at it.
      try { parsed = JSON.parse(row.v) as { triage?: unknown[] }; } catch { return false; }
      const ins = d.prepare(
        "INSERT OR IGNORE INTO triage(target_kind,target_id,field,value,source,likely,generated_by,"
        + "reason,at,witnesses) VALUES(?,?,?,?,?,?,?,?,?,?)",
      );
      for (const t of (parsed?.triage ?? []) as Record<string, any>[]) {
        const kind = t?.target?.kind, id = t?.target?.id;
        // `importance` is what makes a mark a mark; every other field is a refinement of
        // one. A row without it is not a triage record and there is nothing to carry.
        if (!kind || !id || !t.importance) continue;
        const receipt = [
          t.source ?? "human", t.likely ? 1 : 0, t.generatedBy ?? null,
          t.reason ?? null, t.at ?? new Date(0).toISOString(), JSON.stringify(t.witnesses ?? []),
        ];
        ins.run(kind, id, "importance", String(t.importance), ...receipt);
        if (t.complexity) ins.run(kind, id, "complexity", String(t.complexity), ...receipt);
        // Only when SET. `undefined` means nobody has said, which is not the same as
        // disarmed — and a tripwire invented as `false` is an alarm silently turned off.
        if (t.tripwire !== undefined && t.tripwire !== null) {
          ins.run(kind, id, "tripwire", t.tripwire ? "1" : "0", ...receipt);
        }
      }
    }
    d.prepare("DELETE FROM meta WHERE k = 'triage'").run();
  });
}

/**
 * One-time: `meta["pr_walkthrough"]` becomes rows in the `walkthroughs` table.
 *
 * Same shape and the same reasons as the two above. The blob was `{[pr]: walkthrough}`,
 * one per pull request, which is precisely a `(pr, author)` row set with the author left
 * out — and leaving it out is what made a teammate's walkthrough unrepresentable, so the
 * whole surface read the blob and could not see one.
 *
 * A migrated row is LOCAL (`source_scope IS NULL`) and **unattributed** (`author = ''`),
 * the sentinel `migrateBugsBlob` already uses for a legacy record with no `Actor`. A
 * `PrWalkthrough` carries a free-text `by` ("agent", "ben's agent") and that is not a
 * principal — attributing every historical reading to whoever happens to upgrade first
 * is the failure `migrateTriageBlob` refuses for the same reason. It stays unattributed
 * until it is re-walked or published, and publishing is the act that knows who.
 *
 * The SHARED half needs no migration: those rows are a projection of the log, and
 * `MATERIALIZER_VERSION` 8 -> 9 invalidates every cached walkthrough scope so the next
 * read re-folds into the new table. That is what the version is for.
 *
 * Idempotent by construction, exactly as the two above are — the key is dropped in the
 * same transaction that writes the rows.
 */
function migrateWalkthroughBlob(d: DatabaseSync): void {
  const row = d.prepare("SELECT v FROM meta WHERE k = 'pr_walkthrough'").get() as { v: string } | undefined;
  if (!row) return;
  tx(d, () => {
    // The guard, inside the transaction it guards (owner, Ruling 14). Absorbed by
    // `INSERT OR IGNORE` here rather than fatal, but the rule is the same one at all five
    // migrations, and a reader should not have to work out which ones it is load-bearing for.
    const existing = (d.prepare("SELECT COUNT(*) c FROM walkthroughs").get() as { c: number }).c;
    if (!existing) {
      let parsed: { walkthroughs?: Record<string, unknown> } | undefined;
      // Left in `meta` rather than dropped when it will not parse: nothing is
      // destroyed, and a later build can still look at it.
      try { parsed = JSON.parse(row.v) as { walkthroughs?: Record<string, unknown> }; }
      catch { return false; }
      const ins = d.prepare("INSERT OR IGNORE INTO walkthroughs(pr,author,body) VALUES(?,?,?)");
      for (const [pr, w] of Object.entries(parsed?.walkthroughs ?? {})) {
        const walk = w as { head?: unknown; at?: unknown } | null;
        // `head` is what makes a walkthrough a claim about a commit rather than a
        // document; the fold already drops an event without one, and a row without one
        // would be shown as being about whatever the reader is looking at.
        if (!walk || typeof walk.head !== "string") continue;
        // The `SharedWalkthrough` envelope, so a local row and a folded one are one
        // shape and one read path. `eventId` is empty: nothing published this.
        const body = JSON.stringify({
          walkthrough: walk, actor: { principal: "" }, eventId: "",
          at: typeof walk.at === "string" ? walk.at : new Date(0).toISOString(),
        });
        ins.run(String(pr), "", body);
      }
    }
    d.prepare("DELETE FROM meta WHERE k = 'pr_walkthrough'").run();
  });
}

/**
 * The local review-queue questions the merge-era sync filed for a triage contest or a wiring
 * divergence. Both mechanisms are gone (the linear log refuses what raced instead), so these
 * can never close themselves; the owner ruled a one-off cleanup at upgrade (review O14).
 * Writes only when one is present, or every open would count as a change and back up.
 */
const RETIRED_QUEUE_CATEGORIES = new Set(["contested-triage", "diverged-wiring"]);
function dropRetiredQueueItems(d: DatabaseSync): void {
  const row = d.prepare("SELECT v FROM meta WHERE k = 'annotations'").get() as { v: string } | undefined;
  if (!row) return;
  let blob: { annotations?: { category?: string }[] };
  try { blob = JSON.parse(row.v); } catch { return; }
  const all = blob.annotations ?? [];
  const kept = all.filter((a) => !RETIRED_QUEUE_CATEGORIES.has(a.category ?? ""));
  if (kept.length === all.length) return;
  tx(d, () => { d.prepare("UPDATE meta SET v = ? WHERE k = 'annotations'").run(JSON.stringify({ ...blob, annotations: kept })); });
}

/**
 * Run the walkthrough blob migration on an ALREADY-OPEN store. **For tests.**
 *
 * `db()` caches a connection per root and the migrations run once, at open, so a test
 * that writes a legacy blob into a live store cannot get it re-read without a new
 * process. Nothing in production calls this: the migration it drives is the one at open.
 */
export function migrateWalkthroughBlobForTest(root: string): void {
  migrateWalkthroughBlob(db(root));
}

/**
 * One-time: `meta["bugs"]` becomes rows in the `bugs` table.
 *
 * Same shape and the same reasons as `migrateTriageBlob` above — a blob cannot carry an
 * `origin`, so a teammate's bug could not be an ordinary row until it was a table.
 *
 * The status vocabulary changes here, and that is the interesting part. A shared bug
 * runs on the lifecycle findings already use, so the four legacy statuses map onto it:
 *
 *   open    -> created    somebody stands behind it
 *   fixed   -> resolved
 *   wontfix -> withdrawn  with the old name kept as the closing reason, because
 *                         "withdrawn" alone loses the deliberateness of a wontfix
 *   invalid -> invalid
 *
 * Every migrated bug is LOCAL (`source_scope IS NULL`) and stays local until somebody
 * publishes it. A legacy `Bug` has no `Actor` — only a `history` of strings — so
 * publishing on upgrade would attribute the whole backlog to whoever upgraded first.
 * `author` is recorded as the empty principal for the same reason: unknown is a fact,
 * and inventing one is the false provenance the witness fields exist to prevent.
 *
 * Idempotent by construction: the key is dropped in the transaction that writes the
 * rows. If rows already exist the blob is stale and is dropped unread — the table has
 * won, and re-importing would resurrect bugs a later write removed.
 */
function migrateBugsBlob(d: DatabaseSync): void {
  const row = d.prepare("SELECT v FROM meta WHERE k = 'bugs'").get() as { v: string } | undefined;
  if (!row) return;
  const STATE: Record<string, string> = { open: "created", fixed: "resolved", wontfix: "withdrawn", invalid: "invalid" };

  tx(d, () => {
    // The guard, inside the transaction it guards (owner, Ruling 14). Absorbed by
    // `INSERT OR IGNORE` here rather than fatal, but the rule is the same one at all five
    // migrations, and a reader should not have to work out which ones it is load-bearing for.
    const existing = (d.prepare("SELECT COUNT(*) c FROM bugs").get() as { c: number }).c;
    if (!existing) {
      let parsed: { bugs?: unknown[] } | undefined;
      // A blob this build cannot parse is left in `meta` rather than dropped: nothing
      // is destroyed, and a later build can still look at it.
      try { parsed = JSON.parse(row.v) as { bugs?: unknown[] }; } catch { return false; }
      const ins = d.prepare(
        "INSERT OR IGNORE INTO bugs(id,title,state,severity,author,created_at,needs_ack,contested,tracked,body) "
        + "VALUES(?,?,?,?,?,?,0,0,0,?)",
      );
      for (const b of (parsed?.bugs ?? []) as Record<string, any>[]) {
        if (!b?.id || !b?.title) continue;
        const state = STATE[b.status as string] ?? "created";
        const at = new Date(0).toISOString();
        const witness = new Map<string, string>();
        for (const w of (b.witnesses ?? []) as { anchorId?: string; bodyHash?: string }[]) {
          if (w?.anchorId && w?.bodyHash) witness.set(w.anchorId, w.bodyHash);
        }
        const author = { principal: "" };
        const bug = {
          id: b.id,
          title: String(b.title),
          text: String(b.description ?? ""),
          severity: b.severity ?? "medium",
          // A legacy anchor with no witness gets `sha256:absent` — the same value the
          // filer writes for a symbol its index cannot see. It reads as "nobody
          // recorded what this looked like", which is true, and it keeps every citation
          // in the shape `witnessDrift` takes rather than dropping the evidence.
          anchors: ((b.anchors ?? []) as string[]).map((id) => ({
            anchorId: id, bodyHash: witness.get(id) ?? "sha256:absent", by: author, at,
          })),
          createdCommit: b.createdCommit ?? undefined,
          author,
          createdAt: at,
          state,
          corroboration: [],
          // The old free-text history, as the thread it always was. It is the only
          // record of what happened to these bugs, and dropping it on upgrade would
          // lose the one thing the blob held that the columns do not.
          thread: ((b.history ?? []) as string[]).map((body, i) => ({
            id: `${b.id}_h${i}`, actor: author, at, body: String(body),
          })),
          tracking: [],
          ...(b.status === "wontfix" ? { closed: { at, by: author, reason: "wontfix" } } : {}),
          revisions: [],
        };
        ins.run(bug.id, bug.title, state, String(bug.severity), "", at, JSON.stringify(bug));
      }
    }
    d.prepare("DELETE FROM meta WHERE k = 'bugs'").run();
  });
}

/**
 * One-time: fold the legacy single-version `nodes` table into `node_versions`
 * (v1 each), seeding each citation's accepted hash from the current @work anchor
 * hash. The old `nodes` table is kept as a backup but is no longer authoritative.
 */
function migrateNodesToVersions(d: DatabaseSync): void {
  const ins = d.prepare("INSERT INTO node_versions(version_id,node_id,type,title,summary,body,generated_by,created_commit,created_branch,created_at,citations) VALUES(?,?,?,?,?,?,?,?,?,?,?)");
  const at = new Date().toISOString();
  tx(d, () => {
    // The GUARD, inside the transaction it guards. Read outside, two processes both saw
    // `nvCount = 0` and both inserted — and the insert is a plain INSERT with a fresh
    // random `version_id`, so there is no `OR IGNORE` to absorb it: every node ends up
    // with two versions. A wipe is loud once you look; this is silent by construction.
    const nvCount = (d.prepare("SELECT COUNT(*) c FROM node_versions").get() as any).c;
    const nCount = (d.prepare("SELECT COUNT(*) c FROM nodes").get() as any).c;
    if (nvCount || !nCount) return false;
    const work = new Map<string, string>();
    for (const r of d.prepare("SELECT id, body_hash FROM anchors WHERE ref = '@work'").all() as any[]) work.set(r.id, r.body_hash);
    for (const n of d.prepare("SELECT * FROM nodes").all() as any[]) {
      const anchors: string[] = JSON.parse(n.anchors ?? "[]");
      const citations = anchors.map((id) => ({ anchorId: id, acceptedHashes: work.has(id) ? [work.get(id)!] : [] }));
      ins.run("nv_" + randomBytes(6).toString("hex"), n.id, n.type, n.title, n.summary, n.body, n.generated_by, null, null, at, JSON.stringify(citations));
    }
  });
}

function migrate(d: DatabaseSync): void {
  d.exec(`
    CREATE TABLE IF NOT EXISTS anchors (
      ref TEXT NOT NULL, id TEXT NOT NULL, file TEXT NOT NULL, symbol_path TEXT NOT NULL,
      kind TEXT NOT NULL, disambiguator TEXT, body_hash TEXT NOT NULL, last_commit TEXT,
      start_byte INTEGER, end_byte INTEGER, start_line INTEGER, end_line INTEGER,
      PRIMARY KEY (ref, id)
    );
    CREATE INDEX IF NOT EXISTS ix_anchors_reffile ON anchors(ref, file);
    -- Commit snapshots, stored ONCE per file content. A snapshot is the set of its files'
    -- anchor sets, and consecutive commits share almost every file, so a commit costs
    -- roughly what it changed rather than ~8 MB (measured on a 1,840-file repo).
    -- The anchors table holds only @work and @orphan now. See anchorSetKey.
    CREATE TABLE IF NOT EXISTS anchor_sets (
      fkey TEXT NOT NULL, id TEXT NOT NULL, file TEXT NOT NULL, symbol_path TEXT NOT NULL,
      kind TEXT NOT NULL, disambiguator TEXT, body_hash TEXT NOT NULL, last_commit TEXT,
      derivation INTEGER, start_byte INTEGER, end_byte INTEGER, start_line INTEGER, end_line INTEGER,
      PRIMARY KEY (fkey, id)
    );
    CREATE INDEX IF NOT EXISTS ix_anchor_sets_id ON anchor_sets(id);
    CREATE TABLE IF NOT EXISTS snapshot_sets (ref TEXT NOT NULL, fkey TEXT NOT NULL, PRIMARY KEY (ref, fkey));
    CREATE INDEX IF NOT EXISTS ix_snapshot_sets_fkey ON snapshot_sets(fkey);
    -- Which anchor set a (path, blob, indexer build) produced, so a rebuild parses only
    -- the files that changed. A cache: '' means the blob indexed to no anchors.
    CREATE TABLE IF NOT EXISTS blob_index (
      path TEXT NOT NULL, oid TEXT NOT NULL, deriv TEXT NOT NULL, fkey TEXT NOT NULL,
      PRIMARY KEY (path, oid, deriv)
    );
    CREATE VIEW IF NOT EXISTS snapshot_anchor_rows AS
      SELECT s.ref AS ref, a.id AS id, a.file AS file, a.symbol_path AS symbol_path, a.kind AS kind,
        a.disambiguator AS disambiguator, a.body_hash AS body_hash, a.last_commit AS last_commit,
        a.derivation AS derivation, a.start_byte AS start_byte, a.end_byte AS end_byte,
        a.start_line AS start_line, a.end_line AS end_line
      FROM snapshot_sets s JOIN anchor_sets a ON a.fkey = s.fkey;
    -- Derivation tags, interned. There are as many distinct tags as there are
    -- grammars in use (one to five), against up to hundreds of thousands of
    -- anchors, so storing the JSON per row would add tens of megabytes to say
    -- the same five things. The DURABLE record — a sidecar event — stays
    -- self-contained; this is the local store normalising its own copy, which
    -- PROPOSAL-provenance.md §3 permits precisely because it is not durable.
    CREATE TABLE IF NOT EXISTS derivations (
      id INTEGER PRIMARY KEY, tag TEXT NOT NULL UNIQUE
    );
    CREATE TABLE IF NOT EXISTS nodes (
      id TEXT PRIMARY KEY, type TEXT, title TEXT, summary TEXT, body TEXT,
      anchors TEXT, generated_by TEXT
    );
    -- Versioned docs (see docs/doc-versioning.md): a node id has 1+ versions, each
    -- capturing the anchor hashes it was written against (citations JSON).
    CREATE TABLE IF NOT EXISTS node_versions (
      version_id TEXT PRIMARY KEY, node_id TEXT NOT NULL,
      type TEXT, title TEXT, summary TEXT, body TEXT, generated_by TEXT,
      created_commit TEXT, created_branch TEXT, created_at TEXT,
      citations TEXT, removed INTEGER DEFAULT 0,
      -- WHERE THIS ROW CAME FROM, and it is three facts rather than one: a locally
      -- authored version that has since been published needs all three.
      --   origin            NULL = this user wrote it; non-NULL = the fold owns it.
      --   source_scope      which sidecar scope the fold read it from.
      --   publication_state whether a local row has been published, and how.
      -- The ownership rule (docs/sidecar-architecture.md) is stated on origin: a row
      -- with one is written ONLY by the fold. Do NOT overload generated_by for this
      -- — analyzer-generated and sync-origin are different facts about a row.
      origin TEXT, source_scope TEXT, publication_state TEXT,
      -- The fold's position for this version, and its author. Both are fold outputs
      -- that a table does not otherwise preserve. author is a column rather than part
      -- of the JSON because SharedDoc.authors is a Map, which JSON cannot carry — the
      -- same reason it is a column in shared_doc_version today.
      ord INTEGER, author TEXT
    );
    CREATE INDEX IF NOT EXISTS ix_nv_node ON node_versions(node_id);
    -- Edges. origin/source_scope exactly as node_versions: NULL origin = this user
    -- wrote it, and a row with one is written ONLY by the fold. Without them an edge
    -- could not be fold-owned at all, which is why a teammate's doc used to arrive with
    -- its citations and none of its wiring — and the event matrix then called their
    -- aggregate an orphan.
    CREATE TABLE IF NOT EXISTS edges (
      rowid INTEGER PRIMARY KEY, from_id TEXT, to_id TEXT, type TEXT, ord INTEGER, generated_by TEXT,
      origin TEXT, source_scope TEXT
    );
    CREATE INDEX IF NOT EXISTS ix_edges_from ON edges(from_id);
    -- The fold's own answer per node: who published the winning wiring, at what commit,
    -- and whether wall-clock and canonical order disagreed about it. The edge rows
    -- above are the canonical materialization every reader uses; this is the receipt
    -- they cannot carry, as shared_doc_unmatched holds what a node_versions row cannot.
    -- Without it the projection could not round-trip and CONVERGENCE would fail.
    CREATE TABLE IF NOT EXISTS shared_wiring (
      scope TEXT NOT NULL, node_id TEXT NOT NULL, body TEXT NOT NULL,
      PRIMARY KEY (scope, node_id)
    );
    CREATE INDEX IF NOT EXISTS ix_edges_to ON edges(to_id);
    CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);
    -- One row per cached commit snapshot (the anchors themselves live in the
    -- anchors table under ref = the commit sha). This is the branch-diff cache:
    -- a commit maps to an immutable anchor set, and old-branch data is never lost.
    CREATE TABLE IF NOT EXISTS snapshots (ref TEXT PRIMARY KEY, branch TEXT, at TEXT, count INTEGER, dirty INTEGER);

    -- Materialized sidecar folds. The sidecar's event log stays authoritative;
    -- these are a cache of the projection, rebuildable and gitignored with the rest
    -- of the DB. See PROPOSAL-sidecar-materialization.md §3-§4.
    --
    -- NO column here may hold anything DERIVED from the anchors table. The cache
    -- key deliberately excludes ANCHOR_SCHEME and HASH_SCHEME on the grounds that
    -- the projection copies ids and hashes VERBATIM from events and joins to
    -- the anchors table at read time, so a scheme bump changes the join result and
    -- cannot change these rows. Store a derived verdict as a column and both schemes
    -- silently belong in the key again, with well-formed-looking rows that are
    -- wrong. That is the trap; this comment is the guard.
    CREATE TABLE IF NOT EXISTS shared_scope (
      scope TEXT PRIMARY KEY,
      fingerprint TEXT NOT NULL,
      folded_at TEXT NOT NULL,
      events INTEGER NOT NULL,
      -- Whether the fold may be presented as the truth: 'complete' | 'blocked',
      -- with one diagnostic as JSON. Stored beside the fingerprint on purpose —
      -- the fingerprint is what says the verdict still describes these shards, so
      -- a cache hit answers the status without re-reading the log.
      -- See PROPOSAL-provenance.md section 7, and scopeStatus() in eventlog.ts.
      status TEXT NOT NULL DEFAULT 'complete',
      diagnostic TEXT
    );
    -- Acceptances that could not be joined to any version or citation. Per NODE, not
    -- per version, and a different entity kind from a doc — "an acceptance that could
    -- not land" — so its own table is the one-canonical-table rule applied rather than
    -- violated. Entirely fold-owned; no local writer exists.
    CREATE TABLE IF NOT EXISTS shared_doc_unmatched (
      scope TEXT NOT NULL, node_id TEXT NOT NULL, body TEXT NOT NULL,
      PRIMARY KEY (scope, node_id)
    );
    -- Walkthroughs. ONE canonical table, on the rule that removed shared_doc_* and
    -- then shared_finding, and this one had already cost what the rule predicts: a
    -- teammate's walkthrough travelled, folded into the old parallel
    -- shared_walkthrough, and every surface that renders a walkthrough read a local
    -- meta blob instead — so the pull-request page offered "ask an agent to map out
    -- PR N" over a walkthrough sitting in the reader's own database.
    --
    -- (pr, author) is the identity, and it is the one shape both halves already had:
    -- the blob held one walkthrough per pull request (this store's), and the fold holds
    -- one per author, because two people mapping a pull request is two readings and not
    -- a conflict to arbitrate. A local row is this store's own reading with a NULL
    -- source_scope; publishing it is the fold ADOPTING that row, exactly as a bug's
    -- publication does, so the author's own copy never appears twice.
    --
    -- No at or head column, and that decision predates this table: both are already in
    -- body, neither is queried — walkthroughFor ranks a handful of rows in memory —
    -- and at NOT NULL was a domain mismatch with the envelope, which does not require
    -- at. One accepted event without it poisoned materialization of a whole scope. A
    -- column that stores nothing anybody asks for can only be wrong.
    CREATE TABLE IF NOT EXISTS walkthroughs (
      pr TEXT NOT NULL,
      author TEXT NOT NULL,
      event_id TEXT,
      origin TEXT, source_scope TEXT,
      -- The fold's own iteration order; a column rather than rowid for the reason
      -- bugs.ord gives — adoption UPDATEs a row already there, so rowid order is
      -- publication order rather than fold order and read(write(x)) === x fails on
      -- exactly the stores that published.
      ord INTEGER,
      body TEXT NOT NULL
    );
    -- The finding's rule, one layer simpler: one store holds one universe, so a pr maps
    -- to exactly one walkthrough scope, and (pr, author) is both the fold's key and the
    -- constraint that refuses a local row and a folded row for the same reading.
    CREATE UNIQUE INDEX IF NOT EXISTS ix_walkthroughs_identity ON walkthroughs(pr, author);
    CREATE INDEX IF NOT EXISTS ix_walkthroughs_scope ON walkthroughs(source_scope);
    -- Gone: the parallel shared_walkthrough. Its rows are a projection of the log, so
    -- MATERIALIZER_VERSION 8 -> 9 re-folds every walkthrough scope into walkthroughs on
    -- the next read and nothing has to be copied across. Dropped rather than left empty:
    -- a table nothing writes is a table somebody reads by mistake.
    DROP TABLE IF EXISTS shared_walkthrough;
    CREATE TABLE IF NOT EXISTS shared_finding (
      scope TEXT NOT NULL, id TEXT NOT NULL,
      target_kind TEXT NOT NULL, target_id TEXT NOT NULL,
      state TEXT NOT NULL, severity TEXT, category TEXT, line INTEGER,
      author TEXT NOT NULL, created_at TEXT NOT NULL,
      -- Derived by the FOLD, not by a join: recomputed whole on every re-fold and
      -- never incremented, so the ack queue is a WHERE rather than a scan over
      -- deserialized objects.
      needs_ack INTEGER NOT NULL, contested INTEGER NOT NULL,
      body TEXT NOT NULL,
      PRIMARY KEY (scope, id)
    );
    CREATE INDEX IF NOT EXISTS ix_sf_target ON shared_finding(target_id);
    CREATE INDEX IF NOT EXISTS ix_sf_queue  ON shared_finding(scope, needs_ack);
    -- Bugs. ONE canonical table, not a bugs plus a shared_bug: a teammate's bug is a row
    -- here with an origin, by the rule that removed the parallel shared_doc_* tables. A
    -- bug filed with no sidecar configured is the same row with a NULL origin, and
    -- publishing it is the fold ADOPTING it (see bugsProjection).
    --
    -- No scope in the primary key, unlike shared_finding: a bug id is minted once and
    -- one universe has one bugs scope, so (scope, id) would let the same bug exist
    -- twice -- which is precisely what adoption is for. The columns are what a query
    -- filters on; body is the whole SharedBug, the shape shared_finding uses.
    CREATE TABLE IF NOT EXISTS bugs (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL, state TEXT NOT NULL, severity TEXT NOT NULL,
      author TEXT NOT NULL, created_at TEXT NOT NULL,
      -- Derived by the FOLD and recomputed whole, never incremented, so the queue is a
      -- WHERE rather than a scan over deserialized objects. tracked is the same kind
      -- of fact: whether anybody has put this in a tracker outside codemap.
      needs_ack INTEGER NOT NULL DEFAULT 0, contested INTEGER NOT NULL DEFAULT 0,
      tracked INTEGER NOT NULL DEFAULT 0,
      origin TEXT, source_scope TEXT,
      -- The FOLD's own iteration order, and it is a column rather than a reliance on
      -- rowid because adoption UPDATEs a row already there: an adopted bug keeps the
      -- rowid it had as a local row, so rowid order is publication order, not fold
      -- order, and read(write(x)) === x fails on exactly the stores that published.
      ord INTEGER,
      body TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS ix_bugs_scope ON bugs(source_scope);

    -- Findings. ONE canonical table, on the same rule as bugs and for a sharper
    -- reason: there were two stores holding the same entity and neither was a
    -- superset. On one real universe, 96 local findings against 26 shared ones, with
    -- no surface showing more than 96 of the 122. See docs/plan-findings-unification.md.
    --
    -- pr is a COLUMN, and that is the whole point. A local annotation had no pr at
    -- all, so which pull request a finding belonged to was inferred by intersecting
    -- its target with that PR's changed-symbol worklist -- which silently drops every
    -- finding about code the PR does not touch, the exact class a reviewer most needs.
    -- Stored here, the association cannot be got wrong and cannot be lost. Worklist
    -- intersection goes back to being what it always should have been: a rendering
    -- decision about which chapter a finding belongs in.
    --
    -- Keyed like triage, NOT like bugs. One universe has one bugs scope, so an id
    -- alone identifies a bug; findings have one scope PER PULL REQUEST, and a log can
    -- carry the same id in two of them -- a fork, a replayed shard, or somebody
    -- hand-writing one. An id-only primary key silently drops the second, and the
    -- oracle's hostile-history property caught exactly that: the fold said two
    -- findings, the table held one, and every read of that scope then answered from
    -- something the log does not say.
    --
    -- So: partial unique indexes, the pattern triage already uses here. SQLite does
    -- not conflict NULLs, so a plain UNIQUE(source_scope, id) would admit unlimited
    -- duplicate LOCAL rows.
    CREATE TABLE IF NOT EXISTS findings (
      id TEXT NOT NULL,
      pr TEXT NOT NULL,
      target_kind TEXT NOT NULL, target_id TEXT NOT NULL,
      state TEXT NOT NULL, severity TEXT, category TEXT, line INTEGER,
      author TEXT NOT NULL, created_at TEXT NOT NULL,
      -- Derived by the FOLD and recomputed whole, never incremented, so the ack queue
      -- is a WHERE rather than a scan over deserialized objects.
      needs_ack INTEGER NOT NULL DEFAULT 0, contested INTEGER NOT NULL DEFAULT 0,
      origin TEXT, source_scope TEXT,
      -- The fold's own iteration order; a column rather than rowid for the reason
      -- bugs.ord gives -- adoption UPDATEs a row already there.
      ord INTEGER,
      body TEXT NOT NULL
    );
    -- (pr, id), which is the finding's actual identity. It admits one id in two
    -- different pull requests -- the case an id-only key dropped, caught by the
    -- oracle's hostile-history property -- while REFUSING a local row and a folded
    -- row for the same PR finding to sit side by side. Two partial indexes keyed on
    -- source_scope allowed exactly that, and a local row the fold then declined to
    -- adopt left the scope answering incomplete for ever.
    --
    -- One store holds one universe, so a pr maps to exactly one scope: (pr, id) and
    -- (source_scope, id) are the same constraint over shared rows, and (pr, id) covers
    -- the local ones too.
    CREATE UNIQUE INDEX IF NOT EXISTS ix_findings_identity ON findings(pr, id);
    CREATE INDEX IF NOT EXISTS ix_findings_target ON findings(target_id);
    CREATE INDEX IF NOT EXISTS ix_findings_queue ON findings(pr, needs_ack);
    CREATE INDEX IF NOT EXISTS ix_findings_scope ON findings(source_scope);
    -- ord and author are columns rather than part of the JSON because neither
    -- survives a round trip through it: versions are ORDERED (oldest first) and a
    -- Map key order is not a document property, and SharedDoc.authors is a Map,
    -- which JSON.stringify turns into {}.
    -- The citation edge, lifted out of the JSON. READ, by the section-5 reverse

    -- Triage, one row per (target, field). ONE canonical table, so a teammate's stakes
    -- are an ordinary row with an origin rather than a parallel table needing a bridge
    -- onto every surface — the rule that removed the shared_doc_* tables.
    -- See docs/shared-triage.md.
    --
    -- Per FIELD, not per target, because each asserted field carries its own receipt:
    -- a record whose importance is a human's and whose complexity is an agent's has no
    -- single truthful source, reason or witnesses. Collapsing them to one row is
    -- the compound-value bug the design exists to avoid.
    CREATE TABLE IF NOT EXISTS triage (
      target_kind TEXT NOT NULL,          -- 'node' | 'anchor'
      target_id TEXT NOT NULL,
      field TEXT NOT NULL,                -- 'importance' | 'complexity' | 'tripwire'
      value TEXT NOT NULL,
      -- The receipt for THIS field.
      source TEXT NOT NULL,               -- TriageSource
      likely INTEGER NOT NULL DEFAULT 0,
      generated_by TEXT,
      reason TEXT,
      at TEXT NOT NULL,
      -- Who asserted it, as JSON Actor. NULL on a local row: it is this store's user,
      -- and legacy marks carry a source but no actor at all.
      actor TEXT,
      -- The commit the assertion was made at. A body hash decides whether a claim
      -- applies here; only a locator can retrieve or explain the writer's version.
      asserted_commit TEXT,
      witnesses TEXT NOT NULL DEFAULT '[]',
      -- Provenance, exactly as node_versions: NULL origin = this user wrote it.
      origin TEXT, source_scope TEXT,
      -- The fold's whole answer for THIS field, as a JSON Axis: the human baseline,
      -- the agent escalation over it, the concurrent receipts it won against. The
      -- columns above carry the EFFECTIVE receipt so every ordinary reader works
      -- unchanged; this is what makes the projection's read/write round trip exact,
      -- and it is NULL on a local row, which has no baseline but itself.
      detail TEXT
    );
    -- PARTIAL indexes, and they are not interchangeable with one composite UNIQUE.
    -- SQLite does not conflict NULLs, so UNIQUE(target_kind,target_id,field,source_scope)
    -- admits unlimited duplicate LOCAL rows — measured, it inserts two happily.
    CREATE UNIQUE INDEX IF NOT EXISTS ix_triage_local ON triage(target_kind, target_id, field)
      WHERE source_scope IS NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS ix_triage_shared ON triage(source_scope, target_kind, target_id, field)
      WHERE source_scope IS NOT NULL;
    CREATE INDEX IF NOT EXISTS ix_triage_target ON triage(target_id);

    CREATE TABLE IF NOT EXISTS shared_note (
      scope TEXT NOT NULL, id TEXT NOT NULL, target_id TEXT NOT NULL,
      kind TEXT, author TEXT, created_at TEXT, resolved INTEGER DEFAULT 0,
      body TEXT NOT NULL,
      PRIMARY KEY (scope, id)
    );
    CREATE INDEX IF NOT EXISTS ix_sn_target ON shared_note(target_id);

    -- Pull request <- branch links, folded from reviews/<universe>. See shared-reviews.ts.
    CREATE TABLE IF NOT EXISTS review_link (
      scope TEXT NOT NULL, pr TEXT NOT NULL, branch TEXT NOT NULL,
      PRIMARY KEY (scope, pr, branch)
    );
    -- Each reviewer's latest "a review ran" mark, folded from the same scope. Staleness is
    -- not stored: it is head_sha against the pull request's head now (markStale).
    CREATE TABLE IF NOT EXISTS review_marks (
      scope TEXT NOT NULL, target TEXT NOT NULL, head_sha TEXT NOT NULL, at TEXT NOT NULL,
      body TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS ix_review_marks_target ON review_marks(target);
    -- Links between pull requests, folded from the workspace scope links/prs. See shared-pr-links.ts.
    CREATE TABLE IF NOT EXISTS pr_links (
      scope TEXT NOT NULL, a TEXT NOT NULL, b TEXT NOT NULL, body TEXT NOT NULL,
      PRIMARY KEY (scope, a, b)
    );

    -- Review topics and their walkthroughs, folded from topics/<universe> and
    -- topic-walkthrough/<universe>/t-<hex>. See shared-topics.ts. A topic walkthrough is
    -- never replaced, so its key is the publishing event's id, not (topic, author).
    CREATE TABLE IF NOT EXISTS topics (
      scope TEXT NOT NULL, slug TEXT NOT NULL, status TEXT NOT NULL, body TEXT NOT NULL,
      PRIMARY KEY (scope, slug)
    );
    CREATE TABLE IF NOT EXISTS topic_walkthroughs (
      scope TEXT NOT NULL, id TEXT NOT NULL, topic TEXT NOT NULL, head TEXT NOT NULL,
      author TEXT NOT NULL, at TEXT NOT NULL, body TEXT NOT NULL,
      PRIMARY KEY (scope, id)
    );

    -- Sign-off history of topic walkthroughs: LOCAL, append-only, never a projection
    -- (owner, review topics F9: nothing about sign-off travels). Each row holds what an
    -- event would, so a later export loses nothing. The per-anchor review mark is
    -- re-projected from it (ops/topics.ts reprojectMark), never written beside it.
    CREATE TABLE IF NOT EXISTS walk_signoffs (
      walk_id TEXT NOT NULL, topic TEXT NOT NULL,
      target_kind TEXT NOT NULL, target_id TEXT NOT NULL,
      attestation TEXT NOT NULL, act TEXT NOT NULL,
      body_hash TEXT, commit_sha TEXT NOT NULL, base_sha TEXT,
      actor_principal TEXT NOT NULL, actor_via TEXT, at TEXT NOT NULL, covered_by TEXT
    );
    CREATE INDEX IF NOT EXISTS ix_walk_signoffs_target ON walk_signoffs(target_id, actor_principal);
    CREATE INDEX IF NOT EXISTS ix_walk_signoffs_walk ON walk_signoffs(walk_id);

    -- Decision rounds, folded from decisions/<universe>. See shared-decisions.ts.
    CREATE TABLE IF NOT EXISTS decision_rounds (
      scope TEXT NOT NULL, id TEXT NOT NULL, body TEXT NOT NULL,
      PRIMARY KEY (scope, id)
    );
    -- No state column: a decision's condition is read off its standing answer (see the
    -- fold). Named decision_records because an unreleased build made a decisions table
    -- with a NOT NULL state column, which every insert from this one would fail; it held no rows
    -- anywhere (nothing ever wrote the scope), so it is dropped.
    DROP TABLE IF EXISTS decisions;
    CREATE TABLE IF NOT EXISTS decision_records (
      scope TEXT NOT NULL, id TEXT NOT NULL, round TEXT NOT NULL, body TEXT NOT NULL,
      PRIMARY KEY (scope, id)
    );
    CREATE INDEX IF NOT EXISTS ix_decision_records_round ON decision_records(round);
    -- Executed ruling applications are projected by their target scope. Decision reads
    -- join this index instead of scanning every finding and bug shard.
    CREATE TABLE IF NOT EXISTS ruling_applications (
      source_scope TEXT NOT NULL, event_id TEXT NOT NULL, application_key TEXT NOT NULL,
      answer_id TEXT NOT NULL, issue_kind TEXT NOT NULL, issue_id TEXT NOT NULL,
      body TEXT NOT NULL,
      PRIMARY KEY (source_scope, event_id)
    );
    CREATE INDEX IF NOT EXISTS ix_ruling_applications_answer ON ruling_applications(answer_id);
    CREATE TABLE IF NOT EXISTS logged_questions (
      scope TEXT NOT NULL, id TEXT NOT NULL, body TEXT NOT NULL,
      PRIMARY KEY (scope, id)
    );
    CREATE TABLE IF NOT EXISTS decision_comparisons (
      scope TEXT NOT NULL, id TEXT NOT NULL, body TEXT NOT NULL,
      PRIMARY KEY (scope, id)
    );
    -- Events the decisions fold left out, so a cache hit still reports them.
    CREATE TABLE IF NOT EXISTS decision_skipped (scope TEXT NOT NULL, body TEXT NOT NULL);
    -- A reader's request (the agent's reading and the brief as issued) and the verdicts readers
    -- submitted, held on THIS machine until checked against its transcripts (owner, Q2.2). One
    -- machine's pending state, like cover rules: never a scope, never folded. See ops/decisions.ts.
    CREATE TABLE IF NOT EXISTS reader_requests (answer TEXT PRIMARY KEY, body TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS reader_verdicts (
      seq INTEGER PRIMARY KEY AUTOINCREMENT, answer TEXT NOT NULL, verdict TEXT NOT NULL,
      held_at TEXT NOT NULL, state TEXT NOT NULL, why TEXT, call TEXT,
      receipt TEXT UNIQUE, known_replacements TEXT
    );
    CREATE INDEX IF NOT EXISTS ix_reader_verdicts_answer ON reader_verdicts(answer);

    -- New reader purposes use a compound identity. The answer-keyed tables above remain
    -- intact while existing interpretation calls and pending receipts complete.
    CREATE TABLE IF NOT EXISTS reader_work_requests (
      purpose TEXT NOT NULL, request_id TEXT NOT NULL, body TEXT NOT NULL,
      PRIMARY KEY (purpose, request_id)
    );
    CREATE TABLE IF NOT EXISTS reader_work_receipts (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      purpose TEXT NOT NULL, request_id TEXT NOT NULL, receipt TEXT NOT NULL UNIQUE,
      body TEXT NOT NULL, held_at TEXT NOT NULL, state TEXT NOT NULL,
      why TEXT, call TEXT,
      FOREIGN KEY (purpose, request_id) REFERENCES reader_work_requests(purpose, request_id)
    );
    CREATE INDEX IF NOT EXISTS ix_reader_work_receipts_request
      ON reader_work_receipts(purpose, request_id, seq);

    CREATE TABLE IF NOT EXISTS repair_records (
      scope TEXT PRIMARY KEY, body TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS repair_verifications (
      scope TEXT PRIMARY KEY, body TEXT NOT NULL
    );

    -- An unreleased build kept verifier sessions and a signing key here; both went with the
    -- in-memory verifier claim (2026-09-28).
    DROP TABLE IF EXISTS verifier_session_activity;
    DELETE FROM meta WHERE k = 'repair-verification-producer-key';

    -- Requirements (COD-29). A separate table from nodes/node_versions on purpose,
    -- not a new LogicalNodeType: the two kinds have inverted truthmakers, and sharing
    -- storage is what would let a requirement reach the staleness path. See schema.ts.
    --
    -- ONE canonical table, origin/source_scope like findings and node_versions,
    -- so a teammate's ratified requirement is an ordinary row with a marker rather than
    -- a parallel table needing a bridge onto every surface.
    --
    -- Note what has no column here: no state, no trust, no witness-derived status.
    -- Recheck-due is computed at READ time from witnesses against live hashes. Storing
    -- it would create the thing this record exists to not have — a status field a reader
    -- could clear by editing the statement.
    CREATE TABLE IF NOT EXISTS requirements (
      id TEXT NOT NULL,
      status TEXT NOT NULL,
      -- Organization, lifted out because a flat list of statements is unreadable and
      -- the index over sections is the first thing any surface renders.
      title TEXT NOT NULL,
      section TEXT NOT NULL,
      -- Lifted out of the JSON because they are the columns anything filters or orders
      -- on: the ratification queue is WHERE status = 'proposed', and provenance is how
      -- a reader separates the immovable rules from the ones that are ours to revisit.
      provenance TEXT NOT NULL,
      created_at TEXT NOT NULL,
      ratified_at TEXT,
      origin TEXT, source_scope TEXT,
      body TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS ix_req_identity ON requirements(id);
    CREATE INDEX IF NOT EXISTS ix_req_status ON requirements(status);
    CREATE INDEX IF NOT EXISTS ix_req_section ON requirements(section);
    CREATE INDEX IF NOT EXISTS ix_req_scope ON requirements(source_scope);

    -- Specs and their operations. The standard is a PROJECTION of the ratified specs,
    -- which is what makes backout possible at all: operations replay, a rendered diff
    -- does not. There is no separate requirement-version table -- the operations ARE the
    -- version history, and two accounts of one event can disagree.
    CREATE TABLE IF NOT EXISTS specs (
      id TEXT NOT NULL,
      status TEXT NOT NULL,
      title TEXT NOT NULL,
      created_at TEXT NOT NULL,
      ratified_at TEXT,
      origin TEXT, source_scope TEXT,
      body TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS ix_spec_identity ON specs(id);
    -- The review surface is "every draft, oldest first".
    CREATE INDEX IF NOT EXISTS ix_spec_status ON specs(status, created_at);
    CREATE INDEX IF NOT EXISTS ix_spec_scope ON specs(source_scope);

    CREATE TABLE IF NOT EXISTS operations (
      id TEXT NOT NULL,
      spec_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      -- NULL for add_requirement, which creates its target rather than naming one.
      requirement_id TEXT,
      -- Lifted out because the blast-radius question on a draft spec is "what else is
      -- proposed against this requirement", asked once per row rendered.
      ord INTEGER NOT NULL,
      origin TEXT, source_scope TEXT,
      body TEXT NOT NULL
    );
    -- A reviewer's record that they read a specific version of one operation, or of the
    -- spec's framing (a NULL operation_id). One row per reviewer per subject: a later
    -- sign-off REPLACES the earlier one, because what a ratification asks is what you last
    -- read, never how many times you looked.
    CREATE TABLE IF NOT EXISTS proposal_witnesses (
      id TEXT PRIMARY KEY,
      spec_id TEXT NOT NULL,
      operation_id TEXT,
      reviewer TEXT NOT NULL,
      at TEXT NOT NULL,
      origin TEXT, source_scope TEXT,
      body TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS ix_witness_spec ON proposal_witnesses(spec_id, reviewer);
    CREATE UNIQUE INDEX IF NOT EXISTS ix_op_identity ON operations(id);
    CREATE INDEX IF NOT EXISTS ix_op_spec ON operations(spec_id, ord);
    CREATE INDEX IF NOT EXISTS ix_op_req ON operations(requirement_id);
    CREATE INDEX IF NOT EXISTS ix_op_scope ON operations(source_scope);

    -- Acknowledgements. One table for gap and debt: they differ only on whether
    -- conforming code exists, and there must be exactly ONE thing to count when asking
    -- how much of the standard is currently silenced.
    --
    -- No stored "due" column. Whether a record is due for revalidation is derived from
    -- revalidate_by at read time, the way recheck-due is derived from witnesses -- a
    -- stored status is a field, and a field is something a writer can satisfy.
    CREATE TABLE IF NOT EXISTS acknowledgements (
      id TEXT NOT NULL,
      basis TEXT NOT NULL,
      state TEXT NOT NULL,
      operation_id TEXT,
      requirement_id TEXT,
      priority TEXT NOT NULL,
      revalidate_by TEXT NOT NULL,
      granted_at TEXT NOT NULL,
      origin TEXT, source_scope TEXT,
      body TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS ix_ack_identity ON acknowledgements(id);
    -- "What is silencing this rule" and "what falls due next" are the two hot reads.
    CREATE INDEX IF NOT EXISTS ix_ack_req ON acknowledgements(requirement_id, state);
    CREATE INDEX IF NOT EXISTS ix_ack_due ON acknowledgements(state, revalidate_by);
    CREATE INDEX IF NOT EXISTS ix_ack_op ON acknowledgements(operation_id);
    CREATE INDEX IF NOT EXISTS ix_ack_scope ON acknowledgements(source_scope);

    -- Acceptance criteria: what discharges a rule, and what would refute it. Created only
    -- by a ratified add_criterion operation, so there is no authoring path that is not a
    -- ratification -- declaring what discharges a rule can narrow it, which silences.
    --
    -- No vacuity column, and that is the point of the vacuity_checks table below: a stored
    -- flag would survive a rewrite of the very check it certifies, which is the pathology
    -- asserted_by exists to catch, reintroduced one level up.
    CREATE TABLE IF NOT EXISTS criteria (
      id TEXT NOT NULL,
      requirement_id TEXT NOT NULL,
      -- Lifted out because "show me the invariants that have no lint" is the review this
      -- record exists to make possible, and it filters on the kind.
      evidence_kind TEXT NOT NULL,
      created_at TEXT NOT NULL,
      origin TEXT, source_scope TEXT,
      body TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS ix_crit_identity ON criteria(id);
    CREATE INDEX IF NOT EXISTS ix_crit_req ON criteria(requirement_id, created_at);
    CREATE INDEX IF NOT EXISTS ix_crit_kind ON criteria(evidence_kind);
    CREATE INDEX IF NOT EXISTS ix_crit_scope ON criteria(source_scope);

    -- Vacuity checks: somebody tried to make an assertion fail and says what happened.
    -- Witnessed like an audit, so the verdict is superseded when the assertion moves --
    -- which is the only reason this is a table and not a column on criteria.
    CREATE TABLE IF NOT EXISTS vacuity_checks (
      id TEXT NOT NULL,
      criterion_id TEXT NOT NULL,
      verdict TEXT NOT NULL,
      at TEXT NOT NULL,
      origin TEXT, source_scope TEXT,
      body TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS ix_vac_identity ON vacuity_checks(id);
    -- "What is the latest word on this criterion" -- per criterion, ordered by time.
    CREATE INDEX IF NOT EXISTS ix_vac_crit ON vacuity_checks(criterion_id, at);
    CREATE INDEX IF NOT EXISTS ix_vac_scope ON vacuity_checks(source_scope);

    -- There is no scrubs table: a scrub is an AUDIT with a covering trigger, so it is
    -- already a row in "audits". Two tables both meaning "somebody checked this rule" is
    -- how one of them stops participating in conformance.
    --
    -- The stated rate and coverage period. ONE row per scope: a policy is a decision, and
    -- two of them is no policy. An absent row is a finding, never a default -- without a
    -- stated period the scrub is "whenever somebody remembers", which is the thing it
    -- exists to replace, and its cost is unbudgeted.
    CREATE TABLE IF NOT EXISTS scrub_policy (
      id TEXT NOT NULL,
      set_at TEXT NOT NULL,
      origin TEXT, source_scope TEXT,
      body TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS ix_scrubpol_identity ON scrub_policy(id);

    -- Population predicates: what a rule RANGES OVER, as a hash-pinned lint. The record
    -- that makes "gap" decidable and a gap's magnitude counted rather than estimated.
    --
    -- No member counts as columns. conforms/violates/undecidable are derived from the
    -- member list at read time, so they cannot disagree with it -- a stored count is a
    -- number a writer can satisfy without the members ever changing.
    CREATE TABLE IF NOT EXISTS populations (
      id TEXT NOT NULL,
      requirement_id TEXT NOT NULL,
      -- "lint" or "not-expressible". The honest negative is a basis and not an absence,
      -- because absent, empty and inexpressible are three different answers.
      basis TEXT NOT NULL,
      state TEXT NOT NULL,
      pinned_at TEXT NOT NULL,
      origin TEXT, source_scope TEXT,
      body TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS ix_pop_identity ON populations(id);
    -- "what does this rule range over" is the hot read, and it wants the ACTIVE pin.
    CREATE INDEX IF NOT EXISTS ix_pop_req ON populations(requirement_id, state, pinned_at);
    CREATE INDEX IF NOT EXISTS ix_pop_scope ON populations(source_scope);

    -- Pointers: WHERE an auditor looks. Never a verdict -- a pointer changes queue
    -- position and can never reach the conformance state, which is why declaring one is
    -- open to any actor while an acceptance criterion is not.
    --
    -- No "fired" column. Whether a pointer is firing is derived at read time from its
    -- witnesses against live hashes, the way recheck-due is -- a stored one is a field,
    -- and a field is something a writer can satisfy.
    CREATE TABLE IF NOT EXISTS pointers (
      id TEXT NOT NULL,
      requirement_id TEXT NOT NULL,
      target_kind TEXT NOT NULL,
      target_id TEXT NOT NULL,
      state TEXT NOT NULL,
      declared_at TEXT NOT NULL,
      origin TEXT, source_scope TEXT,
      body TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS ix_ptr_identity ON pointers(id);
    -- "what is watching this rule" is the hot read, and it is per requirement by state.
    CREATE INDEX IF NOT EXISTS ix_ptr_req ON pointers(requirement_id, state);
    -- And the reverse: "this doc just went stale -- what rules were watching it".
    CREATE INDEX IF NOT EXISTS ix_ptr_target ON pointers(target_kind, target_id, state);
    CREATE INDEX IF NOT EXISTS ix_ptr_scope ON pointers(source_scope);

    -- Audits. Recorded whether or not anything was found: a positive audit is the only
    -- thing that can close a gap (which has no code to witness) or make a later failure a
    -- regression rather than a gap that was always there.
    CREATE TABLE IF NOT EXISTS audits (
      id TEXT NOT NULL,
      requirement_id TEXT NOT NULL,
      outcome TEXT NOT NULL,
      at TEXT NOT NULL,
      origin TEXT, source_scope TEXT,
      body TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS ix_audit_identity ON audits(id);
    -- "What is the latest word on this rule" is the hot read, and it is per requirement
    -- ordered by time.
    CREATE INDEX IF NOT EXISTS ix_audit_req ON audits(requirement_id, at);
    CREATE INDEX IF NOT EXISTS ix_audit_scope ON audits(source_scope);

    -- Problems. No state column on purpose: open / adjudicated / closed are DERIVED
    -- from the disposition and from whether the move it names has actually happened. A
    -- stored state is a field, and a field is something a writer can satisfy -- which is
    -- the entire failure this record exists to prevent.
    CREATE TABLE IF NOT EXISTS problems (
      id TEXT NOT NULL,
      requirement_id TEXT NOT NULL,
      audit_id TEXT NOT NULL,
      -- NULL until a principal has said which side moves. The queue is WHERE it IS NULL.
      disposition TEXT,
      raised_at TEXT NOT NULL,
      adjudicated_at TEXT,
      origin TEXT, source_scope TEXT,
      body TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS ix_problem_identity ON problems(id);
    CREATE INDEX IF NOT EXISTS ix_problem_req ON problems(requirement_id);
    CREATE INDEX IF NOT EXISTS ix_problem_queue ON problems(disposition, raised_at);
    CREATE INDEX IF NOT EXISTS ix_problem_scope ON problems(source_scope);
  `);
  // A receipt identifies the successful submit_verdict result that created a held row.
  // NULL rows predate correlation and use the explicit legacy verification path.
  for (const col of ["receipt TEXT", "known_replacements TEXT"]) {
    try { d.exec(`ALTER TABLE reader_verdicts ADD COLUMN ${col}`); } catch { /* already present */ }
  }
  d.exec("CREATE UNIQUE INDEX IF NOT EXISTS ix_reader_verdicts_receipt ON reader_verdicts(receipt)");
  // anchors.derivation — NULL on rows indexed before provenance existed, which is
  // `legacy_live_derivation`: this machine cannot say how its own index was made.
  try { d.exec("ALTER TABLE anchors ADD COLUMN derivation INTEGER"); } catch { /* already present */ }
  // node_versions.removed (Phase 2) — add to tables created before it existed.
  try { d.exec("ALTER TABLE node_versions ADD COLUMN removed INTEGER DEFAULT 0"); } catch { /* already present */ }
  // Which anchor-id derivation a snapshot was written under. NULL means "before this
  // column existed", which is indistinguishable from "some older scheme" — so it is
  // treated as stale and the snapshot is rebuilt on next use.
  try { d.exec("ALTER TABLE snapshots ADD COLUMN scheme INTEGER"); } catch { /* already present */ }
  // And which body-hash derivation. Same NULL rule, for the same reason: the ids say
  // which symbols pair up across two snapshots, the hashes say which pairs changed,
  // so a mismatch on either makes the whole diff meaningless.
  try { d.exec("ALTER TABLE snapshots ADD COLUMN hash_scheme INTEGER"); } catch { /* already present */ }

  // Was this snapshot taken from a working tree that had uncommitted changes?
  //
  // A snapshot is supposed to BE a commit, and `init`/`snapshot` build one by
  // indexing what is on disk — so on a dirty tree the branch's uncommitted work is
  // baked into a row labelled with the bare sha. `diff <sha>` then compares that
  // against the same working tree and reports NOTHING changed, which is a confidently
  // wrong answer at the first step of the review protocol. See COD-3.
  //
  // NULL means "written before this column existed", which cannot be distinguished
  // from clean and is therefore treated as clean — the alternative is refusing every
  // pre-existing snapshot on a suspicion.
  try { d.exec("ALTER TABLE snapshots ADD COLUMN dirty INTEGER"); } catch { /* already present */ }
  // node_versions provenance (docs unification). Additive, and additive is
  // load-bearing here: local rows are the ONE thing in this database that is not
  // regenerable — human docs live there and nowhere else — so "delete it and re-init"
  // is never a revert path for this table.
  for (const col of ["origin TEXT", "source_scope TEXT", "publication_state TEXT", "ord INTEGER", "author TEXT"]) {
    try { d.exec(`ALTER TABLE node_versions ADD COLUMN ${col}`); } catch { /* already present */ }
  }
  // AFTER the ladder, never in the CREATE block above. On a fresh database the
  // `CREATE TABLE` already has `source_scope`, so an index on it there works and the
  // whole suite passes. On an EXISTING one the table is a no-op, the column does not
  // arrive until the ALTER below, and indexing it throws `no such column` — which
  // fails `migrate`, which fails `db()`, which means the build cannot open any store
  // that predates the column. Found by opening a real store; no test could catch it
  // because every test starts from an empty database.
  // A per-fold `DELETE WHERE source_scope = ?` is a table scan without it.
  try { d.exec("CREATE INDEX IF NOT EXISTS ix_nv_scope ON node_versions(source_scope)"); } catch { /* fine */ }
  // triage.detail — added with the fold, for stores created between the table landing
  // and it. Same ladder rule as everything above: the CREATE block has it on a fresh
  // database, and an existing one needs the ALTER or `no such column` fails `migrate`.
  try { d.exec("ALTER TABLE triage ADD COLUMN detail TEXT"); } catch { /* already present */ }
  // edges provenance (graph sync). Additive, and on the ladder rather than in the
  // CREATE block above for the reason that block already records: an existing store's
  // table is a no-op, so the column only arrives here, and an index on it in CREATE
  // would fail `migrate` on every store that predates it.
  for (const col of ["origin TEXT", "source_scope TEXT"]) {
    try { d.exec(`ALTER TABLE edges ADD COLUMN ${col}`); } catch { /* already present */ }
  }
  try { d.exec("CREATE INDEX IF NOT EXISTS ix_edges_scope ON edges(source_scope)"); } catch { /* fine */ }
  // A per-fold `DELETE WHERE source_scope = ?` is a table scan without it.
  try { d.exec("CREATE INDEX IF NOT EXISTS ix_triage_scope ON triage(source_scope)"); } catch { /* fine */ }
  // The `shared_scope.status` / `.diagnostic` rungs are GONE with the protocol-1
  // freeze: both columns are in the CREATE above, and the only stores that ever
  // lacked them were dev stores on this branch. The four rungs that remain are core
  // tables with real stores behind them and are NOT part of the freeze.
}

// --- one-time migration of a legacy JSON .codemap/ into the DB ---------------

function tinyFrontmatter(text: string): { fields: Record<string, string | string[]>; body: string } {
  const m = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(text);
  if (!m) return { fields: {}, body: text };
  const fields: Record<string, string | string[]> = {};
  for (const line of m[1]!.split("\n")) {
    const mm = /^(\w+):\s*(.*)$/.exec(line);
    if (!mm) continue;
    const val = mm[2]!.trim();
    fields[mm[1]!] = val.startsWith("[") && val.endsWith("]")
      ? val.slice(1, -1).split(",").map((x) => x.trim()).filter(Boolean)
      : val;
  }
  return { fields, body: m[2]! };
}

function readJson(path: string): any {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

function importLegacy(root: string, d: DatabaseSync): void {
  const already = (d.prepare("SELECT COUNT(*) c FROM anchors").get() as any).c;
  const dir = join(root, ".codemap");
  const anchorsJson = readJson(join(dir, "anchors.json"));
  if (already || !anchorsJson) return; // fresh DB or nothing to import

  const insA = d.prepare("INSERT OR REPLACE INTO anchors(ref,id,file,symbol_path,kind,disambiguator,body_hash,last_commit,start_byte,end_byte,start_line,end_line) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)");
  for (const a of anchorsJson.anchors ?? []) {
    insA.run(WORK_REF, a.id, a.file, JSON.stringify(a.symbolPath), a.kind, a.disambiguator ?? null, a.bodyHash, a.lastVerifiedCommit ?? null,
      a.loc?.startByte ?? null, a.loc?.endByte ?? null, a.loc?.startLine ?? null, a.loc?.endLine ?? null);
  }

  const insN = d.prepare("INSERT OR REPLACE INTO nodes(id,type,title,summary,body,anchors,generated_by) VALUES(?,?,?,?,?,?,?)");
  try {
    for (const name of readdirSync(join(dir, "nodes"))) {
      if (!name.endsWith(".md")) continue;
      const { fields, body } = tinyFrontmatter(readFileSync(join(dir, "nodes", name), "utf8"));
      const id = (fields.id as string) ?? name.replace(/\.md$/, "");
      insN.run(id, (fields.type as string) ?? "module", (fields.title as string) ?? "", (fields.summary as string) ?? "",
        body, JSON.stringify(Array.isArray(fields.anchors) ? fields.anchors : []), (fields.generatedBy as string) ?? null);
    }
  } catch { /* no nodes dir */ }

  const graph = readJson(join(dir, "graph.json"));
  if (graph?.edges) {
    const insE = d.prepare("INSERT INTO edges(from_id,to_id,type,ord,generated_by) VALUES(?,?,?,?,?)");
    for (const e of graph.edges) insE.run(e.from, e.to, e.type, e.order ?? null, e.generatedBy ?? null);
  }

  const setMeta = d.prepare("INSERT OR REPLACE INTO meta(k,v) VALUES(?,?)");
  for (const [file, key] of [["state.json", "state"], ["bugs.json", "bugs"], ["annotations.json", "annotations"], ["coverage.json", "coverage"], ["analyzers.json", "analyzers"], ["reviews.json", "reviews"]] as const) {
    const j = readJson(join(dir, file));
    if (j) setMeta.run(key, JSON.stringify(j));
  }
}
