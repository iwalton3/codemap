import { test } from "node:test";
import assert from "node:assert/strict";
import { team, settle } from "./oracle.js";
import { shareFinding } from "./ops-shared.js";
import { postRepairSort, recordRepairClaims, recordRepairEvidence, repairRecords } from "./ops/repairs.js";
import { releaseReaderBrief, submitReleaseVerdict, releaseHeldSort, releaseRuledSort } from "./ops/repair-release.js";
import { readerTranscript } from "./test-transcripts.js";
import { RepairConnection } from "./verifier-boundary.js";
import { repairFindingCompleteness, type RepairSortInput, type RepairEvidenceInput } from "./repair-records.js";
import { readFinding } from "./store.js";
import { rpc } from "./test-mcp.js";
import { requestRepairVerification, pendingRepairJobs } from "./ops/repair-verification.js";
import { headCommit } from "./git.js";
import { resolveSidecar } from "./sidecar-config.js";
import { findingScope } from "./shared-findings.js";
import { findingKeyScope } from "./review-target.js";
import { postRound, answerDirect, relayAnswer } from "./ops/decisions.js";
import { appendUnfolded } from "./test-door.js";
import { prefixReader, referencesFor, tipReader } from "./eventlog.js";
import { scanSidecar } from "./damage-scan.js";
import { decisionsView } from "./ops/decision-holds.js";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ok = (v: unknown) => assert.equal((v as { error?: string }).error, undefined, JSON.stringify(v));
const sort = (findingId: string, claims: string[]): Omit<RepairSortInput, "id"> => ({ classification: "implementation-defect", kind: "isolated",
  source: "owner worklist: fix both independent obligations", coverage: [{ findingId, claimIds: [`${findingId}:original`, ...claims] }],
  restsOn: [], provenance: "owner-reviewed", stakes: "high", assessments: [], disagreements: [] });
const sha = "a".repeat(40);
/** A write answers with the record's id (F7); the review is read back with repair_records. */
const sortsOf = async (root: string): Promise<any[]> => ((await repairRecords(root, 7)) as any).records.sorts;

test("repair ops preserve original scope and sync partial evidence", async () => {
  const t = await team(["alice@acme.test", "bob@acme.test"]);
  try {
    const root = t.all[0]!.repo, peer = t.all[1]!.repo;
    const f = await shareFinding(root, 7, { targetKind: "anchor", targetId: "src/pay.ts#transfer", text: "first and second obligations" }) as { id: string };
    ok(f);
    const claimed = await recordRepairClaims(root, 7, { findingId: f.id, parentId: `${f.id}:original`, reason: "separate independent clauses",
      claims: [{ text: "first obligation" }, { text: "second obligation" }] });
    ok(claimed);
    const [c1, c2] = (claimed as { claims: { id: string }[] }).claims.map(c => c.id) as [string, string];
    const posted = await postRepairSort(root, 7, sort(f.id, [c1, c2]));
    ok(posted);
    const sortId = (posted as { id: string }).id;
    const evidence: Omit<RepairEvidenceInput, "id"> = { sortId, witnessCommit: sha, baseCommit: sha, fixCommit: sha,
      coverage: [{ findingId: f.id, claimIds: [c1], result: "complete", reason: "first checked",
        claimResults: [{ claimId: c1, result: "complete", reason: "specific first claim" }] }],
      reproducer: [], regression: [{ id: "suite", command: "echo regression-only", commit: sha,
        environment: "isolated fixture", phase: "regression", outcome: "passed", exitCode: 0 }],
      inspected: [], noCheckReason: "no useful original reproducer supplied", rulingIds: [], attribution: [] };
    const pendingEvidence = recordRepairEvidence(root, 7, evidence);
    evidence.regression[0]!.command = "changed caller alias";
    const recorded = await pendingEvidence;
    ok(recorded);
    const evidenceId = (recorded as { id: string }).id;
    await settle(t);
    const ours = await repairRecords(root, 7), theirs = await repairRecords(peer, 7);
    assert.ok("records" in ours && ours.records && "records" in theirs && theirs.records);
    assert.deepEqual(ours.records, theirs.records);
    assert.equal(theirs.records.evidence[0]!.input.regression[0]!.command, "echo regression-only");
    assert.equal(repairFindingCompleteness(theirs.records, evidenceId, f.id), "partial");
    assert.equal(theirs.coverage![evidenceId]![0]!.completeness, "partial");
    assert.equal(theirs.records.claims[0]!.text, "first and second obligations");
    assert.notEqual((await readFinding(peer, f.id, { pr: 7 }))!.state, "resolved");
    assert.equal(theirs.records.sorts[0]!.eligible, true);
    const correction = await postRepairSort(root, 7, { ...sort(f.id, [c1, c2]), prior: sortId, reason: "a new classification" });
    assert.ok("id" in correction && !("records" in correction), JSON.stringify(correction).slice(0, 200));
    const unruled = await postRepairSort(root, 7, { ...sort(f.id, [c1, c2]), prior: sortId, reason: "as ruled", ruling: "ans_that_does_not_exist" });
    assert.match(String((unruled as { error?: string }).error), /not a verified, standing answer/, "R5: the op checks the ruling exists");
    // A retry of the same record is the same record, not a second, competing sort.
    const again = await postRepairSort(root, 7, sort(f.id, [c1, c2]));
    assert.ok("alreadyRecorded" in again && again.alreadyRecorded && again.id === sortId, JSON.stringify(again));
    assert.equal((await sortsOf(root)).length, 2);
    const chosen = await postRepairSort(root, 7, { ...sort(f.id, [c1, c2]), id: "s1" } as Omit<RepairSortInput, "id">);
    assert.match((chosen as { error: string }).error, /codemap assigns/);
    const malformed = await recordRepairEvidence(root, 7, { ...evidence, regression: [{ ...evidence.regression[0]!, exitCode: undefined }] });
    assert.match((malformed as { error: string }).error, /execution/);
    // F13 at the op: C3's evidence, a fix run that names the witness run instead of repeating its command.
    const c3 = await recordRepairEvidence(root, 7, { ...evidence, reproducer: [
      { id: "w", command: "npm test -- guard", commit: sha, environment: "scratch", phase: "witness", outcome: "failed", exitCode: 1 },
      { id: "f", command: "same command as w", commit: sha, environment: "scratch", phase: "fix", outcome: "passed", exitCode: 0 }] });
    assert.match(String((c3 as { error?: string }).error), /cannot meet the bar/);
    const pointer = join(root, ".codemap", "sidecar"), original = readFileSync(pointer, "utf8");
    try {
      writeFileSync(pointer, join(root, "missing-sidecar"));
      const unavailable = await repairRecords(root, 7);
      assert.ok("records" in unavailable && unavailable.records);
      assert.equal(unavailable.status, "blocked");
      assert.equal(unavailable.records.evidence.length, 1);
      const refused = await postRepairSort(root, 7, { ...sort(f.id, [c1]), source: "unavailable" });
      assert.ok("error" in refused);
    } finally { writeFileSync(pointer, original); }
  } finally { t.dispose(); }
});

test("D4 through the op: the connection fills each sorter's session; a caller's session is refused", async () => {
  const t = await team(["alice@acme.test"]);
  try {
    const root = t.all[0]!.repo;
    const f = await shareFinding(root, 7, { targetKind: "anchor", targetId: "src/pay.ts#transfer", text: "a guard is missing" }) as { id: string };
    ok(f);
    const conn = new RepairConnection("alice@acme.test");
    const dual = (children: (string | undefined)[], text: string): Omit<RepairSortInput, "id"> => ({ ...sort(f.id, []), source: text, provenance: "dual-sorted",
      assessments: children.map((child, i) => ({ identity: { principal: "alice@acme.test", ...(child ? { child } : {}) } as never, classification: "implementation-defect", reason: `${text}: sorter ${i}` })) });
    const posted = await postRepairSort(root, 7, dual([undefined, "a1234567"], "the session and its subagent"), conn) as any;
    ok(posted);
    const s = (await sortsOf(root)).find((x: any) => x.input.id === posted.id);
    assert.deepEqual(s.input.assessments.map((a: any) => a.identity), [{ principal: "alice@acme.test", session: conn.session },
      { principal: "alice@acme.test", session: conn.session, child: "a1234567" }]);
    assert.equal(s.eligible, true, s.holds.join());
    const twice = await postRepairSort(root, 7, { ...dual([undefined, undefined], "one reader twice"), prior: posted.id, reason: "next" }, conn) as any;
    assert.match(String(twice.error), /two independent sorters/);
    const named = await postRepairSort(root, 7, { ...dual(["a1", "a2"], "named"), prior: posted.id, reason: "next",
      assessments: [{ identity: { principal: "alice@acme.test", session: "mine" }, classification: "implementation-defect", reason: "r" }] } as never, conn) as any;
    assert.match(String(named.error), /leave `session` out/);
    const offline = await postRepairSort(root, 7, { ...dual(["a1", "a2"], "no connection"), prior: posted.id, reason: "next" }) as any;
    assert.match(String(offline.error), /over MCP/);
  } finally { t.dispose(); }
});

test("over MCP a connection that has worked cannot claim the verifier role; a claimed one cannot read the repair records", async () => {
  const t = await team(["alice@acme.test"]);
  try {
    const root = t.all[0]!.repo;
    const worked = await rpc(root, [{ name: "repair_records", arguments: { review: "7" } }, { name: "claim_verifier", arguments: {} }]);
    assert.doesNotMatch(worked[0]!, /^Error/);
    assert.match(worked[1]!, /before any other codemap call/);
    const verifier = await rpc(root, [{ name: "claim_verifier", arguments: {} }, { name: "repair_records", arguments: { review: "7" } }]);
    ok(JSON.parse(verifier[0]!));
    // B13: the records show the fixer's evidence and the other runs, which a blind verifier must not read.
    assert.match(verifier[1]!, /verifier role does not allow repair_records/);
  } finally { t.dispose(); }
});

test("K3 through the op: a correction removing a site is refused without a ruling, lands citing a logged answer, and adding a site is free", async () => {
  const t = await team(["alice@acme.test"]);
  try {
    const root = t.all[0]!.repo;
    const f = await shareFinding(root, 7, { targetKind: "anchor", targetId: "src/pay.ts#transfer", text: "same guard missing in three files" }) as { id: string };
    ok(f);
    const pattern = (sites: string[]) => ({ ...sort(f.id, []), kind: "pattern" as const, predicate: "missing guard", sites });
    const s0 = await postRepairSort(root, 7, pattern(["a.ts"])) as { id: string };
    ok(s0);
    const s1 = await postRepairSort(root, 7, { ...pattern(["a.ts", "b.ts", "c.ts"]), prior: s0.id, reason: "missed b.ts and c.ts" }) as { id: string };
    ok(s1);
    const narrow = { ...pattern(["a.ts"]), prior: s1.id, reason: "b.ts and c.ts only look alike" };
    const refused = await postRepairSort(root, 7, narrow);
    assert.match(String((refused as { error?: string }).error), /removes b\.ts, c\.ts from .* needs a logged ruling/);
    ok(await postRound(root, { round: { id: "R-sites", source: "the owner, on the pattern's sites" }, decisions: [{ id: "D-sites", round: "R-sites", ref: "D1", kind: "words",
      payload: { question: "D1: are b.ts and c.ts instances of the missing guard?", options: [{ label: "No" }, { label: "Yes" }] }, options: [{ label: "No", effects: [] }, { label: "Yes", effects: [] }] }] }));
    ok(await answerDirect(root, { decision: "D-sites", option: "No" }));
    const answer = (await decisionsView(root)).s.decisions.flatMap((d) => d.answers).find((a) => a.verified && !a.withdrawn)!;
    assert.ok(answer, "a verified, standing answer to cite");
    const ruled = await postRepairSort(root, 7, { ...narrow, ruling: answer.id }) as { id: string };
    ok(ruled);
    assert.deepEqual((await sortsOf(root)).filter(s => s.current).map(s => s.input.id), [ruled.id]);
    ok(await postRepairSort(root, 7, { ...pattern(["a.ts", "d.ts"]), prior: ruled.id, reason: "d.ts has it too" }));
  } finally { t.dispose(); }
});

test("B16: the same sort posted by an agent and then by its person are two records, so the person's authorship enters the log", async () => {
  const t = await team(["alice@acme.test"]);
  const before = process.env.CODEMAP_AGENT_MODEL;
  try {
    const root = t.all[0]!.repo;
    const f = await shareFinding(root, 7, { targetKind: "anchor", targetId: "src/pay.ts#transfer", text: "one obligation" }) as { id: string };
    ok(f);
    const same = sort(f.id, []);
    process.env.CODEMAP_AGENT_MODEL = "claude-opus-5";
    const byAgent = await postRepairSort(root, 7, same) as { id: string };
    ok(byAgent);
    assert.ok((await sortsOf(root)).find(s => s.input.id === byAgent.id)!.holds.some((h: string) => /principal authorship/.test(h)), "an agent's owner-reviewed sort is held");
    delete process.env.CODEMAP_AGENT_MODEL;
    // Not collapsed into the agent's record: it reaches the fold, which refuses a second sort of
    // sorted claims (plan 5.2). The person's authorship enters the log as a correction of it.
    const repost = await postRepairSort(root, 7, same) as { error?: string; alreadyRecorded?: boolean };
    assert.equal(repost.alreadyRecorded, undefined);
    assert.match(String(repost.error), /already sorted by/);
    const byPerson = await postRepairSort(root, 7, { ...same, prior: byAgent.id, reason: "owner reviewed" }) as { id: string };
    ok(byPerson);
    const mine = (await sortsOf(root)).find(s => s.input.id === byPerson.id)!;
    assert.ok(mine.current && mine.eligible);
  } finally {
    if (before === undefined) delete process.env.CODEMAP_AGENT_MODEL; else process.env.CODEMAP_AGENT_MODEL = before;
    t.dispose();
  }
});

test("O19: one sort may replace several current sorts at once, and they all stop being current", async () => {
  const t = await team(["alice@acme.test"]);
  try {
    const root = t.all[0]!.repo;
    const f1 = await shareFinding(root, 7, { targetKind: "anchor", targetId: "src/pay.ts#transfer", text: "one" }) as { id: string };
    const f2 = await shareFinding(root, 7, { targetKind: "anchor", targetId: "src/pay.ts#transfer", text: "two" }) as { id: string };
    const a = await postRepairSort(root, 7, sort(f1.id, [])) as { id: string };
    const b = await postRepairSort(root, 7, sort(f2.id, [])) as { id: string };
    ok(a); ok(b);
    const merged = await postRepairSort(root, 7, { ...sort(f1.id, []), coverage: [...sort(f1.id, []).coverage, ...sort(f2.id, []).coverage],
      priors: [a.id, b.id], reason: "one defect, sorted twice" }) as { id: string };
    ok(merged);
    assert.deepEqual((await sortsOf(root)).filter((s) => s.current).map((s) => s.input.id), [merged.id]);
  } finally { t.dispose(); }
});

test("D2 through the op: a held sort re-pointed to its decision is released by two readers' yes; a no keeps it held", async () => {
  const t = await team(["alice@acme.test"]);
  const dir = mkdtempSync(join(tmpdir(), "codemap-release-tx-"));
  try {
    const root = t.all[0]!.repo;
    ok(await postRound(root, { round: { id: "R-dir", source: "the owner, on the guard" }, decisions: [{ id: "D-dir", round: "R-dir", ref: "D1", kind: "words",
      payload: { question: "D1: which guard does transfer need?", options: [{ label: "Both" }, { label: "Neither" }] }, options: [{ label: "Both", effects: [] }, { label: "Neither", effects: [] }] }] }));
    ok(await answerDirect(root, { decision: "D-dir", option: "Both" }));
    const decision = (await decisionsView(root)).s.decisions.find((d) => (d.label ?? d.id) === "D-dir")!.id;
    const heldFor = async (text: string) => {
      const f = await shareFinding(root, 7, { targetKind: "anchor", targetId: `src/pay.ts#${text}`, text }) as { id: string };
      ok(f);
      const held = await postRepairSort(root, 7, { ...sort(f.id, []), classification: "design-defect", restsOn: ["D1"] }) as { id: string };
      ok(held);
      assert.match(String((await releaseReaderBrief(root, 7, { sort: held.id, slot: 1 }) as { error?: string }).error), /rests on no decision entry/);
      const repointed = await postRepairSort(root, 7, { ...sort(f.id, []), classification: "design-defect", restsOn: [`decision:${decision}`], prior: held.id, reason: "D1 is this decision" }) as { id: string };
      ok(repointed);
      return repointed.id;
    };
    const read = async (sortId: string, verdicts: ["yes" | "no", "yes" | "no"], agents: [string, string]) => {
      const refs = [];
      for (const slot of [1, 2] as const) {
        const brief = await releaseReaderBrief(root, 7, { sort: sortId, slot }) as { requestId: string; prompt: string };
        ok(brief);
        assert.match(brief.prompt, /which guard does transfer need/);
        const verdict = { requestId: brief.requestId, verdict: verdicts[slot - 1]!, rationale: `slot ${slot}` };
        const held = submitReleaseVerdict(root, verdict) as { receipt: string };
        ok(held);
        readerTranscript(dir, "5e55a0a0-0000-0000-0000-00000000000" + agents[slot - 1]!.slice(-1), agents[slot - 1]!, brief.prompt, "submit_release_verdict", verdict, held);
        refs.push({ requestId: brief.requestId, receipt: held.receipt });
      }
      return refs;
    };
    const yes = await heldFor("guarded");
    const released = await releaseHeldSort(root, 7, { sort: yes, readers: await read(yes, ["yes", "yes"], ["a1111111", "a2222222"]) }, dir) as any;
    ok(released);
    const s = (await sortsOf(root)).find((x: any) => x.input.id === released.id);
    assert.equal(s.input.provenance, "released");
    assert.deepEqual(s.input.restsOn, []);
    assert.equal(s.eligible, true, s.holds.join());
    const no = await heldFor("unguarded");
    const refused = await releaseHeldSort(root, 7, { sort: no, readers: await read(no, ["yes", "no"], ["a3333333", "a4444444"]) }, dir) as { error?: string };
    assert.match(String(refused.error), /stays held/);
    assert.match(String((await postRepairSort(root, 7, { ...sort("x", []), provenance: "released" } as never) as { error?: string }).error), /release_held_sort/);
  } finally { t.dispose(); rmSync(dir, { recursive: true, force: true }); }
});

test("R1, R2: a held sort leaves its hold on a verified standing ruling that unblocks every finding it covers, and on nothing less", async () => {
  const t = await team(["alice@acme.test"]);
  try {
    const root = t.all[0]!.repo, side = t.all[0]!.sidecar;
    const findings = async (n: number, name: string) => {
      const out: string[] = [];
      for (let i = 0; i < n; i++) {
        const f = await shareFinding(root, 7, { targetKind: "anchor", targetId: `src/pay.ts#${name}${i}`, text: `${name} ${i}` }) as { id: string };
        ok(f); out.push(f.id);
      }
      return out;
    };
    /** One decision over `fs` with these options, answered `pick` unless `pick` is undefined. */
    const ruled = async (label: string, fs: string[], options: { label: string; effects: any[] }[], pick?: string) => {
      ok(await postRound(root, { round: { id: `R-${label}`, source: "a review round" }, decisions: [{ id: label, round: `R-${label}`, ref: "D1", kind: "options",
        payload: { question: `D1: what of ${fs.join(", ")}?`, options: options.map((o) => ({ label: o.label })) }, options }] }));
      if (pick) ok(await answerDirect(root, { decision: label, option: pick }));
      const id = (await decisionsView(root)).s.decisions.find((d) => d.label === label)!.id;
      const held = await postRepairSort(root, 7, { ...sort(fs[0]!, []), coverage: fs.map((f) => ({ findingId: f, claimIds: [`${f}:original`] })),
        classification: "design-defect", restsOn: [`decision:${id}`] }) as { id: string };
      ok(held);
      return { decision: id, sort: held.id };
    };
    const unblock = (fs: string[]) => ({ findings: fs, on: "unblock" as const });
    const refute = (fs: string[]) => ({ findings: fs, on: "settle" as const, as: "refuted" as const });

    const all = await findings(3, "all");
    const happy = await ruled("d-all", all, [{ label: "Fix all", effects: [unblock(all)] }, { label: "Refute", effects: [refute(all)] }], "Fix all");
    const released = await releaseRuledSort(root, 7, { sort: happy.sort }) as any;
    ok(released);
    const s = (await sortsOf(root)).find((x: any) => x.input.id === released.id);
    assert.equal(s.input.provenance, "ruled");
    assert.deepEqual(s.input.restsOn, []);
    assert.equal(s.eligible, true, s.holds.join());

    const two = await findings(3, "two");
    const partial = await ruled("d-two", two, [{ label: "Fix two", effects: [unblock(two.slice(0, 2)), refute(two.slice(2))] }, { label: "Refute", effects: [refute(two)] }], "Fix two");
    assert.match(String((await releaseRuledSort(root, 7, { sort: partial.sort }) as any).error), new RegExp(`does not unblock ${two[2]}`));
    const settled = await findings(1, "settled");
    const settle = await ruled("d-settle", settled, [{ label: "Fix", effects: [unblock(settled)] }, { label: "Refute", effects: [refute(settled)] }], "Refute");
    assert.match(String((await releaseRuledSort(root, 7, { sort: settle.sort }) as any).error), /does not unblock/);

    // R1: words the transcript could not confirm are unverified, and release nothing.
    const relayed = await findings(1, "relayed");
    const unverified = await ruled("d-unv", relayed, [{ label: "Fix", effects: [unblock(relayed)] }, { label: "Refute", effects: [refute(relayed)] }]);
    const words = await relayAnswer(root, { round: "R-d-unv", decision: "d-unv", words: "Fix" }) as any;
    assert.equal(words.recorded, true, JSON.stringify(words));
    assert.equal(words.verified, false);
    assert.match(String((await releaseRuledSort(root, 7, { sort: unverified.sort }) as any).error), /no verified standing answer/);
    assert.match(String((await postRepairSort(root, 7, { ...sort("x", []), provenance: "ruled" } as never) as { error?: string }).error), /release_ruled_sort/);

    // The FOLD half: an event no conforming build writes is refused on read, against the log before it.
    const scope = (await repairRecords(root, 7) as { scope: string }).scope;
    const view = (await decisionsView(root)).s;
    const answerOf = (decision: string) => view.decisions.find((d) => d.id === decision)!.answers[0]!;
    const plant = async (held: { decision: string; sort: string }, fs: string[]) => {
      const answer = answerOf(held.decision);
      const ruling = { decision: held.decision, answer: answer.id, question: "D1", words: answer.words };
      const data = { ...sort(fs[0]!, []), id: `rs_planted_${held.sort}`, prior: held.sort, reason: "planted", coverage: fs.map((f) => ({ findingId: f, claimIds: [`${f}:original`] })),
        provenance: "ruled", release: { rulings: [ruling] } };
      const e = await appendUnfolded(side, scope, { principal: "alice@acme.test" }, "repair.sort-recorded", data.id, data);
      return (await referencesFor(scope)!(scope, e, [], prefixReader(tipReader(side), e.seq!))).map((r) => r.why);
    };
    assert.match((await plant(partial, two)).join(), new RegExp(`does not unblock ${two[2]}`));
    assert.match((await plant(unverified, relayed)).join(), /not the standing answer/);
    assert.ok((await scanSidecar(side)).damage, "and the damage scan, which runs that check on every read of the sidecar, finds it");
  } finally { t.dispose(); }
});

test("R2: a ruled release refuses while an intent comparison restricts a covered finding — at the op, and on read", async () => {
  const t = await team(["alice@acme.test"]);
  const prior = process.env.CODEMAP_PRINCIPAL;
  try {
    const root = t.all[0]!.repo, side = t.all[0]!.sidecar;
    const f = await shareFinding(root, 7, { targetKind: "anchor", targetId: "src/pay.ts#compared", text: "compared" }) as { id: string };
    ok(f);
    const decision = (id: string) => ({ id, round: `R-${id}`, ref: "D1", kind: "options" as const,
      payload: { question: `D1: what of ${f.id}?`, options: [{ label: "Fix" }, { label: "Refute" }] },
      options: [{ label: "Fix", effects: [{ findings: [f.id], on: "unblock" as const }] }, { label: "Refute", effects: [{ findings: [f.id], on: "settle" as const, as: "refuted" as const }] }] });
    for (const id of ["d-cmp", "d-other"]) ok(await postRound(root, { round: { id: `R-${id}`, source: "a review round" }, decisions: [decision(id)] }));
    ok(await answerDirect(root, { decision: "d-cmp", option: "Fix" }));
    // A second person's verified answer on ANOTHER decision naming the same finding: an intent
    // comparison nobody has run.
    process.env.CODEMAP_PRINCIPAL = "bob@acme.test";
    ok(await answerDirect(root, { decision: "d-other", option: "Fix" }));
    if (prior === undefined) delete process.env.CODEMAP_PRINCIPAL; else process.env.CODEMAP_PRINCIPAL = prior;
    const view = (await decisionsView(root)).s;
    const d = view.decisions.find((x) => x.label === "d-cmp")!;
    const held = await postRepairSort(root, 7, { ...sort(f.id, []), classification: "design-defect", restsOn: [`decision:${d.id}`] }) as { id: string };
    ok(held);

    assert.match(String((await releaseRuledSort(root, 7, { sort: held.id }) as any).error), /intent comparison/);

    const scope = (await repairRecords(root, 7) as { scope: string }).scope;
    const answer = d.answers.find((a) => a.verified)!;
    const data = { ...sort(f.id, []), id: "rs_planted_cmp", prior: held.id, reason: "planted", provenance: "ruled",
      release: { rulings: [{ decision: d.id, answer: answer.id, question: "D1", words: answer.words }] } };
    const e = await appendUnfolded(side, scope, { principal: "alice@acme.test" }, "repair.sort-recorded", data.id, data);
    const why = (await referencesFor(scope)!(scope, e, [], prefixReader(tipReader(side), e.seq!))).map((r) => r.why).join();
    assert.match(why, /intent comparison/);
  } finally {
    if (prior === undefined) delete process.env.CODEMAP_PRINCIPAL; else process.env.CODEMAP_PRINCIPAL = prior;
    t.dispose();
  }
});

test("F5: re-pointing what a dual-sorted sort rests on keeps its two sorters, whoever posts the correction", async () => {
  const t = await team(["alice@acme.test"]);
  try {
    const root = t.all[0]!.repo;
    const f = await shareFinding(root, 7, { targetKind: "anchor", targetId: "src/pay.ts#f5", text: "f5 obligation" }) as { id: string };
    ok(f);
    const reading = (child?: string, reason = "a missing guard") => ({ identity: { principal: "alice@acme.test", ...(child ? { child } : {}) } as never, classification: "implementation-defect", reason });
    const first = new RepairConnection("alice@acme.test"), later = new RepairConnection("alice@acme.test");
    const posted = await postRepairSort(root, 7, { ...sort(f.id, []), provenance: "dual-sorted", assessments: [reading(), reading("a1234567")] }, first) as { id: string };
    ok(posted);
    const repointed = await postRepairSort(root, 7, { ...sort(f.id, []), provenance: "dual-sorted", prior: posted.id, reason: "waits on the owner",
      restsOn: ["needs the owner's call"], assessments: [reading(), reading("a1234567")] }, later) as { id: string };
    ok(repointed);
    const ids = (id: string) => sortsOf(root).then((s) => s.find((x) => x.input.id === id)!.input.assessments.map((a: any) => a.identity));
    assert.deepEqual(await ids(repointed.id), await ids(posted.id), "the original readers, not the correcting session");
    assert.notEqual((await ids(repointed.id))[0].session, later.session);
    const reread = await postRepairSort(root, 7, { ...sort(f.id, []), provenance: "dual-sorted", prior: repointed.id, reason: "read again", restsOn: ["needs the owner's call"],
      assessments: [reading(undefined, "a different reading"), reading("a7654321", "a different reading")] }, later) as { id: string };
    ok(reread);
    assert.equal((await ids(reread.id))[0].session, later.session, "a changed reading is a new reading: new readers");
    const g = await shareFinding(root, 7, { targetKind: "anchor", targetId: "src/pay.ts#f5b", text: "the same defect again" }) as { id: string };
    ok(g);
    const widened = await postRepairSort(root, 7, { ...sort(f.id, []), coverage: [f.id, g.id].map((id) => ({ findingId: id, claimIds: [`${id}:original`] })),
      provenance: "dual-sorted", prior: reread.id, reason: "g is the same defect", restsOn: ["needs the owner's call"],
      assessments: [reading(undefined, "a different reading"), reading("a1111111", "a different reading")] }, first) as { id: string };
    ok(widened);
    assert.deepEqual((await ids(widened.id)).map((i: any) => [i.session, i.child]), [[first.session, undefined], [first.session, "a1111111"]],
      "a correction that widens coverage reads the new claims: its readers are the ones who posted it");
  } finally { t.dispose(); }
});

test("2a: a request on a sort from before stakes is answered with a note, and fresh dual sorters take it to one slot", async () => {
  const t = await team(["alice@acme.test"]);
  try {
    const root = t.all[0]!.repo, side = t.all[0]!.sidecar, head = headCommit(root)!;
    const f = await shareFinding(root, 7, { targetKind: "anchor", targetId: "src/pay.ts#legacy", text: "legacy obligation", sourceRef: head }) as { id: string };
    ok(f);
    const cfg = resolveSidecar(root)!, scope = findingScope(findingKeyScope(cfg, 7));
    const legacy = { ...sort(f.id, []), id: "rs_legacy", stakes: undefined };
    await appendUnfolded(side, scope, { principal: "alice@acme.test" }, "repair.sort-recorded", legacy.id, { ...legacy }, { writer: "w_legacy", eventSchema: 5 });
    // On the remote, as an older build's write would be.
    for (const a of [["add", "-A"], ["commit", "-qm", "an older build's sort"], ["push", "-q", "origin", "HEAD"]])
      assert.equal(spawnSync("git", ["-c", "user.email=x@x", "-c", "user.name=x", ...a], { cwd: side }).status, 0, a.join(" "));
    const evidence = (sortId: string) => recordRepairEvidence(root, 7, { sortId, witnessCommit: head, baseCommit: head, fixCommit: head,
      coverage: [{ findingId: f.id, claimIds: [`${f.id}:original`], result: "complete", reason: "r", claimResults: [{ claimId: `${f.id}:original`, result: "complete", reason: "r" }] }],
      reproducer: [], regression: [], inspected: [{ source: "src/pay.ts", commit: head, reasoning: "read" }], noCheckReason: "no runnable check", rulingIds: [], attribution: [] }) as Promise<{ id: string }>;
    const orchestrator = new RepairConnection("alice@acme.test");
    const before = await requestRepairVerification(root, 7, { sortId: legacy.id, evidenceId: (await evidence(legacy.id)).id }, orchestrator) as { id: string; note?: string };
    ok(before);
    assert.match(String(before.note), /no stakes.*two verifier slots/);
    const sorters = new RepairConnection("alice@acme.test");
    const lowered = await postRepairSort(root, 7, { ...sort(f.id, []), provenance: "dual-sorted", prior: legacy.id, reason: "stakes, read fresh", stakes: "low",
      assessments: [{ identity: { principal: "alice@acme.test" } as never, classification: "implementation-defect", reason: "no money, no data loss" },
        { identity: { principal: "alice@acme.test", child: "a2222222" } as never, classification: "implementation-defect", reason: "test-only change" }] }, sorters) as { id: string };
    ok(lowered);
    const after = await requestRepairVerification(root, 7, { sortId: lowered.id, evidenceId: (await evidence(lowered.id)).id }, orchestrator) as { id: string; note?: string };
    ok(after);
    assert.equal(after.note, undefined);
    const jobs = await pendingRepairJobs(root, 7) as { jobs: { requestId: string; slot?: number }[] };
    assert.deepEqual(jobs.jobs.filter((j) => j.requestId === after.id).map((j) => j.slot), [1], "one verifier");
  } finally { t.dispose(); }
});
