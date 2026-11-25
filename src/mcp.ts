/**
 * codemap MCP server — zero dependencies, workspace-aware.
 *
 * MCP's stdio transport is newline-delimited JSON-RPC 2.0: one JSON message per
 * line each way. stdout is the protocol channel — logging goes to stderr.
 *
 * Launch with either a single repo (single-universe) or a workspace manifest:
 *   node dist/mcp.js /working/Acme.API
 *   node dist/mcp.js /working/codemap.workspace.json
 *   node dist/mcp.js --existing .     # one config for every directory: never creates a store
 *
 * Per-universe tools take an optional `universe` (defaults to the primary), so
 * one server serves several projects concurrently and links them at boundaries.
 */

import { isAbsolute } from "node:path";
import { existsSync } from "node:fs";
import { storeFile } from "./store-door.js";
import * as ops from "./ops.js";
import * as shared from "./ops-shared.js";
import { branchKeyFor } from "./review-target.js";
import { markAgentSession, markObservedClient, resolvePrincipal } from "./identity.js";
import * as multi from "./multi.js";
import { loadWorkspace, type Workspace, type Universe } from "./workspace.js";
import { METHODOLOGY } from "./guide.js";
import { analyzeMarten } from "./analyzers/marten.js";
import { enableAnalyzer } from "./analyzers/run.js";
import { markReviewed, markReviewedBatch, unmarkReviewed } from "./reviews.js";
import { withLock, holdsLock } from "./lock.js";
import { SIGN_OFF_AXES, EVIDENCE_KINDS, OPERATION_KINDS } from "./schema.js";
import { applicationReaderBrief, submitApplicationVerdict, recordApplicationVerdict, applyRuling } from "./ops/ruling-application.js";
import { questionnaireStatus, waitQuestionnaireStatus } from "./ops/questionnaire-status.js";
import { comparisonDetail, requestComparison, comparisonBrief, submitComparisonJudgment, recordComparisonJudgment, comparisonResolutionBrief, resolveComparison } from "./ops/comparisons.js";
import { RepairConnection } from "./verifier-boundary.js";
import { holdsReaderWork } from "./reader-local.js";
import { asLockout, foldDefectGate, lockoutGate } from "./lockout-gate.js";
import { setProcessSessionKind } from "./sync-session.js";
import { projectRulesOnOpen } from "./rules-projection.js";

/** The tools a locked store still runs: they fetch, re-check, and are how a lock clears. */
const RUNS_WHILE_LOCKED = new Set(["sync", "pull", "staged", "discard", "drop_staged"]);

/**
 * Tools that write to a universe's `.codemap/` are held under the write lock, so a
 * concurrent CLI run or a second agent cannot clobber a read-modify-write.
 *
 * Declared as `mutates: true` on the tool ITSELF rather than in a separate list of
 * names. That list drifted from the handlers twice: `close_finding` ran unlocked,
 * and so did `triage` and `triage_derive` — the latter rewriting the whole triage
 * store on every call. A flag beside the handler cannot fall out of step with it.
 */

// Anti-self-vouching guard: node ids this MCP CONNECTION authored/edited this
// session. An agent can't `sanity_check` (or agent-review) a doc its own
// connection wrote — the `checked` tier only means it, only means a *different*
// session corroborated. A later connection starts fresh, so it may check.
const authoredHere = new Set<string>();
const trackAuthored = (r: any) => { if (r && r.ok && r.id) authoredHere.add(r.id); return r; };
const guardSelfCheck = (u: string, targetKind: string, targetId: string) =>
  targetKind === "node" && authoredHere.has(targetId)
    ? { error: `this connection authored "${targetId}" — a different session must sanity-check it (no self-vouching)` }
    : null;

const PROTOCOL_VERSION = "2024-11-05";

// No fallback to the working directory (owner, 2026-10-16: "a bare codemap mcp should just be
// refused"): a server started in a worktree would create an empty store and serve an empty map.
// `--existing` is for a launch configured once for every directory (Codex's `mcp --existing .`):
// it may use a store, never create one (owner, 2026-10-16).
const existingOnly = process.argv.includes("--existing");
const target = process.argv.slice(2).find((a) => a !== "--existing") ?? process.env.CODEMAP_ROOT;
if (!target) {
  process.stderr.write("codemap-mcp: name the repo or workspace to serve: `codemap mcp [--existing] <repo|codemap.workspace.json>`\n");
  process.exit(1);
}
let ws: Workspace;
try {
  ws = await loadWorkspace(target);
} catch (e: any) {
  process.stderr.write(
    `codemap-mcp: failed to load workspace "${target}": ${e?.message ?? e}\n` +
      `  Expected a repo directory or a valid codemap.workspace.json manifest.\n`,
  );
  process.exit(1);
}
// Before anything opens a store. A store this server creates is empty, and its rules write
// would replace a good generated set with "None.".
const hadStore = ws.universes.map((u) => u.path).filter((p) => existsSync(storeFile(p)));
if (existingOnly && hadStore.length < ws.universes.length) {
  const missing = ws.universes.filter((u) => !hadStore.includes(u.path)).map((u) => u.path);
  process.stderr.write(`codemap-mcp: --existing and no codemap store at ${missing.join(", ")}; run \`codemap init\` there to serve it\n`);
  process.exit(1);
}

/** This MCP connection's repair standing: the verifier claim, held in memory for its life. */
const connection = new RepairConnection(resolvePrincipal(ws.primary.path) ?? "");
interface Ctx {
  ws: Workspace;
  universe: Universe;
}

/**
 * Reader work is saved in the store of the universe that issued it, and no launch prompt names
 * that universe, so a subagent's call without `universe` would reach the primary and be told
 * there was no such brief (F6). These tools take the universe that holds the ids they carry.
 */
const READER_TOOLS = new Set(["repair_brief", "repair_batch_brief", "repair_derived_check", "repair_verification", "repair_arbitration", "record_repair_verification",
  "submit_release_verdict", "release_held_sort", "submit_verdict", "record_reading",
  "submit_operation_signoff_verdict", "record_operation_signoff_verdict", "apply_operation_signoff",
  "submit_application_verdict", "record_application_verdict", "apply_ruling",
  "submit_comparison_judgment", "record_comparison_judgment", "submit_withdrawal_verdict", "withdraw_decision"]);
/** Brief results say which universe they belong to, so a reader can pass it (F6). */
const BRIEF_TOOLS = new Set(["repair_brief", "repair_batch_brief", "release_reader_brief", "reader_brief", "operation_signoff_reader_brief",
  "application_reader_brief", "comparison_reader_brief", "withdrawal_reader_brief"]);
const READER_KEYS = ["requestId", "request", "batch", "receipt"];

function readerUniverse(ws: Workspace, name: string, args: Record<string, unknown>): Universe | undefined {
  if (args.universe !== undefined || ws.universes.length < 2 || !READER_TOOLS.has(name)) return undefined;
  const ids: string[] = [];
  const take = (o: unknown) => {
    if (!o || typeof o !== "object") return;
    for (const k of READER_KEYS) if (typeof (o as Record<string, unknown>)[k] === "string") ids.push((o as Record<string, string>)[k]!);
  };
  take(args);
  // One level down: `reader`, and each of `readers`.
  for (const v of Object.values(args)) for (const x of Array.isArray(v) ? v : [v]) take(x);
  const answers = (name === "submit_verdict" || name === "record_reading") && typeof args.answer === "string" ? [args.answer] : [];
  if ((!ids.length && !answers.length) || holdsReaderWork(ws.primary.path, ids, answers)) return undefined;
  const holders = ws.universes.filter((u) => !u.primary && holdsReaderWork(u.path, ids, answers));
  return holders.length === 1 ? holders[0] : undefined;
}

interface Tool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  /** Writes to `.codemap/` — run under the cross-process write lock. */
  /** A function when only some calls write: `check_stale` with `at` is read-only. */
  mutates?: boolean | ((args: any) => boolean);
  handler: (args: any, ctx: Ctx) => Promise<unknown>;
}

/**
 * `at` on a read tool: answer at a commit instead of the working tree. The agent in a
 * worktree names its BRANCH; the answer carries `at: {ref, sha}` and lists the uncommitted
 * files it did not include.
 */
const AT = {
  type: "string",
  description: "Answer at this commit (a branch, tag or sha) instead of the working tree — how an agent in a git worktree reads its own branch. Built from git objects, no checkout. The answer's `at` names the commit it read and lists any uncommitted files that branch's worktree has, which it does not include.",
};
const DIRTY = {
  type: "boolean",
  description: "With `at` a branch: also read that branch's worktree's UNCOMMITTED files, laid over the commit. Review state stays the commit's — review does not cover uncommitted changes.",
};
/**
 * `at` on a write: record against a commit instead of the checkout. Not `AT` — that one is
 * a read view, and "answer at" is the wrong promise for a record.
 */
const RECORD_AT = (what: string) => ({
  type: "string",
  description: `Record against this commit (a branch, tag or sha) instead of the checkout — for an agent in a worktree, or one that read the code at a commit it did not check out. ${what} Refused if this clone cannot read the commit.`,
});
/** For a derived view, which is generated from the working tree only and says so rather than answer about the wrong tree. */
const refuseAt = (a: { at?: string }) => a.at
  ? { error: "this view is generated from the working tree's analyzer output and cannot answer at a commit yet; `at` is supported by context, search, get_node, get_anchor and check_stale" }
  : null;

// A string arg the op will `.trim()`, as JSON may send a number. Absent stays absent:
// `String(undefined)` is "undefined", which an op would read as a value.
const str = (v: unknown): string | undefined => v == null ? undefined : String(v);

// Build an object schema; `perUniverse` appends the optional universe selector.
const obj = (
  properties: Record<string, unknown>,
  required: string[] = [],
  perUniverse = true,
): Record<string, unknown> => ({
  type: "object",
  properties: perUniverse
    ? { ...properties, universe: { type: "string", description: "Universe id (default: primary)." } }
    : properties,
  required,
  additionalProperties: false,
});

/**
 * §5 of docs/findings-publishing-spec.md, verbatim in every tool that writes a
 * `comment`. It is the part that determines whether the feature works: a bare
 * "write a short version" reliably yields an ABSTRACT of the finding, which is a
 * different document from a comment to the person who has to fix it. The worked
 * example is what makes the difference, so it travels with the rule.
 */
const COMMENT_CONTRACT =
  "\n\n`comment` — READ BY THE PR SUBMITTER, who wants to know what is broken and what to do about it. They do not want the investigation. IT IS THE WHOLE MESSAGE THEY GET: they never see the finding as filed, your `text`, the `disposition`, or any earlier revision. So a comment opening \"confirmed\", \"as filed\", \"wider than reported\", \"partly right\" or \"still open\" is written against a baseline the reader does not have. At most 800 characters (over-length is REFUSED, not trimmed). Three parts, in order:\n"
  + "  1. WHAT IS BROKEN — one sentence, stated as a defect, not as a suspicion.\n"
  + "  2. WHERE / THE EVIDENCE — file:line plus the smallest quote that proves it.\n"
  + "  3. THE ASK — the change, or the decision needed.\n"
  + "ORDER BY DISPOSITION — stating every verdict in ABSOLUTE terms, as a fact about the code. A `partial` or `rerated` one leads with THE DEFECT THAT REMAINS, written in full as if filed fresh; name the cleared half only if the submitter would otherwise go hunting for it, and state it as a fact (\"the read side is safe — every consumer treats undefined as not-accepted\"), never as a retraction. A real `partial` that opened \"X cannot express this, so the ad-hoc filter is correct\" read as a refutation on a skim and was dropped by a reviewer filtering refutations out. `refuted` is the one disposition with a shared baseline — it goes out only where the human already raised the concern ON the pull request — so it leads with the withdrawal, said as what the code does correctly.\n"
  + "ENFORCED, like the length cap: an opening that grades the finding (\"Confirmed…\", \"Partial —\", \"Real, but…\", \"Still open:\") is REFUSED, as is a withdrawal lead (\"Withdrawing this…\") on any disposition but `refuted`. The check reads the first few words only, so a defect sentence that happens to start on one of those words (\"Partial writes are not rolled back — …\") passes.\n"
  + "Omit: how you found it, what you ruled out, what you checked and cleared, why it was filed, tool names, and any narration of your own process. Those go in `text`, which is not published.\n"
  + "GOOD: \"The by-id branch has no tenant predicate — `CreateTicket.cs:1006` queries `Aircraft` on `x.Id == request.AircraftId.Value` while the registration branch below scopes to `x.OperatorId == operatorId`. Add the same `.Where`. Currently an existence oracle over the aircraft table (`:512` blocks the actual attach, so this is not an IDOR).\"\n"
  + "BAD: the same finding written for the map — opening \"PARTLY CONFIRMED — the missing predicate is real; the stated IMPACT is overstated\", then three paragraphs of what was traced and a severity re-rating discussion. All correct, all valuable in `text`, all noise to the person who has to fix it.\n"
  + "ALSO BAD: \"Confirmed and wider than filed: five fields, not three.\" — short, on-topic, and still unreadable: \"wider than filed\" and \"not three\" cite a filing the reader has never seen. Say what the five fields are and what is wrong with them.";

const DISPOSITION_DOC =
  "What triage CONCLUDED about the finding: \"open\" (filed, nobody has checked it — the default), \"confirmed\" (real as filed), \"partial\" (real in part; `comment` states the part that is real, in full), \"rerated\" (real, but the severity or impact differs from as-filed), \"refuted\" (not a defect — a false positive), \"accepted\" (real, deliberately not being fixed). Only confirmed/partial/rerated go to the submitter unasked; the rest stay on the map unless the human names them.\n\nThis axis is about the CLAIM, never about what was done. A finding somebody has since FIXED is still `confirmed` — set `remediation` for that. Revising a fixed finding to `refuted` marks a real defect a false positive, and \"which of my findings were wrong?\" then contains the ones that were most right.";


/**
 * The declared `enum`s, actually enforced.
 *
 * They were documentation: nothing validated `inputSchema`, so a value the schema
 * forbade reached the handler and whatever that handler did with it was the contract.
 * `annotate`'s enum dropped `"finding"` when findings moved to `report_defect` and the
 * path stayed fully open — the tool went on filing them for as long as anybody kept
 * passing the old value, which is how a closed create path keeps refilling a store.
 *
 * ENUMS ONLY, deliberately. `required` is not enforced here because the handlers already
 * refuse missing fields with errors that say what the field is FOR, and a generic
 * "missing required property" would be a worse message in every one of those cases. An
 * enum has no such handler-level equivalent: the values are the whole meaning.
 */
function violates(schema: unknown, args: Record<string, unknown>, path = ""): string | null {
  const props = (schema as { properties?: Record<string, unknown> })?.properties;
  if (!props) return null;
  // Undeclared properties, where the schema says there are none. `obj()` has always
  // emitted `additionalProperties: false` and nothing enforced it, so any field a HANDLER
  // happened to read was reachable whether or not the tool offered it. That is how
  // `{agent: false}` reached `resolveActor` and forged a principal, and how `promotedFrom`
  // reached `recordAudit` without passing `promote_audit`'s default-branch and
  // not-superseded gates. `required` is still deliberately unenforced, for the reason
  // below; this is the opposite direction and carries none of that cost — a parameter the
  // tool does not offer has no handler-level message to lose.
  if ((schema as { additionalProperties?: unknown }).additionalProperties === false) {
    const extra = Object.keys(args ?? {}).filter((k) => !(k in props));
    if (extra.length) {
      return `unknown parameter${extra.length > 1 ? "s" : ""} ${extra.map((x) => JSON.stringify(x)).join(", ")}`
        + `${path ? ` in ${path}` : ""} — this tool does not take ${extra.length > 1 ? "them" : "it"}`;
    }
  }
  for (const [k, spec] of Object.entries(props)) {
    const v = args?.[k];
    if (v === undefined || v === null) continue;
    const s = spec as { enum?: unknown[]; type?: string; properties?: unknown; items?: unknown };
    const where = path ? `${path}.${k}` : k;
    if (s.enum && !s.enum.includes(v)) {
      return `${where} must be one of ${s.enum.map((x) => JSON.stringify(x)).join(", ")} — got ${JSON.stringify(v)}`;
    }
    // One level in, because a discriminated `context` object is exactly where the
    // valuable enum lives (`report_defect`), and it is not a top-level property.
    if (s.type === "object" && s.properties && typeof v === "object" && !Array.isArray(v)) {
      const inner = violates(s, v as Record<string, unknown>, where);
      if (inner) return inner;
    }
  }
  return null;
}

/**
 * The surface is large on purpose, and the obvious tidy-up — collapsing sibling reads
 * behind one `kind` parameter — costs more than the tool count it saves.
 *
 * A tool is two things besides a handler: a DESCRIPTION, which is where per-call
 * steering lives ("read this before filing", `context`'s ANSWER-FIRST), and a NAME.
 * Which of the two actually reaches an agent depends on the client:
 *
 *  - A client that sends every tool eagerly puts the descriptions in context, so the
 *    steering lands before the agent picks. Merging six `shared_*` reads into one tool
 *    turns six pre-write nudges into one description, read once, by an agent that has
 *    already decided.
 *  - A client that DEFERS tools (Claude Code does) sends only names; the schema and
 *    description load on demand. The description then arrives AFTER the choice — too
 *    late to redirect anything — so the name is the whole steering surface, and
 *    `event_matrix` is findable where `view(kind:"matrix")` is not.
 *
 * Both readings point the same way. Never put a guard in a description: COD-24 is the
 * standing evidence that unenforced steering does not reach the consumer, and deferral
 * is a second, independent reason it may not even arrive. Guards are refusals in the
 * handler. Descriptions are for agents that already got here, and names are for the
 * ones still looking.
 */
const APPLICATION_ISSUE_REF = {
  type: "object", description: "Exact shared finding or bug identity. Supply kind, universe, id and source scope; findings also need their owning review key. A display label is not an identity.",
  properties: {
    kind: { type: "string", enum: ["finding", "bug"] },
    universe: { type: "string", description: "The issue's universe key." },
    id: { type: "string", description: "The exact finding or bug ID." },
    scope: { type: "string", description: "The authoritative findings/... or bugs/... sidecar scope." },
    review: { type: "string", description: "Required for a finding: exact owning PR number or branch:<name> review key." },
  }, required: ["kind", "universe", "id", "scope"], additionalProperties: false,
};
const APPLICATION_RECEIPT_REF = {
  type: "object", description: "A recorded independent reader's exact request and successful submit-call receipt.",
  properties: {
    requestId: { type: "string" }, receipt: { type: "string" },
    agentId: { type: "string", description: "The independently launched subagent's ID, as the record tool returned it." },
    callId: { type: "string", description: "That subagent's submit call id, as the record tool returned it." },
  }, required: ["requestId", "receipt", "agentId", "callId"], additionalProperties: false,
};
const RECORD_BY_RECEIPT = obj({ requestId: { type: "string" }, receipt: { type: "string", description: "The receipt the reader's submit call returned." } }, ["requestId", "receipt"]);

const repairString = { type: "string" };
const repairStrings = { type: "array", items: repairString };
const repairIdentity = obj({ principal: repairString,
  child: { ...repairString, description: "A subagent sorter's agent id, as its Agent result shows it. Omit for this session's own reading; codemap fills the session." } }, ["principal"], false);
const reportedSortReceipt = obj({ id: repairString, source: repairString, content: repairString }, ["id", "source", "content"], false);
const repairCoverage = { findingId: repairString, claimIds: repairStrings };
const repairResult = { type: "string", enum: ["complete", "partial", "unknown"] };
const repairRun = obj({ id: repairString, command: repairString, commit: repairString, environment: repairString,
  phase: { type: "string", enum: ["witness", "fix", "regression", "mutation"], description: "mutation: run at the fix commit with the change named in `mutation` applied; it must fail. It stands in for the witness failure only on a sort marked `testGap`." },
  outcome: { type: "string", enum: ["passed", "failed", "unknown"] },
  exitCode: { type: "integer" }, stdout: repairString, stderr: repairString, reason: repairString,
  mutation: obj({ site: { ...repairString, description: "file:line or symbol mutated" }, change: { ...repairString, description: "what was changed, exactly" } }, ["site", "change"], false) },
  ["id", "command", "commit", "environment", "phase", "outcome"], false);
const repairSortSchema = obj({ prior: repairString,
  priors: { ...repairStrings, description: "Several current sorts this one replaces at once (a merge); `prior` names one." },
  reason: repairString, classification: repairString,
  kind: { type: "string", enum: ["isolated", "pattern"] }, coverage: { type: "array", items: obj(repairCoverage, ["findingId", "claimIds"], false) },
  predicate: repairString, sites: repairStrings, refutationSubtype: { type: "string", enum: ["factual", "scope", "assumed"] },
  restsOn: repairStrings, source: repairString, provenance: { type: "string", enum: ["owner-reviewed", "dual-sorted"] },
  stakes: { type: "string", enum: ["high", "low"], description: "Required. How many verifiers close it: low, one; high, two and an arbitrator on disagreement. The sorters' judgment against a standing CLAUDE.md definition, else the owner's five conditions; sorters disagree → high. A correction may raise it, never lower it, with one exception: a sort posted before stakes existed reads as high, and a dual-sorted correction by fresh sorters (not the prior sort's) may set it low." },
  testGap: { type: "boolean", enum: [true], description: "Set only when the sorters agree every claim this sort covers is a missing test: a mutation run red at the fix then stands in for the witness red. Sorters who disagree mean no marker; a sort that would mix a behaviour claim and a test gap is split into two. Not on a refutation." },
  assessments: { type: "array", items: obj({ identity: repairIdentity, classification: repairString, reason: repairString, receipt: reportedSortReceipt }, ["identity", "classification", "reason"], false) },
  disagreements: { type: "array", items: obj({ id: repairString, text: repairString }, ["id", "text"], false) },
  arbitration: obj({ addresses: repairStrings, reason: repairString, identity: repairIdentity, receipt: reportedSortReceipt }, ["addresses", "reason", "identity"], false),
  ruling: { ...repairString, description: "A logged decisions answer: why the sites or claims this correction removes are not instances. Required only then; a ruling cited here never drops `restsOn` (release_ruled_sort does)." } },
  ["classification", "kind", "coverage", "restsOn", "source", "provenance", "stakes", "assessments", "disagreements"], false);
const repairEvidenceSchema = obj({ sortId: repairString, witnessCommit: repairString, baseCommit: repairString, fixCommit: repairString,
  coverage: { type: "array", items: obj({ ...repairCoverage, result: repairResult, reason: repairString,
    claimResults: { type: "array", items: obj({ claimId: repairString, result: repairResult, reason: repairString }, ["claimId", "result", "reason"], false) } },
    ["findingId", "claimIds", "result", "reason", "claimResults"], false) },
  reproducer: { type: "array", items: repairRun }, regression: { type: "array", items: repairRun },
  patternEnumeration: obj({ expected: repairStrings, actual: repairStrings, method: repairString }, ["expected", "actual", "method"], false),
  siteBugs: { type: "array", description: "Each pattern site you filed with file_site_bug instead of fixing, with the id it returned: the blind verifier is told them, and reports those sites by these ids.",
    items: obj({ findingId: repairString, site: repairString, bug: repairString }, ["findingId", "site", "bug"], false) },
  inspected: { type: "array", items: obj({ source: repairString, commit: repairString, reasoning: repairString }, ["source", "commit", "reasoning"], false) },
  noCheckReason: repairString, rulingIds: repairStrings,
  attribution: { type: "array", items: obj({ file: repairString, hunk: repairString, claimIds: repairStrings }, ["file", "hunk", "claimIds"], false) } },
  ["sortId", "witnessCommit", "baseCommit", "fixCommit", "coverage", "reproducer", "regression", "inspected", "rulingIds", "attribution"], false);

/** What one verifier submits per claim — the shape `resultError` checks (G8: F37). */
const repairClaimVerdictSchema = obj({
  findingId: repairString, claimId: repairString,
  verdict: { type: "string", enum: ["fixed", "factually-refuted", "invalid", "decision-needed", "unknown"] },
  reason: repairString, grade: { type: "string", enum: ["executable", "inspection", "none"] },
  executions: { type: "array", items: repairRun },
  inspected: { type: "array", items: obj({ source: repairString, commit: repairString, reasoning: repairString }, ["source", "commit", "reasoning"], false) },
  noCheckReason: repairString,
  basis: obj({ tests: { type: "boolean" }, reason: repairString }, ["tests", "reason"], false),
  sites: { type: "array", items: obj({ site: repairString, bug: repairString }, ["site"], false) },
}, ["findingId", "claimId", "verdict", "reason", "grade", "executions", "inspected"], false);
const repairAddressSchema = obj({ findingId: repairString, claimId: repairString, reason: repairString,
  verdict: { type: "string", enum: ["fixed", "factually-refuted", "invalid", "decision-needed", "unknown"] } }, ["findingId", "claimId", "reason", "verdict"], false);

const tools: Tool[] = [
  {
    name: "claim_verifier",
    description: "Make this session a dedicated repair verifier: call it before any other codemap tool on this connection, which may then only read briefs and records and submit verification. A subagent verifier needs no claim.",
    inputSchema: obj({}, [], false),
    handler: async () => { const r = connection.claim(); return r.ok ? { ok: true, identity: connection.identity() } : r; },
  },
  {
    name: "repair_request",
    description: "Ask for independent verification of a repair from an eligible current sort and evidence record. Freezes the claims, sort, evidence, pinned commits and ruling context.",
    inputSchema: obj({ review: { type: "string" }, sortId: { type: "string" }, evidenceId: { type: "string" } }, ["review", "sortId", "evidenceId"]),
    mutates: true,
    handler: (a, c) => ops.requestRepairVerification(c.universe.path, a.review, a, connection),
  },
  {
    name: "repair_pending",
    description: "The repair verification jobs open on a review: request ids, open verifier slots, and whether an arbitration is needed. Blind — no verdict, evidence or conclusion. A claimed verifier reads this first.",
    inputSchema: obj({ review: { type: "string" } }, ["review"]),
    handler: (a, c) => ops.pendingRepairJobs(c.universe.path, a.review),
  },
  {
    name: "repair_brief",
    description: "The blind brief for one verifier slot (1 or 2) or the arbitrator of a repair request, and the exact launch prompt for a subagent verifier, if you are delegating. No other verdict is shown.",
    inputSchema: obj({ review: { type: "string" }, requestId: { type: "string" }, role: { type: "string", enum: ["verifier", "arbitrator"] }, slot: { type: "integer", enum: [1, 2] },
      derived: { type: "string", description: "Slot 2 of a high-stakes request, step 2: the receipt repair_derived_check returned you. Without it you are given step 1 again." } }, ["review", "requestId", "role"]),
    mutates: true,
    handler: (a, c) => ops.repairVerificationBrief(c.universe.path, a.review, a, connection),
  },
  {
    name: "repair_batch_brief",
    description: "One brief for a round's verification: every open job of one role and slot on the review (or of the `requests` named), each entry exactly repair_brief's. A low-stakes request has no slot 2, so slot 1's batch carries it alone. Submit each entry as its own repair_verification (or repair_arbitration). To delegate, put the returned `launch` line, whole and on a line of its own, in a subagent's prompt — a reviewer's prompt may carry it beside its review instructions; launch slot 1 and slot 2 as different subagents. Called with `batch` it re-reads that batch: what the subagent does first. For a review that spans repos, `workspace: true` returns every universe's batch for the slot at once: one subagent per slot carries all their lines.",
    inputSchema: obj({ review: { type: "string" }, role: { type: "string", enum: ["verifier", "arbitrator"] }, slot: { type: "integer", enum: [1, 2] },
      requests: { type: "array", items: { type: "string" } }, batch: { type: "string" },
      derived: { type: "object", additionalProperties: { type: "string" }, description: "With `batch`, slot 2's step 2: { <requestId>: <receipt repair_derived_check returned you> } for each entry you derived a check for." },
      workspace: { type: "boolean", description: "With role and slot, every universe's batch for that slot of a review that spans repos, in one answer: put all of their launch lines in ONE subagent's prompt." } }, ["review"]),
    mutates: true,
    handler: async (a, c) => a.workspace
      ? (a.batch !== undefined || a.requests !== undefined ? { error: "the workspace form takes role and slot only" }
        : ops.workspaceRepairBatchBriefs(c.ws.universes.map((u) => ({ id: u.id, root: u.path })), a.review, a as never, connection,
          (root, fn) => (holdsLock(root) ? fn() : withLock(root, fn))))
      : ops.repairBatchBrief(c.universe.path, a.review, a as never, connection),
  },
  {
    name: "repair_derived_check",
    description: "Slot 2 of a HIGH-stakes request only, step 1 of its brief: the check you derived from the claims and the code alone, before you are shown the fixer's evidence. A subagent gets a `receipt`: pass it as `derived` when it reads the brief again for the evidence, and as `derivedCheck.receipt` with its results — its launcher's record checks that the same agent derived the check before reading the evidence. A dedicated verifier session writes it once and gets no receipt. Submit this check's own runs as `derivedCheck` with your results.",
    inputSchema: obj({ review: repairString, requestId: repairString, slot: { type: "integer", enum: [2] }, command: repairString, rationale: { ...repairString, description: "Why this command tests the claims" } }, ["review", "requestId", "slot", "command", "rationale"]),
    mutates: true,
    handler: (a, c) => ops.submitDerivedCheck(c.universe.path, a.review, a as never, connection),
  },
  {
    name: "repair_verification",
    description: "Submit your results for one verifier slot: your own run of each check (fails at the witness, passes at the fix), or an inspection with a no-check reason. A subagent's submission is held until its launcher records it. Anything real you found beside the claim goes in `leftovers`, not in a reason: a `problem` becomes a new, narrower finding when the verdict is applied; a `note` stays on the closure.",
    inputSchema: obj({ review: { type: "string" }, requestId: { type: "string" }, slot: { type: "integer", enum: [1, 2] }, results: { type: "array", items: repairClaimVerdictSchema },
      leftovers: { type: "array", items: obj({ kind: { type: "string", enum: ["problem", "note"] }, text: { type: "string" } }, ["kind", "text"], false) },
      derivedCheck: obj({ command: repairString, executions: { type: "array", items: repairRun },
        receipt: { ...repairString, description: "The receipt repair_derived_check returned you, if it returned one." } }, ["command", "executions"], false) }, ["review", "requestId", "slot", "results"]),
    mutates: true,
    handler: (a, c) => ops.submitRepairVerification(c.universe.path, a.review, a, connection),
  },
  {
    name: "repair_arbitration",
    description: "A third verifier addresses each disagreement between the two runs, with reasons. Held like repair_verification when a subagent submits it.",
    inputSchema: obj({ review: { type: "string" }, requestId: { type: "string" }, runIds: { type: "array", items: { type: "string" } }, addresses: { type: "array", items: repairAddressSchema } }, ["review", "requestId", "runIds", "addresses"]),
    mutates: true,
    handler: (a, c) => ops.arbitrateRepairVerification(c.universe.path, a.review, a, connection),
  },
  {
    name: "record_repair_verification",
    description: "Record a subagent verifier's held submission by the receipt it got back. Codemap finds the subagent's repair_verification (or repair_arbitration) call that returned it and checks its transcript: launched with exactly the issued prompt (or a prompt holding the launch line of a repair_batch_brief listing this job), and submitted exactly what was held; for slot 2 of a high-stakes request, that the same subagent made the repair_derived_check call its run names, before any brief it read carried the evidence." + " `pending`: the call is not in its transcript yet — call again in a moment (for up to a minute). An error repeats on every call unless codemap itself changes (a fork, a message sent after launch, a call this machine's transcripts do not show) — launch a new one. The receipt is not spent: if the refusal was codemap's defect, it records after the fix.",
    inputSchema: obj({ review: { type: "string" }, requestId: { type: "string" }, role: { type: "string", enum: ["verifier", "arbitrator"] }, slot: { type: "integer", enum: [1, 2] },
      receipt: { type: "string" } }, ["review", "requestId", "role", "receipt"]),
    mutates: true,
    handler: (a, c) => ops.recordRepairVerification(c.universe.path, a.review, a),
  },
  {
    name: "repair_apply_verification",
    description: "Apply a complete verdict to one finding after rechecking its claim, epoch, sort, evidence and ruling context. Stale requests refuse; a verifier cannot apply its own verdict.",
    inputSchema: obj({ review: { type: "string" }, requestId: { type: "string" }, findingId: { type: "string" }, reason: { type: "string" } }, ["review", "requestId", "findingId", "reason"]),
    mutates: true,
    handler: (a, c) => ops.applyRepairVerification(c.universe.path, a.review, a, connection),
  },
  {
    name: "record_repair_claims",
    description: "Split an original finding claim into sub-claims, with a reason. The original and every prior claim stay coverage obligations; nothing is removed or closed. Returns the claims with the ids codemap gave them.",
    inputSchema: obj({ review: repairString, findingId: repairString, parentId: repairString, reason: repairString, claims: { type: "array", items: obj({ text: repairString }, ["text"], false) } }, ["review", "findingId", "parentId", "reason", "claims"]),
    mutates: true,
    handler: (a, c) => ops.recordRepairClaims(c.universe.path, a.review,
      { findingId: a.findingId, parentId: a.parentId, reason: a.reason, claims: a.claims }),
  },
  {
    name: "repair_records",
    description: "Read claim coverage, sorts and their holds, evidence and verification results for a review. Records authorize nothing.",
    inputSchema: obj({ review: { type: "string" } }, ["review"]),
    handler: (a, c) => ops.repairRecords(c.universe.path, a.review),
  },
  {
    name: "post_repair_sort",
    description: "Post the skill's sort of a repair: classification, claim coverage, and who sorted (owner-reviewed, or dual-sorted with both sorters and any arbitration). A correction names the current sort as prior and supersedes it; one that removes sites or claims needs a ruling (a logged answer id), and evidence for a sort citing a ruling lists it in `rulingIds`. `restsOn` names what holds the sort: a free label, or `decision:<decision id>`, the question that decides it. A correction may re-point free labels to decision entries; it drops nothing else — once the person has answered, release_ruled_sort releases it. A dual-sorted sort's two sorters must be independent: name each subagent sorter by its agent id (`child`) and leave one out for this session's own reading; codemap fills the session from this connection, and the arbitrator must be a third reader. Returns the sort's id; holds come back in repair_records.",
    inputSchema: obj({ review: repairString, sort: repairSortSchema }, ["review", "sort"]),
    mutates: true,
    handler: (a, c) => ops.postRepairSort(c.universe.path, a.review, a.sort, connection),
  },
  {
    name: "release_ruled_sort",
    description: "Release a held sort on the person's ruling: every decision in its `restsOn` has a verified standing answer whose chosen options `unblock` every finding the sort covers. codemap writes the correction itself — the sort's coverage, kind, predicate and sites, classified implementation-defect, its decision entries dropped. An unverified answer, a settle, or an unblock that misses a covered finding is refused: re-ask the person, or, for headless backlog work, release_reader_brief.",
    inputSchema: obj({ review: repairString, sort: repairString }, ["review", "sort"]),
    mutates: true,
    handler: (a, c) => ops.releaseRuledSort(c.universe.path, a.review, a as never),
  },
  {
    name: "release_reader_brief",
    description: "Break-glass, for headless backlog work whose ruling does not unblock every finding the sort covers (otherwise release_ruled_sort): a held sort whose `restsOn` names decisions (`decision:<id>`) the person has now answered — the exact prompt for release reader 1 or 2. Launch each as a NEW background subagent from this session with exactly its prompt and nothing else; it reads the held claims as filed and the rulings — nothing of yours — and calls submit_release_verdict. Then release_held_sort.",
    inputSchema: obj({ review: repairString, sort: repairString, slot: { type: "number", enum: [1, 2] } }, ["review", "sort", "slot"]),
    mutates: true,
    handler: (a, c) => ops.releaseReaderBrief(c.universe.path, a.review, a as never),
  },
  {
    name: "submit_release_verdict",
    description: "A release reader's own verdict: yes if the rulings settle a solid implementation direction for every claim, no otherwise, with its rationale. Held until release_held_sort checks your transcript.",
    inputSchema: obj({ requestId: repairString, verdict: { type: "string", enum: ["yes", "no"] }, rationale: repairString }, ["requestId", "verdict", "rationale"]),
    mutates: true,
    handler: async (a, c) => ops.submitReleaseVerdict(c.universe.path, a as never),
  },
  {
    name: "release_held_sort",
    description: "Release a held sort on its two readers' yes: codemap writes the correction itself — the sort's coverage, kind, predicate and sites, classified implementation-defect, its decision entries dropped. Any no, or a split, leaves it held: take it to a person-led /ez-plan. `readers` is [slot 1, slot 2], each { requestId, receipt } as the readers report them.",
    inputSchema: obj({ review: repairString, sort: repairString, readers: { type: "array", items: obj({ requestId: repairString, receipt: repairString }, ["requestId", "receipt"], false) } }, ["review", "sort", "readers"]),
    mutates: true,
    handler: (a, c) => ops.releaseHeldSort(c.universe.path, a.review, a as never),
  },
  {
    name: "record_repair_evidence",
    description: "Record the fix's evidence: the checks (command, commit, witness/fix phase, actual result), regression runs, pattern enumeration and inspections. Commands are data; nothing is executed. Returns the evidence id. Refused when its own runs could never meet the evidence bar: per command, a fix needs it failing at the witness (or a mutation run failing at the fix) and passing at the fix, under the SAME command string; a refutation needs it passing at the witness. Run each at its commit in a clean worktree: a check that finds no test is not a failure.",
    inputSchema: obj({ review: repairString, evidence: repairEvidenceSchema }, ["review", "evidence"]),
    mutates: true,
    handler: (a, c) => ops.recordRepairEvidence(c.universe.path, a.review, a.evidence),
  },
  {
    name: "list_universes",
    description: "List the universes (repos) this server serves, which is primary, and per-universe counts. Use to see what projects and cross-links are available.",
    inputSchema: obj({}, [], false),
    handler: () => multi.listUniverses(ws),
  },
  {
    name: "init",
    description: "Build the anchor index for a universe that isn't mapped yet — run this FIRST if any tool answers \"codemap not initialized\", instead of falling back to reading the codebase by hand. `list_universes` shows `initialized: false` for a universe that needs it. Safe to re-run on an initialized universe: it is the same full re-baseline as `reindex` and leaves docs, edges, reviews, coverage, bugs and annotations untouched. Note it only builds the ANCHOR index — the map's documentation starts empty, so follow with `outline` / `find_gaps`.",
    inputSchema: obj({}),
    mutates: true,
    handler: (_a, c) => ops.init(c.universe.path),
  },
  {
    name: "status",
    description: "Overview of one universe: anchor/doc/edge/bug counts and how many anchors are undocumented.",
    inputSchema: obj({}),
    handler: (_a, c) => ops.status(c.universe.path),
  },
  {
    name: "outline",
    description: "Drill down the structural tree (derived from anchor paths) one level at a time, with anchor counts, documentation coverage %, and node/bug rollups per child. Omit prefix for the repo root; pass a dir prefix to expand it, or a file path to list its symbols. The way to understand a large codebase top-down. Per-directory coverage reports `docPct` (cited OR swept in by a `cover` selector) and `citedPct` (actually cited by a doc) separately — read the gap between them as \"claimed\" vs \"described\". For a big file pass `compact: true` to get just {id, symbol, kind, lines} per symbol instead of the full per-anchor coverage/review payload — that is the cheap symbol listing, no need to grep the file.",
    inputSchema: obj({
      prefix: { type: "string", description: "Directory or file prefix to expand (default: repo root)." },
      compact: { type: "boolean", description: "File listings only: return {id, symbol, kind, lines} per symbol and nothing else." },
    }),
    handler: (a, c) => ops.outline(c.universe.path, a.prefix ?? "", { compact: !!a.compact }),
  },
  {
    name: "find_gaps",
    description: "The documentation work queue: only `open` anchors (in-scope, uncited, not marked covered/trivial/deferred/owned), ranked by likely value. Filter by path prefix or kind.\n\nWith a sidecar configured this reads the TEAM's docs too, so a symbol a colleague documented is not offered as a gap. Those come back under `documentedByTeam` with the node, its title and who wrote it: the action there is to READ theirs (`shared_docs`), not to write a second doc about the same code.",
    inputSchema: obj({
      pathPrefix: { type: "string" },
      kind: { type: "string" },
      limit: { type: "number" },
    }),
    handler: (a, c) => ops.findGaps(c.universe.path, a),
  },
  {
    name: "context",
    description: "ANSWER-FIRST: before exploring code, ask what codemap already knows about it. Given refs (files, dirs, `file#Symbol`, `file:line`, or anchor ids), returns a `verdict` (covered/partial/stale/gap), the covering docs with trust level, flows/open-bugs on that code, and the still-undocumented `gaps`. Read `trusted` docs instead of re-reading the code; explore only the gaps.\n\nWith a sidecar configured it also answers for the TEAM: `sharedDocs` is what colleagues have written about this code, and anything they cover is not reported as a gap. Those are not in your store — read them with `shared_docs` rather than relying on them unseen, and do not write a second doc about code somebody already documented.",
    inputSchema: obj({ refs: { type: "array", items: { type: "string" }, description: "Files, dirs, file#Symbol, file:line, or anchor ids — the code you're about to work in." }, at: AT, dirty: DIRTY }, ["refs"]),
    // `at` builds and caches that commit's snapshot: a write, so under the lock (R27).
    mutates: (a) => !!a.at,
    handler: (a, c) => ops.context(c.universe.path, a.refs, { at: a.at, dirty: a.dirty }),
  },
  {
    name: "lint_summaries",
    description: "Zero-cost drift check (no code read): nodes whose SUMMARY makes an absolute claim (only/all/always/never/…) while the BODY carries a qualifier (except/unless/…) — a summary/body self-contradiction, the most common doc drift. Review candidates: verify each (usually just re-read the body) and `update_node` to bound the summary, or dismiss. Bounded by construction: it compares a doc against ITSELF, so it cannot see a claim that contradicts the CODE — use `sanity_check` (read the cited code, confirm or correct) for that.",
    inputSchema: obj({}),
    handler: (a, c) => ops.lintSummaries(c.universe.path),
  },
  {
    name: "cover",
    description: "Mark selected anchors so they stop polluting `find_gaps`. `as`: covered (claimed by a node, not load-bearing) | trivial (never document — getters, Apply overloads) | deferred (a subtree not documented here) | owned (documented in another universe — pass `owner`). The selector is stored and re-applied, so anchors added later inherit the state. Select by pathPrefix / file / kind / symbol-glob (e.g. \"Apply*\").",
    inputSchema: obj({
      as: { type: "string", enum: ["covered", "trivial", "deferred", "owned"] },
      node: { type: "string", description: "For `covered`: the node that conceptually covers these." },
      owner: { type: "string", description: "For `owned`: the universe id that owns the real doc." },
      select: {
        type: "object",
        properties: {
          pathPrefix: { type: "string" },
          file: { type: "string" },
          kind: { type: "string" },
          symbol: { type: "string", description: "Glob on the leaf symbol name, e.g. \"Apply*\"." },
        },
        additionalProperties: false,
      },
    }, ["as", "select"]),
    mutates: true,
    handler: (a, c) => ops.cover(c.universe.path, a),
  },
  {
    name: "coverage_rules",
    description: "The coverage rules in force on THIS machine, with what each currently selects and whether it SHADOWS the `[tests]` bin. Two marks outrank that bin — `deferred`, `owned` — so a rule of either kind over a test path makes the bin appear to do nothing, which is silent and has cost real time. Also reports `ignoreSource`, saying where the `.codemapignore` declaration came from: the code repo, the sidecar (the team-wide default, which does not move when you check out an old branch), or nowhere at all. Nowhere is NOT the same as a declaration that matches nothing.",
    inputSchema: obj({}),
    handler: (a, c) => ops.coverageRules(c.universe.path),
  },
  {
    name: "uncover",
    description: "Take a coverage rule back, by id from `coverage_rules`. `cover` only ever appended, so a rule was permanent short of editing the store by hand — which is a ratchet, not a policy mechanism.",
    inputSchema: obj({ id: { type: "string", description: "The rule id, from `coverage_rules`." } }, ["id"]),
    mutates: true,
    handler: (a, c) => ops.uncover(c.universe.path, { id: String(a.id) }),
  },
  {
    name: "check_stale",
    description: "Staleness pass for a universe: which anchors changed/vanished since baseline and which docs they flag. Also auto re-inits the anchor index if the checked-out branch changed since it was baselined (a branch switch = different code) — the result then includes `rebaselined`.\n\nWith `at` (a branch, typically your worktree's) it is a READ-ONLY question about that commit instead: the symbols it changed against `base` (default: the merge-base with the default branch), the docs citing them that are not fresh there (`gate.pass` is the spec playbook's \"zero stale among the anchors this PR touched\"), and which changed symbols carry a code-review mark that still holds there (`reviews.reviewed`), one the change moved (`stale`), or none (`unreviewed`). It never rebaselines or touches the working tree's index.",
    inputSchema: obj({ at: AT, base: { type: "string", description: "With `at`: the commit or branch it will merge into. Default: the merge-base with the default branch." }, dirty: { type: "boolean", description: "Refused: the gate is judged at a commit. Commit, then ask." } }),
    mutates: (a) => !a.at,
    handler: async (a, c) => a.dirty
      ? { error: "check_stale is judged at a commit — the spec playbook's gate is the PR head — so it does not read uncommitted changes. Commit them, then ask again; `context`/`get_anchor` take `dirty` for reading them." }
      : a.at ? ops.staleAt(c.universe.path, String(a.at), a.base) : ops.checkStale(c.universe.path),
  },
  {
    name: "reindex",
    description: "Force a full re-baseline: re-index the whole repo at the CURRENT HEAD and replace the live anchor index, advancing the baseline commit/branch. Use when the index is pinned to an old commit and newly-added files/symbols aren't resolving (e.g. a subsystem added after the last init). NON-DESTRUCTIVE to the map — nodes, edges, reviews, coverage, bugs, and annotations are untouched; only anchors + baseline move (and the commit is cached as a diff snapshot). `check_stale` does this automatically on a branch change; call `reindex` to refresh same-branch drift on demand.",
    inputSchema: obj({}),
    mutates: true,
    handler: (_a, c) => ops.reindex(c.universe.path),
  },
  {
    name: "snapshot",
    description: "Cache a commit's anchors as an immutable snapshot, indexed from git objects (uncommitted edits never reach it), so it can be diffed or read later WITHOUT checking it out. Defaults to the current commit — run it on a branch before switching away; `init` does it automatically.\n\nPass `ref` to index ANY commit straight from git objects, no checkout and no effect on the working tree. Already-cached shas are left alone.\n\nThat is how you READ a commit you are not on — its files, symbols and locations. It is not by itself an answer to \"where did this foreign id live\": the new index mints ids under THIS build's derivation, so it gives you that commit's symbols to judge against, not a pairing to the old id.",
    inputSchema: obj({
      ref: { type: "string", description: "A commit sha or anything `git rev-parse` accepts. Omit for the current commit." },
    }),
    mutates: true,
    handler: (a, c) => (a.ref ? ops.snapshotAt(c.universe.path, String(a.ref)) : ops.snapshot(c.universe.path)),
  },
  {
    name: "snapshots",
    description: "List the cached commit snapshots available to diff (ref sha, branch, when captured, anchor count).",
    inputSchema: obj({}),
    handler: (_a, c) => ops.snapshots(c.universe.path),
  },
  {
    name: "diff_doc",
    description: "Diff a doc's PROSE across a branch diff: resolves which version of node `id` wins on `base` vs `head` and, if they differ (a fork), line-diffs their title/summary/body. Shows how the DOCUMENTATION changed between branches — grounds a code diff in the human-readable intent. Omit head to compare base against the working tree.",
    inputSchema: obj({ base: { type: "string" }, head: { type: "string" }, id: { type: "string" } }, ["base", "id"]),
    // Builds and caches a snapshot when one is missing: a write, so under the lock (R27).
    mutates: true,
    handler: (a, c) => ops.docDiff(c.universe.path, a.base, a.head, a.id),
  },
  {
    name: "diff",
    description: "Diff two anchor snapshots for reviewing a branch/PR: added/removed/changed symbols plus the impact on the docs, flows, reviews, bugs and REQUIREMENTS that cite them.\n\n`impact.requirements` is the audit trigger: a rule of the standard whose cited code this change moves is worth re-auditing, and `auditMoved` says the last audit\u2019s witnesses moved too \u2014 so whatever verdict is on record was reached against source this change rewrites, and a `conformant` there is not evidence any more. `assertionsMoved` is the sharper signal: this change rewrote the CHECK that asserts the rule \u2014 the detector being modified rather than the code it guards \u2014 and a rule appears for that reason alone even when nothing it cites moved. What the rollup cannot reach is a rule that neither cites nor is asserted by anything, which is invisible to a set-op over anchors. `base` is a cached snapshot (branch/tag/sha — cache it first with `init`/`snapshot`). Omit `head` to diff against a fresh index of the CURRENT working tree (the usual PR-review path: you've checked out the branch under review); or pass a second cached ref for a pure historical set-op.",
    inputSchema: obj({ base: { type: "string" }, head: { type: "string" } }, ["base"]),
    // Builds and caches a snapshot when one is missing: a write, so under the lock (R27).
    mutates: true,
    handler: (a, c) => ops.diff(c.universe.path, a.base, a.head),
  },
  {
    name: "analyze",
    description: "Run an opt-in framework analyzer. analyzer: 'marten' — for Marten/Wolverine event-sourced C#. Returns consistency-check findings (commands with no handler/endpoint; events appended but never folded/projected/consumed). verbose:true adds read-model-gap review findings. emit:true writes the event graph as nodes+edges (event_family/command/handler/aggregate/projection + folds/projects/handles/emits, tagged generatedBy:marten) AND registers the analyzer so `check_stale` auto-refreshes it when code changes — no manual re-emit.",
    inputSchema: obj({
      analyzer: { type: "string", enum: ["marten"] },
      verbose: { type: "boolean" },
      emit: { type: "boolean" },
    }, ["analyzer"]),
    mutates: true,
    handler: async (a, c) => {
      const r = await analyzeMarten(c.universe.path, { verbose: Boolean(a.verbose) });
      if (!a.emit) return r;
      const e = await enableAnalyzer(c.universe.path, a.analyzer);
      return e.error ? { ...r, emitError: e.error } : { ...r, enabled: true, emitted: e.emitted };
    },
  },
  {
    name: "search",
    description: "Search anchors, logical nodes, BUGS and FINDINGS for a substring. Node hits carry a trust level (trusted / unverified / stale) from freshness × review — prefer a `trusted` doc over re-reading code. Bugs and findings match on their id as well as their prose, because an id is the thing a person actually holds in their head — off a PR comment or a teammate's message; open ones sort ahead of closed. Findings also match their target anchor id and their discussion thread, and CLOSED ones are returned on purpose: \"was this ever reported?\" is what search is for, and a refuted finding is often the best answer — somebody already looked and their reasoning is in the record. A hit's `state` field, and its `backlogged` deadline where it has one, say whether it is still live. Set allUniverses:true to search every universe.",
    inputSchema: obj({ query: { type: "string" }, limit: { type: "number" }, allUniverses: { type: "boolean" }, at: AT, dirty: DIRTY }, ["query"]),
    // `at` builds and caches that commit's snapshot: a write, so under the lock (R27).
    mutates: (a) => !!a.at,
    handler: async (a, c) => (a.allUniverses
      ? (a.at ? { error: "`at` names a commit in one universe; drop `allUniverses` to use it" } : multi.searchAll(ws, a.query, a.limit))
      : ops.search(c.universe.path, a.query, a.limit, { at: a.at, dirty: a.dirty })),
  },
  {
    name: "get_node",
    description: "Read a node: summary/body, anchors, edges (with cross-universe endpoints resolved), inbound cross-universe links, and annotations.\n\nIf you are reading this node to LEARN WHAT IT DOCUMENTS, pass `compact: true` — you get the prose, the anchors as {file, symbol, kind, lines}, the edges and the node's `trust`, without the per-anchor review/triage/annotation payload. That payload is most of the response on a well-annotated node (an annotation carries its full revision chain, superseded text included), and none of it answers what the node says. Omit `compact` only when you are actually working the review/triage queue; for one anchor's detail use `get_anchor`.",
    inputSchema: obj({
      id: { type: "string" },
      compact: { type: "boolean", description: "Documentation view: drop per-anchor review/viewed/severity/triage and all annotations." },
      at: AT,
      dirty: DIRTY,
    }, ["id"]),
    // `at` builds and caches that commit's snapshot: a write, so under the lock (R27).
    mutates: (a) => !!a.at,
    handler: (a, c) => multi.getNodeEnriched(ws, c.universe.id, a.id, { compact: !!a.compact, at: a.at, dirty: a.dirty }),
  },
  {
    name: "get_anchor",
    description: "Read an anchor with its source code, citing nodes, related bugs, annotations, and review state. Use before documenting or filing a bug.\n\nThe source is the WORKING TREE's, and the response says so (`sourceRef: \"@work\"`, `sourceCommit`). During a pull-request review that is a THIRD version — not the PR's head, and not whatever branch you were last reading. An anchor id carries no ref (the same path+symbol is one anchor on every branch), so if you are reviewing a PR, get its bodies from `pr_packet`, and check `sourceCommit` before quoting this one as evidence. With `at`, the source is that commit's instead.",
    inputSchema: obj({ id: { type: "string" }, at: AT, dirty: DIRTY }, ["id"]),
    // `at` builds and caches that commit's snapshot: a write, so under the lock (R27).
    mutates: (a) => !!a.at,
    handler: (a, c) => ops.getAnchor(c.universe.path, a.id, { at: a.at, dirty: a.dirty }),
  },
  {
    name: "flows",
    description: "All flows (process nodes) with step counts and review progress — the review bird's-eye view.",
    inputSchema: obj({}),
    handler: (_a, c) => ops.flows(c.universe.path),
  },
  {
    name: "nodes",
    description: "The node catalog: every logical node with type, domain, edge degree (in/out), provenance (generatedBy), and review state, plus byType/byDomain rollups. The node-first index for browsing/auditing the whole graph (complements flows and the file outline).",
    inputSchema: obj({}),
    handler: (_a, c) => ops.nodeCatalog(c.universe.path),
  },
  {
    name: "event_matrix",
    description: "Event wiring matrix for an event-sourced graph: events as rows, the aggregates/projections they feed as columns (cells = folds/projects), plus per-event emitter count and review state. Surfaces ORPHAN events (folded/projected by nothing) as blank rows — the audit view for checking every event is wired into an aggregate + read model.",
    inputSchema: obj({ at: AT }),
    handler: async (a, c) => refuseAt(a) ?? ops.eventMatrix(c.universe.path),
  },
  {
    name: "pipeline_graph",
    description: "Layered event-pipeline graph: the chain command → handler → event → aggregate → projection, one column per role, nodes ordered within columns (barycenter) to reduce edge crossings. The whole-application graph view. Optional `domain` narrows the left columns to one subsystem. Returns nodes with {layer,row} coordinates + edges.",
    inputSchema: obj({ domain: { type: "string" }, at: AT }),
    handler: async (a, c) => refuseAt(a) ?? ops.pipelineGraph(c.universe.path, { domain: a.domain }),
  },
  {
    name: "state_map",
    description: "Per-aggregate state machines: states (status-enum members) and transition nodes, with BFS layers from the initial states for layout. A transition skeleton `mtr-<agg>-<event>` is analyzer-generated; its SOURCE STATES and GUARDS are enrichment you author — a versioned node whose id is EXACTLY the skeleton id minus the leading 'm' (`mtr-hold-approved` → `tr-hold-approved`; copy it, don't re-derive the slug) via `document` (type 'transition', citing the Apply/guard anchors) plus `connect` edges: `from_state` (state → transition) for each source, and `transitions_to` (transition → state) when you derive a dynamic transition's target. `unenriched` per machine is the work queue: transitions with no enrichment or whose enrichment went stale when code drifted. Machines can also be FULLY AUTHORED for lifecycles the static pass can't see (handler-mutated documents, collection-item children like card holds): `document` state/transition nodes (types 'state'/'transition', citing the enum + the mutating code) and `connect` the same edge vocabulary — `state_of`/`transition_of` tether them to any node standing for the machine's owner, and the machine appears here like a generated one. Optional `aggregate` filters to one machine (id or title).",
    inputSchema: obj({ aggregate: { type: "string" }, at: AT }),
    handler: async (a, c) => refuseAt(a) ?? ops.stateMap(c.universe.path, { aggregate: a.aggregate }),
  },
  {
    name: "subgraph",
    description: "Induced subgraph for incremental graph exploration: pass `ids` (the current node set) and optionally `expand` (one node id) to pull in that node's neighbors. Returns the nodes (each with full-graph degree and how many neighbors are still hidden) plus every edge among them. Grow the view one node at a time.",
    inputSchema: obj({ ids: { type: "array", items: { type: "string" } }, expand: { type: "string" } }, ["ids"]),
    handler: (a, c) => ops.subgraph(c.universe.path, a.ids ?? [], a.expand),
  },
  {
    name: "flow",
    description: "One flow: its ordered steps, each with touched modules and the live source of its anchors, plus per-step review state. For stepping through a process and reviewing the code.\n\nPass `brief: true` when you are ORIENTING rather than walking it — you get the steps, what each touches and its review state, without every anchor's source inlined. A long flow otherwise returns twenty symbols' bodies in one response; fetch the one you stop at with `get_anchor`.",
    inputSchema: obj({
      id: { type: "string" },
      brief: { type: "boolean", description: "Omit each anchor's inlined source. The shape of the flow, not its code." },
    }, ["id"]),
    handler: (a, c) => ops.flow(c.universe.path, a.id, { brief: !!a.brief }),
  },
  {
    name: "review",
    description: "Mark (or unmark: unmark:true) a node or anchor as reviewed — the agent's first-pass 'I read this' mark. level 'logical' = the doc is accurate; 'code' = the source was read (mark ANCHORS at code level — a node's code review is DERIVED from its segments). Recorded as an AGENT review → `checked` trust (blue); only a human via the web UI grants `verified` (green sign-off). Staleness-aware: reverts to stale when the reviewed code changes.\n\nREVIEWING A PULL REQUEST: pass `ids` (a whole `pr_packet` page in one call) and `ref: <refs.head>`. Both matter — without `ref` the mark witnesses the working tree, which during a PR review is a third version that is neither the head you read nor the base. Pair with `report_defect` when you find something — `context:{kind:\"pull_request\"}` puts it on the PR under review — or `annotate` for a pointer or a durable remark about the code itself, to leave the human reviewer your findings and watch-outs on the exact lines.",
    inputSchema: obj({
      targetKind: { type: "string", enum: ["node", "anchor"] },
      targetId: { type: "string" },
      ids: { type: "array", items: { type: "string" }, description: "Mark MANY anchors at once — the form for a pull request, where a page of `pr_packet` is one call rather than forty. Anchors only (a node's code review is derived from its segments). Mutually exclusive with `targetKind`/`targetId`." },
      level: { type: "string", enum: ["logical", "code"] },
      ref: { type: "string", description: "Witness the code AT THIS COMMIT rather than in the working tree. On a pull request pass `pr_packet`'s `refs.head`: an anchor id carries no ref, so without this a sign-off made while reviewing a PR records whatever branch happens to be checked out — usually the base — and reads as a review of code nobody looked at." },
      base: { type: "string", description: "The change's base — `pr_packet`'s `refs.mergeBase`. A symbol absent at `ref` that the base holds is signed as a DELETION; omitted, the base is where `ref` left the trunk, which is wrong for a stacked PR." },
      unmark: { type: "boolean" },
      reviewer: { type: "string" },
    }, ["level"]),
    mutates: true,
    handler: async (a, c) => {
      const ids = Array.isArray(a.ids) ? (a.ids as string[]) : undefined;
      if (ids?.length) {
        // `unmark` has no batch behind it, and silently marking when the caller asked
        // to unmark is the worse failure of the two.
        if (a.unmark) return { error: "`unmark` takes one target — pass `targetKind`/`targetId`." };
        return markReviewedBatch(c.universe.path, ids, { level: a.level, reviewer: a.reviewer, actor: "agent", ref: a.ref, base: a.base });
      }
      if (!a.targetKind || !a.targetId) return { error: "review needs `ids` (anchors) or `targetKind` + `targetId`." };
      if (a.unmark) return unmarkReviewed(c.universe.path, { ...a, actor: "agent" });
      const g = guardSelfCheck(c.universe.id, a.targetKind, a.targetId);
      if (g) return g;
      return markReviewed(c.universe.path, { ...a, actor: "agent" });
    },
  },
  {
    name: "triage",
    description: "Propose the STAKES and/or COMPLEXITY of a node/anchor — two orthogonal axes (docs/triage.md). STAKES = blast radius if wrong: 'business-critical' (moves money / gates a business process / authz boundary), 'important' (real business logic, recoverable), 'low' (no business consequence). COMPLEXITY = how much thought it takes to VERIFY the code, independent of stakes: 'deep' (subtle logic), 'standard' (real but tractable), 'rote' (a mechanical/checklist verify, e.g. authz: right permission + AuthCheck on the right entity), 'wiring' (pure plumbing — a DTO map, a projection fold). Set either or both — but a target with NO stakes on record needs an `importance`: a complexity alone would have one invented for it, and `untriaged` (which escalates) outranks a fabricated `important`. Recorded as an AGENT proposal (`likely`) a human confirms. RATCHET (per axis): you may only RAISE, never lower — escalation is always allowed (code grew teeth / a wiring path grew a branch) and re-enters the human's confirm queue. severity = stakes × complexity × review-gap. Stakes from the graph (emits an event, touches money, gates a command); complexity from code shape (branching/arithmetic vs a straight-line copy).",
    inputSchema: obj({
      targetKind: { type: "string", enum: ["node", "anchor"] },
      targetId: { type: "string" },
      importance: { type: "string", enum: ["business-critical", "important", "low"] },
      complexity: { type: "string", enum: ["deep", "standard", "rote", "wiring"] },
      reason: { type: "string" },
    }, ["targetKind", "targetId"]),
    mutates: true,
    handler: async (a, c) => ops.setTriage(c.universe.path, { targetKind: a.targetKind, targetId: a.targetId, importance: a.importance, complexity: a.complexity, source: "agent", reason: a.reason }),
  },
  {
    name: "triage_derive",
    description: "Graph-derive `likely` stakes AND complexity across the whole map in one pass (the honest first cut). Stakes: money/value names → business-critical; emitting a domain event or being a command/handler/aggregate/event → important; projection → low; proximity elevates untriaged neighbors of high-stakes modules; anchors inherit their citing nodes' max stakes. Complexity: read off each anchor's source shape (branching density) → deep/standard/rote/wiring, a node taking its meatiest anchor. Regenerable — clears prior graph marks, never touches human or agent marks. Run this FIRST, then use `triage` to raise the anchors the graph couldn't judge, and leave the rest for a human to confirm.",
    inputSchema: obj({}, []),
    mutates: true,
    handler: async (_a, c) => ops.deriveTriage(c.universe.path),
  },
  {
    name: "triage_drift",
    description: "Stakes marks whose witnessed code has DRIFTED since triage — the re-triage worklist. A `mechanical` anchor that changed may have grown teeth (now sums money / emits an event); re-run `triage_derive` (auto-escalates drifted human marks) or `triage` it higher. `tripwire:true` entries have FIRED — business-critical code someone asked to be alerted on has moved.",
    inputSchema: obj({}, []),
    handler: async (_a, c) => ops.triageDriftList(c.universe.path),
  },
  {
    name: "sanity_check",
    description: "Record that YOU (an agent) read the current code and a doc's claims hold — promotes it from `unverified` to `checked` trust. Witnessed, so it reverts to `stale` when the code changes. GUARDED: the connection that authored the doc can't check it — a different session must corroborate (no self-vouching). Use after verifying a doc during exploration.",
    inputSchema: obj({ id: { type: "string" }, reviewer: { type: "string" } }, ["id"]),
    mutates: true,
    handler: async (a, c) => {
      const g = guardSelfCheck(c.universe.id, "node", a.id);
      if (g) return g;
      // No `|| "agent"` default: `actor` already carries agent-ness, and defaulting
      // the reviewer to the literal string dropped the identity `markReviewed` would
      // otherwise derive (`principal (model)`). The same act through `review` kept it,
      // so a sanity_check and a review of the same node disagreed about who did it.
      return markReviewed(c.universe.path, { targetKind: "node", targetId: a.id, level: "logical", reviewer: a.reviewer, actor: "agent" });
    },
  },
  {
    name: "document",
    description: "Create/update a logical node (module|process|step|transition|state) in a universe. Must cite ≥1 anchor — floating claims are rejected. Anchors resolve PARTIALLY: refs that resolve are saved and the rest come back as `rejectedAnchors` (only a call where nothing resolves fails), so one ambiguous overload no longer costs you the whole body — fix the rejects with `update_node addAnchors`. Set `id` to control the slug you'll [[link]] to. For state-machine enrichment use type 'transition' with id `tr-<agg>-<event>` (see `state_map`).",
    inputSchema: obj({
      id: { type: "string" },
      type: { type: "string", enum: ["module", "process", "step", "transition", "state"] },
      title: { type: "string" },
      summary: { type: "string" },
      anchors: { type: "array", items: { type: "string" }, description: "Anchors by `file#Symbol`, `file:line`, or raw id — resolved server-side. `file#Symbol(*)` cites EVERY overload of Symbol in that file; an ambiguous `file#Symbol` comes back with each candidate id AND line range, so you can pick without another lookup." },
      body: { type: "string" },
      ref: { type: "string", description: "Document code as a BRANCH leaves it: anchors resolve against that commit's snapshot as well as the live index, and the version's accepted hashes are captured there. Pass a PR head when documenting a change that has not merged — without it a doc written during a PR review cites symbols the working tree has never seen and matches nothing." },
      steps: {
        type: "array",
        description: "For a process: inline ordered steps. Each is materialized as a step node with a step_of edge (order = position) and touches edges — no separate document/connect calls.",
        items: {
          type: "object",
          properties: {
            id: { type: "string" },
            title: { type: "string" },
            summary: { type: "string" },
            anchors: { type: "array", items: { type: "string" } },
            touches: { type: "array", items: { type: "string" }, description: "Module node ids this step runs through." },
            body: { type: "string" },
          },
          required: ["title", "summary", "anchors"],
          additionalProperties: false,
        },
      },
    }, ["type", "title", "summary", "anchors"]),
    mutates: true,
    handler: async (a, c) => trackAuthored(await ops.document(c.universe.path, a)),
  },
  {
    name: "connect",
    description: "Add one edge or many (same-universe: part_of/depends_on/step_of/touches, plus state-map enrichment: from_state = state→transition source, transitions_to = transition→state target for dynamic transitions, initial_state = aggregate→state when the static pass couldn't detect the initial). Pass from/to/type for one, or edges:[…] for a batch. For cross-universe API boundaries use `link`.",
    inputSchema: obj({
      from: { type: "string" },
      to: { type: "string" },
      type: { type: "string", enum: ["part_of", "depends_on", "step_of", "touches", "from_state", "transitions_to", "initial_state", "state_of", "transition_of", "on_event"] },
      order: { type: "number" },
      edges: {
        type: "array",
        items: {
          type: "object",
          properties: {
            from: { type: "string" },
            to: { type: "string" },
            type: { type: "string", enum: ["part_of", "depends_on", "step_of", "touches", "from_state", "transitions_to", "initial_state", "state_of", "transition_of", "on_event"] },
            order: { type: "number" },
          },
          required: ["from", "to", "type"],
          additionalProperties: false,
        },
      },
    }),
    mutates: true,
    handler: (a, c) => ops.connect(c.universe.path, a),
  },
  {
    name: "disconnect",
    description: "Remove wiring between two nodes — the other half of `connect`.\n\nUse it to say \"that step does not belong\" or \"this does not depend on that\". Without a removal a wiring disagreement can only be resolved by ADDING, which is accumulation rather than resolution.\n\nThe node's whole outgoing set is republished, so this is you stating what the wiring IS, not just what to subtract. Analyzer-generated edges are refused: they are regenerated from the code on every machine, so removing one here is undone by the next `check_stale`.",
    inputSchema: obj({
      from: { type: "string", description: "Source node id." },
      to: { type: "string", description: "Target node id." },
      type: { type: "string", description: "The edge type to remove." },
    }, ["from", "to", "type"]),
    mutates: true,
    handler: (a, c) => ops.disconnect(c.universe.path, { from: a.from, to: a.to, type: a.type }),
  },
  {
    name: "delete_node",
    description: "Delete a logical node outright and any edges touching it (ALL branches). For removing code on ONE branch while keeping the doc live on another, use `ack_hole` instead. To drop a single vanished anchor ref while keeping the node, use update_node with removeAnchors: [\"a_<id>\"].",
    inputSchema: obj({ id: { type: "string" } }, ["id"]),
    mutates: true,
    handler: (a, c) => ops.removeNode(c.universe.path, a.id),
  },
  {
    name: "confirm",
    description: "Confirm a doc is still accurate at the CURRENT code without editing or forking it: accepts the current anchor hashes, clearing a `stale` flag. Use when a change touched code the doc cites but the doc's claims still hold. (Editing a stale doc instead FORKS a new version — confirm is the 'no change needed' path.) Docs versioning: see how a node resolves per branch via get_node/node_versions.\n\nConfirming IS a corroborating read, so it also records an agent review — the same mark `sanity_check` makes, under the same no-self-vouching rule. The reply says whether it did: `reviewed: false` with a `reviewNote` when your own connection authored the doc, or when a person has signed it (see below).",
    inputSchema: obj({ id: { type: "string" } }, ["id"]),
    mutates: true,
    handler: async (a, c) => {
      const r = await ops.confirm(c.universe.path, a.id) as Record<string, unknown>;
      if (r.error) return r;
      // Confirming is the strongest read the maintenance loop has — it compares the
      // doc against code that CHANGED — and it recorded nothing, so `trustOf` kept
      // reading `stale` off the review mark whose witness the same change invalidated.
      // A sweep that verified the whole map left the whole map looking unverified.
      const g = guardSelfCheck(c.universe.id, "node", a.id);
      if (g) return { ...r, reviewed: false, reviewNote: g.error };
      // The don't-overwrite-a-person guard that used to stand here is GONE, and
      // deliberately: review rows are keyed on the reviewer now (`rowIdentity`), so an
      // agent's read is its own row and cannot replace a sign-off. Both marks coexist
      // and `vouch` reports them separately — which is what the guard was approximating
      // while accountability and evidence shared one slot.
      const m = await markReviewed(c.universe.path, {
        targetKind: "node", targetId: a.id, level: "logical", actor: "agent",
      }) as { ok?: boolean };
      return { ...r, reviewed: !!m.ok };
    },
  },
  {
    name: "ack_hole",
    description: "Acknowledge a hole: the code a doc cited was removed ON THIS BRANCH and that's correct → tombstone the doc here (it disappears from this branch's map, but its content version still wins on branches where the code exists). Only valid when the doc is `dangling`. This is the branch-scoped 'delete' (vs delete_node which removes it everywhere).\n\nA doc reading `unverifiable` is REFUSED and queued instead. Its citations were minted by a build whose anchor derivation this one cannot reproduce, so nobody here can establish that the code is gone — and hiding a doc whose subject may be sitting right there is the direction with no recovery. The reply carries `queued`, the id of a question filed on the node with the ids, the commit they were written at and the derivation that minted them. Work that out and re-cite the doc; if the subject really is gone, say so and leave the retiring to a person.",
    inputSchema: obj({ id: { type: "string" } }, ["id"]),
    mutates: true,
    handler: (a, c) => ops.ackHole(c.universe.path, a.id),
  },
  {
    name: "node_versions",
    description: "List all versions of a node with each version's per-branch status (fresh/stale/unverifiable/dangling/removed), created commit/branch, and cited anchors — for understanding a forked doc.",
    inputSchema: obj({ id: { type: "string" } }, ["id"]),
    handler: (a, c) => ops.nodeVersions(c.universe.path, a.id),
  },
  {
    name: "update_node",
    description: "Patch a node in place without resending its whole body: change title/summary/body and/or add/remove anchors (by `file#Symbol`, `file#Symbol(*)` for every overload, or id). A node must keep ≥1 anchor. Added anchors resolve partially — whatever resolves is added and the rest come back as `rejectedAnchors`.",
    inputSchema: obj({
      id: { type: "string" },
      setTitle: { type: "string" },
      setSummary: { type: "string" },
      setBody: { type: "string" },
      addAnchors: { type: "array", items: { type: "string" } },
      removeAnchors: { type: "array", items: { type: "string" } },
    }, ["id"]),
    mutates: true,
    handler: async (a, c) => trackAuthored(await ops.updateNode(c.universe.path, a)),
  },
  {
    name: "links",
    description: "Report every dangling [[link]] in a universe's node bodies (targets that don't resolve to a node id) — so cross-linked docs don't silently rot.",
    inputSchema: obj({}),
    handler: (_a, c) => ops.linksReport(c.universe.path),
  },
  {
    name: "link",
    description: "Link a node across universes at an API boundary: connects a consumer node (in `universe`, default primary) to a producer node in `toUniverse`. Stored in the consumer's graph as a qualified edge (default type calls_api).",
    inputSchema: obj({
      from: { type: "string", description: "Consumer node id (in `universe`)." },
      toUniverse: { type: "string", description: "Producer universe id." },
      to: { type: "string", description: "Producer node id." },
      type: { type: "string", enum: ["calls_api", "depends_on"] },
      order: { type: "number" },
    }, ["from", "toUniverse", "to"]),
    mutates: true,
    handler: (a, c) => multi.link(ws, { fromUniverse: c.universe.id, from: a.from, toUniverse: a.toUniverse, to: a.to, type: a.type, order: a.order }),
  },
  {
    name: "list_bugs",
    description: "List bugs in a universe — this machine's and the team's, in one list. Open bugs whose anchored code changed since filing are flagged `possiblyFixed`; re-validate those rather than closing them, because a symbol that vanished may have been renamed or deleted without the defect being addressed. `queue: true` is the short list: what needs a PERSON here (promoted, corroborated, asked about, or drifted). `asked: true` is narrower and is the one to reach for after a fixing pass — bugs somebody is asking a person to close, or has reported fixed. Each row carries the outstanding ask as `pending` (with its rationale), plus the latest outcome as `reported`.\n\nA bug somebody has DEFERRED is out of the WORKING lists — the open/queue/asked views — and out of nothing else. An unfiltered call, an explicit `state`, and `backlog: true` all answer with it, it is still in `search`, and every row carries its deadline, because a defect you cannot find is worse than one nobody has prioritised. It returns to the working lists on its own once the deadline passes or the code it was about moves. Deferring one is a person's call and there is no tool for it; ask, and say what the release condition should be.",
    inputSchema: obj({
      state: { type: "string", enum: ["issued", "created", "invalid", "refuted", "resolved", "withdrawn"] },
      open: { type: "boolean", description: "Only bugs that are not closed." },
      queue: { type: "boolean", description: "Only what is waiting on a person on this machine." },
      asked: { type: "boolean", description: "Only bugs with an outstanding ask to close, or reported fixed." },
      backlog: { type: "boolean", description: "The deferral register instead of the working queue: bugs somebody deliberately put off, with the deadline that brings each back." },
      sort: { type: "string", enum: ["severity", "newest", "oldest", "title"], description: "Default `severity` (then newest). The list had no order at all before, so the first row you read was the store's accident." },
    }),
    handler: (a, c) => ops.listBugs(c.universe.path, a),
  },
  {
    name: "bug",
    description: "One bug in full: prose, the discussion thread, second opinions, external tracking, and each cited anchor resolved to its live symbol with a `stale` flag. Read this before acting on a bug — `stale` is judged against the code in front of you, not against what was stored.",
    inputSchema: obj({ id: { type: "string" } }, ["id"]),
    handler: (a, c) => ops.bugDetail(c.universe.path, a.id),
  },
  {
    name: "update_bug",
    description: "Update a bug: change state, add a comment, add anchors, refresh witness hashes, or revise its prose/severity. With a sidecar each of those is a separate act in the shared log, because they merge differently — citations are grow-only, prose is refused if it changed since you read it, and the state is ratcheted. An agent may not move a bug somebody has stood behind; use `request_human` for that.",
    inputSchema: obj({
      id: { type: "string" },
      state: { type: "string", enum: ["issued", "created", "invalid", "refuted", "resolved", "withdrawn"] },
      reason: { type: "string", description: "Why, when closing one. Kept on the record." },
      note: { type: "string", description: "A comment on the bug — the team sees it." },
      addAnchors: { type: "array", items: { type: "string" } },
      refreshWitnesses: { type: "boolean", description: "Re-snapshot the cited code's hashes as the current witness, clearing `stale`. Say so in a note: it erases the evidence that the code moved." },
      title: { type: "string" },
      description: { type: "string" },
      severity: { type: "string", enum: ["low", "medium", "high", "critical"] },
      category: { type: "string" },
    }, ["id"]),
    mutates: true,
    handler: (a, c) => ops.updateBug(c.universe.path, a),
  },
  {
    name: "track_bug",
    description: "Record that a bug is tracked outside codemap — a Jira ticket, a GitHub issue. It does NOT close the bug: being in a tracker is not being fixed, and the witness is still what decides that here. One reference per system, and the first one stands — if somebody already filed a ticket for this, that is the ticket.",
    inputSchema: obj({
      id: { type: "string" },
      system: { type: "string", description: "jira (default), github, or whatever the team uses." },
      key: { type: "string", description: "The ticket key, e.g. ACME-1234." },
      url: { type: "string", description: "A http(s) link to it." },
    }, ["id"]),
    mutates: true,
    handler: (a, c) => ops.trackBugExternally(c.universe.path, a.id, { system: a.system, key: a.key, url: a.url }),
  },
  {
    name: "promote_annotation",
    description: "Turn a `pointer`, `question` or `note` into a FINDING on a pull request — for when a watch-out you left turns out to be a real defect.\n\nThe only route. Filing a second record with `report_defect` and resolving the first loses the id, the history, the original author and the time it was raised, and leaves the team's copy pointing at an id nothing tracks any more.\n\nIt MOVES: the annotation becomes the finding and stops being an annotation. A pointer confirmed as a defect is not a separate thing from the finding — leaving both is the two-records-for-one-defect problem `codemap unify-findings` exists to drain. (`defer_finding` is different on purpose: a finding and the bug it defers to are two real obligations.)\n\n`pr` is REQUIRED and never inferred. An annotation carries no pull request of its own, and guessing one by intersecting its target with a worklist is wrong the moment two pull requests touch the same symbol.",
    inputSchema: obj({
      id: { type: "string", description: "An annotation id — from `get_anchor`, `questions` or `review_queue`." },
      pr: { type: "string", description: "Which pull request the finding belongs to. Say it; nothing infers it." },
    }, ["id", "pr"]),
    mutates: true,
    handler: (a, c) => ops.promoteAnnotation(c.universe.path, a.id, a.pr),
  },
  {
    name: "defer_finding",
    description: "Defer a pull-request finding into a bug, so it is not lost when the PR closes. The ONLY route from a finding to a bug — filing a second copy with `report_defect` loses the cross-link and the history.\n\nONE AT A TIME, on the merits. A finding that is a real defect somebody intends to fix belongs here, and that is the ordinary case — what breaks the bug queue is MASS conversion, sweeping a pull request's leftovers into it to get them out of the way. Do that and the queue stops meaning \"defects we said we would fix\" and starts meaning \"things reported on a PR six months ago\", which is a queue people stop reading. The record already shows the shape: a bug minted with the rationale \"so it survives the PR closing\".\n\nSo defer the ones that warrant a defect record. For the rest — real, not worth a bug, and needing to come back — a PERSON carries the finding instead; it stays a finding, keeps its witness, and wakes on its date or when its code is touched. `finding_backlog` shows both.\n\nThe bug is witnessed at the ref the FINDING was witnessed at, so a finding about code the pull request INTRODUCES defers like any other — that code is in this store under the branch's snapshot, which `codemap pr <N>` wrote.\n\nThe finding SURVIVES and cross-links — the PR's history should still show it was raised there — and what transfers is the obligation: the finding stops asking for a decision because the bug is asking now. The bug's id is derived from the finding's, so two people accepting the same finding independently land on ONE bug rather than two.\n\nThe bug is filed against the anchors the finding names, witnessed here. A finding on a node takes that node's citations in THIS checkout, which is a judgement about what the defect covers — check it is the right code first.",
    inputSchema: obj({
      id: { type: "string", description: "A finding id, from `findings` or `shared_findings`. It carries its own pull request." },
      finding: { type: "string", description: "Deprecated alias for `id` — every sibling tool in this workflow spells it `id`." },
      title: { type: "string", description: "Defaults to the finding's first line." },
      severity: { type: "string", enum: ["low", "medium", "high", "critical"] },
    }, []),
    mutates: true,
    handler: (a, c) => {
      const id = String(a.id ?? a.finding ?? "");
      if (!id) return Promise.resolve({ error: "defer_finding needs a finding `id`." });
      return ops.deferFinding(c.universe.path, id, { title: a.title, severity: a.severity });
    },
  },
  {
    name: "file_site_bug",
    description: "File ONE site of a pattern finding as its own bug, when that site will not be fixed in this repair. A pattern finding closes only when every site its sort lists is fixed (verified) or filed this way. The bug inherits the finding's filer and confirmation and must cite symbols in the site's own file. The finding keeps its obligation — use `defer_finding` to move a whole finding instead.",
    inputSchema: obj({
      id: { type: "string", description: "The pattern finding's id." },
      site: { type: "string", description: "The site, exactly as the sort lists it (a file path)." },
      anchors: { type: "array", items: { type: "string" }, description: "Anchor ids of the symbols at that site." },
      title: { type: "string" },
      severity: { type: "string", enum: ["low", "medium", "high", "critical"] },
    }, ["id", "site", "anchors"]),
    mutates: true,
    handler: (a, c) => ops.fileSiteBug(c.universe.path, String(a.id), { site: a.site, anchors: a.anchors, title: a.title, severity: a.severity }),
  },
  {
    name: "publish_bugs",
    description: "Send this machine's local bugs to the team. The BACKFILL path, not the ordinary one — with a sidecar configured `report_defect` already files into the shared log. What this is for is the backlog that predates the sidecar. `dryRun: true` counts without writing.",
    inputSchema: obj({
      dryRun: { type: "boolean" },
      ids: { type: "array", items: { type: "string" }, description: "Only these. Omit for every local bug." },
    }),
    mutates: true,
    handler: (a, c) => ops.publishBugs(c.universe.path, a),
  },
  {
    name: "annotate",
    description: "Attach review context to an anchor or node — durable on the map (not a throwaway PR comment), rendered inline for the human reviewer. `kind`:\n  • \"pointer\" — a review AID, not a defect: \"when reviewing this block, watch out for X / confirm Y.\" Points the human reviewer at what matters. `category` optional.\n  • \"question\" — an ask a human should answer (open-questions queue, see `questions`).\n  • \"note\" (default) — a durable remark.\n\nA DEFECT IS NOT AN ANNOTATION. `report_defect` files those, and it is REFUSED here rather than downgraded: a finding filed as an annotation is a local record with no pull request, so `shared_findings`, `defer_finding` and `inbound_replies` can none of them ever reach it — which is the split store `codemap unify-findings` exists to drain.\n\nPin to a specific line with `line` (for anchor targets) so it renders against that line. Typical agent review pass: read a segment → `review` it (level:code → `checked`) → `report_defect` what you found, `annotate` the pointers. `category` mirrors CI review buckets (Authorization, Logic, Tenant Safety, Performance, Domain Model, Validation, …)." + COMMENT_CONTRACT,
    inputSchema: obj({
      targetKind: { type: "string", enum: ["anchor", "node"] },
      targetId: { type: "string" },
      text: { type: "string", description: "The EVIDENCE, for the map and for whoever triages: what you checked, why the obvious alternative fails, what is still unverified. Not published." },
      comment: { type: "string", description: "The submitter-facing version, if this is going to a person — see the contract in this tool's description. Max 800 characters; longer is refused." },
      disposition: { type: "string", enum: ["open", "confirmed", "partial", "rerated", "refuted", "accepted"], description: DISPOSITION_DOC },
      publishPath: { type: "string", description: "Only when this is about code the pull request does not touch: the file IN THE DIFF nearest to the problem. Usually left to the human, who is better placed to judge \"nearest\" — an unset one is reported, never guessed." },
      publishLine: { type: "number", description: "Line within `publishPath`, if a specific one is meant." },
      kind: { type: "string", enum: ["note", "question", "pointer"], description: "\"pointer\" (a watch-out for the reviewer), \"question\" (an ask for a person), or \"note\" (default). A DEFECT is not an annotation — use `report_defect`, which puts it on a pull request or in the bug list rather than leaving it as a remark on a symbol." },
      severity: { type: "string", enum: ["low", "medium", "high", "critical"], description: "critical=security/auth/data-integrity, high=logic bug, medium=improvement, low=nitpick." },
      category: { type: "string", description: "Review bucket, e.g. Authorization, Logic, Tenant Safety, Performance, Domain Model, Validation, Separation of Concerns." },
      line: { type: "number", description: "1-based line to pin to (anchor targets) — the exact line the finding/pointer is about." },
      ref: { type: "string", description: "Resolve the target against this commit snapshot as well as the live index — a PR head, for a symbol that exists only on the branch. Rarely needed: an anchor id found in any cached snapshot resolves without it." },
      author: { type: "string" },
      model: { type: "string", description: "YOUR model id, e.g. \"claude-opus-5\". Recorded so a finding says which model raised it — that is what makes cross-model corroboration measurable. Never guess it: pass it only if you were told what you are, and omit it otherwise." },
      harness: { type: "string", description: "The tool running you, e.g. \"claude-code\". Optional." },
    }, ["targetKind", "targetId", "text"]),
    mutates: true,
    handler: (a, c) => ops.annotate(c.universe.path, a),
  },
  {
    name: "pr_walkthrough",
    description:
      "Write the reading guide for a pull request: the document a human reviews FROM.\n\n"
      + "A 22k-line PR is unreviewable as a flat list. Break it into FEATURES (a coherent capability the change delivers) and, inside each, CHAPTERS (a unit someone can hold in their head and then sign off in one go — roughly 5-20 symbols).\n\n"
      + "A chapter body is an ORDERED list of blocks that INTERLEAVE prose and symbols:\n"
      + "  [{\"kind\":\"prose\",\"text\":\"The aggregate owns every transition. Read the guard first:\"},\n"
      + "   {\"kind\":\"symbol\",\"anchorId\":\"a_1f..\"},\n"
      + "   {\"kind\":\"prose\",\"text\":\"...which is the only place Pending is enforced. Confirmation is then a straight fold:\"},\n"
      + "   {\"kind\":\"symbol\",\"anchorId\":\"a_9c..\"}]\n"
      + "Prose goes BETWEEN symbols and says what to look at next and why. A paragraph followed by ten symbols is not a walkthrough — it is a wall of text with code boxes attached, which is what the reviewer already has.\n\n"
      + "DESCRIBE WHAT THE CODE DOES. The spec is evidence, not scaffolding: specs lie, and code drifts. Use `pr_packet` for the ranked symbols, their source and the spec text, then say what is actually there.\n\n"
      + "ACCOUNT FOR EVERYTHING. Every changed symbol in the review queue belongs in exactly one chapter. Anything you leave out is what the human ends up reading on GitHub with no context — so if a cluster does not fit the change's stated purpose, it is still a feature: name it for what it is and set `unstated: true`. A drive-by that is called out is useful; one that is silently omitted is the thing this exists to prevent.\n\n"
      + "REJECTED if a chapter cites a symbol this PR does not touch, if two chapters claim the same symbol, or if a chapter has no symbol in it. Re-run with `dryRun: true` to check coverage before writing.\n\n"
      + "Chapter and feature ids are derived from titles, so re-walking a PR with the same structure keeps the reviewer's place. Chapters are witnessed against the head's bodies: when the submitter pushes, only the chapters whose code moved go stale, and only those need re-walking.\n\nPUBLISHED to the team's sidecar as part of writing it, when one is configured — writing a reading guide for a pull request the team reviews and keeping it to yourself is not a thing to have to remember. `shared` in the response says whether it happened, and it stages only: nothing reaches anybody until an explicit `sync`.",
    mutates: true,
    inputSchema: obj({
      pr: { type: "string", description: "PR number, url, or owner/repo#N." },
      dryRun: { type: "boolean", description: "Validate and report coverage without storing." },
      features: {
        type: "array",
        description: "Ordered for reading — put the feature the rest builds on first.",
        items: obj({
          title: { type: "string", description: "What this capability IS, in the reviewer's words." },
          summary: { type: "string", description: "What it is aiming to do. One to three sentences that guide reading — not a description of every symbol in it." },
          unstated: { type: "boolean", description: "This is not part of the change's stated purpose — a drive-by. Say so here rather than in prose." },
          // DECLARED so that what `pr_walkthrough_get` returns can be handed straight
          // back. The read adds them and the write derives them, so a schema that
          // refused them broke the only natural editing loop there is — get, edit, put —
          // and every caller had to know to strip them first.
          id: { type: "string", description: "Ignored. Returned by `pr_walkthrough_get`; ids are derived from titles." },
          chapters: {
            type: "array",
            items: obj({
              title: { type: "string" },
              id: { type: "string", description: "Ignored — derived from the title." },
              witnesses: { type: "array", items: { type: "object" }, description: "Ignored — taken at write time from the pull request's head." },
              blocks: {
                type: "array",
                description: "Interleaved. Each item is {kind:'prose',text} or {kind:'symbol',anchorId}.",
                items: { type: "object" },
              },
            }, ["title", "blocks"], false),
          },
        }, ["title", "summary", "chapters"], false),
      },
    }, ["pr", "features"]),
    handler: (a, c) => ops.prWalkthroughSet(c.universe.path, String(a.pr ?? ""), a.features ?? [], { by: "agent", dryRun: !!a.dryRun }),
  },
  {
    name: "pr_walkthrough_chapter",
    description:
      "Rewrite ONE chapter of a pull request's walkthrough, leaving the rest alone.\n\n"
      + "This is the verb for a re-walk after the submitter pushes. `pr_walkthrough_get` names the chapters whose code moved in `stale`; send those, one call each. Re-sending the whole document to change three chapters costs the read AND the write of everything you are not editing, and it scales the wrong way — the better documented the pull request, the more the smallest correction to it costs.\n\n"
      + "The document-level rules are unchanged and still checked, across the stored chapters with yours substituted in: every changed symbol still has to be covered, no symbol may be claimed by two chapters, and a chapter still needs a symbol in it. Moving a symbol from one chapter to another is therefore TWO calls — the one it leaves and the one it joins — and the first will be refused on its own, which is the invariant doing its job.\n\n"
      + "A chapter title that is not there is APPENDED to the named feature. `summary` re-states the feature's summary when the chapter's meaning changed it.\n\n"
      + "Somebody else's walkthrough is refused: editing one chapter of a teammate's reading would fork it under your name. Write your own with `pr_walkthrough`.",
    mutates: true,
    inputSchema: obj({
      pr: { type: "string", description: "PR number, url, or owner/repo#N." },
      feature: { type: "string", description: "The feature title this chapter belongs to, exactly as `pr_walkthrough_get` returns it." },
      title: { type: "string", description: "The chapter title. An unknown one is appended to the feature." },
      summary: { type: "string", description: "Optional: re-state the FEATURE's summary, if this chapter changed what it is about." },
      blocks: {
        type: "array",
        description: "The chapter's body — ordered, prose INTERLEAVED with symbols, exactly as `pr_walkthrough` describes it.",
        items: obj({
          kind: { type: "string", enum: ["prose", "symbol"] },
          text: { type: "string", description: "For `prose`." },
          anchorId: { type: "string", description: "For `symbol`." },
        }, ["kind"]),
      },
      dryRun: { type: "boolean", description: "Validate and report coverage without storing." },
    }, ["pr", "feature", "title", "blocks"]),
    handler: (a, c) => ops.prWalkthroughChapter(c.universe.path, String(a.pr ?? ""), {
      feature: String(a.feature ?? ""), title: String(a.title ?? ""),
      blocks: (a.blocks ?? []) as never, summary: a.summary as string | undefined,
    }, { by: "agent", dryRun: !!a.dryRun }),
  },
  {
    name: "pr_walkthrough_get",
    description: "The walkthrough for a pull request — yours, or a teammate's when they walked it and you did not. There is no separate tool for the team's: they are one set of readings, and which of them travelled is not a question you should have to ask.\n\n`stale` names the chapters whose code has moved since it was written (re-walk only those); `headMoved` means it was written against a different commit entirely. `sharedBy` is set when this is somebody else's reading, and `otherReadings` names the ones it is not showing. What this returns can be handed straight back to `pr_walkthrough` — the `id` and `witnesses` it adds are derived, and are ignored on the way in rather than refused.\n\nWHICH ONE you get: a reading written against THIS head wins over a stale one — a walkthrough about another commit is not a worse reading, it is about something else — and yours wins every tie. Pass `all` to get every reading with its body instead, newest and best-matching first, each with its own `stale` and `headMoved`.",
    inputSchema: obj({
      pr: { type: "string", description: "PR number, url, or owner/repo#N." },
      all: { type: "boolean", description: "Every reading of this pull request, with bodies — the fold keeps one per author. Use it to read a teammate's instead of the one chosen for you." },
    }, ["pr"]),
    // Builds and caches a snapshot when one is missing: a write, so under the lock (R27).
    mutates: true,
    handler: (a, c) => ops.prWalkthroughGet(c.universe.path, String(a.pr ?? ""), { all: !!a.all }),
  },
  {
    name: "topic",
    description:
      "Define, revise, retire or list REVIEW TOPICS — named selectors over the code that a person walks and signs by hand: a business-critical subset, or code already merged to main that still deserves a manual walkthrough.\n\n"
      + "A selector is the topic's DENOMINATOR, resolved at a commit: `paths` (gitignore-style globs: every symbol in a matching file), `symbols` (anchor ids, each with every symbol it contains), `nodes` (the anchors a doc or flow node cites), and optionally `base` (keep only what changed between that commit and the walked head — the merged-range form, deletions included). Tests, generated and data files are counted apart, never in the set.\n\n"
      + "You may PROPOSE a topic; anyone may revise or retire one. The slug is its key for ever (findings cite it): lowercase letters, digits and dashes. Retiring is a tombstone — the slug is never reused, and its walkthroughs and findings stay readable.\n\n"
      + "Shared through the team's sidecar.",
    mutates: true,
    inputSchema: obj({
      action: { type: "string", enum: ["define", "revise", "retire", "list"] },
      slug: { type: "string", description: "The topic's key. Required except for `list`." },
      title: { type: "string", description: "For define (required) and revise." },
      selector: obj({
        paths: { type: "array", items: { type: "string" } },
        symbols: { type: "array", items: { type: "string" } },
        nodes: { type: "array", items: { type: "string" } },
        base: { type: "string", description: "A commit: the range form." },
      }, [], false),
      all: { type: "boolean", description: "For list: include retired topics." },
    }, ["action"]),
    handler: async (a, c) => {
      const root = c.universe.path, slug = String(a.slug ?? "");
      switch (a.action) {
        case "define": return ops.topicDefine(root, { slug, title: String(a.title ?? ""), selector: a.selector as never });
        case "revise": return ops.topicRevise(root, slug, { ...(a.title !== undefined ? { title: String(a.title) } : {}), ...(a.selector !== undefined ? { selector: a.selector as never } : {}) });
        case "retire": return ops.topicRetire(root, slug);
        case "list": return ops.topicList(root, { all: !!a.all });
        default: return { error: "action is one of define, revise, retire, list" };
      }
    },
  },
  {
    name: "topic_packet",
    description:
      "A review topic's resolved set WITH SOURCE, for writing its walkthrough — the topic's `pr_packet`.\n\n"
      + "Resolved at main's tip by default (`head` to walk another commit). A RE-WALK defaults to the delta: only what changed since the latest walkthrough of this topic that this machine's person signed anything in (`since` says which); pass `whole: true` for the whole selector, or `base` to pick the delta yourself. `unresolved` lists selector entries that name nothing at this commit — a renamed symbol, a node that is gone — so say so rather than walking around them. Paged by `limit` (default 40) and `offset`.",
    // Resolving can build a commit's snapshot: a read that writes.
    mutates: true,
    inputSchema: obj({
      slug: { type: "string" },
      head: { type: "string", description: "The commit to walk. Default: main's tip." },
      base: { type: "string", description: "Walk only what changed since this commit." },
      whole: { type: "boolean", description: "The whole selector, not the re-walk delta." },
      limit: { type: "number" },
      offset: { type: "number" },
    }, ["slug"]),
    handler: (a, c) => ops.topicPacket(c.universe.path, String(a.slug ?? ""), {
      head: a.head as string | undefined, base: a.base as string | undefined, whole: !!a.whole,
      limit: a.limit as number | undefined, offset: a.offset as number | undefined,
    }),
  },
  {
    name: "topic_walkthrough",
    description:
      "Write a walkthrough of a review topic: a point-in-time reading guide a person reviews FROM and signs by hand. Same contract as `pr_walkthrough`:\n\n"
      + "FEATURES (a coherent capability) contain CHAPTERS (a unit someone can hold in their head and sign in one go), and a chapter body is an ORDERED list of blocks that INTERLEAVE prose and symbols — `{kind:'prose',text}` and `{kind:'symbol',anchorId}`. Prose goes BETWEEN symbols and says what to look at next and why. DESCRIBE WHAT THE CODE DOES; read it with `topic_packet`.\n\n"
      + "ACCOUNT FOR EVERYTHING in the set: every symbol belongs in exactly one chapter, and `coverage.uncovered` is what the person would have to read with no guide. One difference from a pull request: a cited container COVERS what it contains, so a whole-file topic does not need every method of every class cited — cite the class and walk its interesting members in prose.\n\n"
      + "REJECTED if a chapter cites a symbol outside the set, two chapters claim one symbol, or a chapter has none. `dryRun: true` checks coverage first.\n\n"
      + "Every walkthrough is its OWN immutable record — a re-walk never replaces an earlier one, and each keeps its own sign-off history. It is witnessed at the walked commit, and published to the team's sidecar as it is written. Signing is a person's act, on the web page; there is no tool for it.",
    mutates: true,
    inputSchema: obj({
      slug: { type: "string" },
      head: { type: "string", description: "As `topic_packet` — pass the same, or the set will differ." },
      base: { type: "string" },
      whole: { type: "boolean" },
      dryRun: { type: "boolean" },
      features: {
        type: "array",
        items: obj({
          title: { type: "string" },
          summary: { type: "string" },
          unstated: { type: "boolean" },
          id: { type: "string", description: "Ignored — derived from the title." },
          chapters: {
            type: "array",
            items: obj({
              title: { type: "string" },
              id: { type: "string", description: "Ignored." },
              witnesses: { type: "array", items: { type: "object" }, description: "Ignored." },
              blocks: { type: "array", items: { type: "object" }, description: "Interleaved: {kind:'prose',text} or {kind:'symbol',anchorId}." },
            }, ["title", "blocks"], false),
          },
        }, ["title", "summary", "chapters"], false),
      },
    }, ["slug", "features"]),
    handler: (a, c) => ops.topicWalkthroughSet(c.universe.path, String(a.slug ?? ""), a.features ?? [], {
      head: a.head as string | undefined, base: a.base as string | undefined, whole: !!a.whole, by: "agent", dryRun: !!a.dryRun,
    }),
  },
  {
    name: "topic_walkthrough_get",
    description:
      "A review topic's walkthrough — the latest, or the one `walk` names — with every snapshot listed in `walkthroughs`.\n\n"
      + "Three indicators, none of them an edit: `moved` (chapters and symbols whose code main's tip has changed since this walk's commit), `selectorChanged` (how the topic's selector moved since this walk copied it, form by form), and `newlyMatched` (symbols the selector matches now that no walk so far has seen). Any of them is the prompt to re-walk. `signoffs` is THIS walk's own sign-off history for this machine's person, and `findings` are the topic's — they stay with the topic across walks.",
    inputSchema: obj({
      slug: { type: "string" },
      walk: { type: "string", description: "A walkthrough id. Default: the latest." },
    }, ["slug"]),
    mutates: true,
    handler: (a, c) => ops.topicWalkthroughGet(c.universe.path, String(a.slug ?? ""), a.walk as string | undefined),
  },
  {
    name: "pr_packet",
    description: "The pull request's changed symbols, ranked, WITH THEIR SOURCE AT THE PR's HEAD — and the base version of each, so you read the change rather than guessing it.\n\nThis is the tool for reviewing a PR. `get_anchor` returns the WORKING TREE's source, which during a review is a third version: not the PR's head and not the base. Quoting it as evidence for a finding is how a review cites code the pull request does not contain.\n\nPaged: `limit` (default 40) and `offset` walk the ranked worklist, so a large PR is read in passes rather than in one unusable response.",
    inputSchema: obj({
      pr: { type: "string", description: "PR number, url, or owner/repo#N." },
      limit: { type: "number", description: "Symbols per page (default 40)." },
      offset: { type: "number", description: "Where to start in the ranked worklist." },
      fetch: { type: "boolean", description: "Fetch the PR's refs first (default true). `false` requires them to be local already." },
    }, ["pr"]),
    // `prTriage` caches two commit snapshots, so this is a read that writes.
    mutates: true,
    handler: (a, c) => ops.prPacketFor(c.universe.path, String(a.pr ?? ""), {
      limit: a.limit as number | undefined,
      offset: a.offset as number | undefined,
      fetch: a.fetch !== false,
    }),
  },
  {
    name: "review_queue",
    description: "What the human has asked you to act on: findings they raised during review and handed to an agent, newest-severity-first, each with the symbol it sits on and that symbol's CURRENT source — so you can act without hunting for it.\n\n`assignment.kind` says what was asked:\n  • \"investigate\" — work out whether it is real and report back what you found.\n  • \"fix\" — make the change. ONE file only. A fix that needs to span files is work for an agent the human dispatches, not a review-tool edit: report `declined` with what it would take, which is a useful answer, not a failure.\n\nReport back with `close_finding`. You do NOT resolve the finding — the human does, after reading what you did.\n\nBRIEF by default: no source is inlined, because the full form is unreadably large on a real queue. Read one symbol with `get_anchor`, or pass `brief:false` when you actually need every body at once. A finding a person's decision holds — ruled not a defect and waiting for the verifier, or still undecided — is WITHHELD from this list and counted under `withheld`; one a person assigned to you stays, marked `held`. If the decisions log cannot be read the list refuses, rather than offer work nobody can say is free.",
    inputSchema: obj({
      includeAnswered: { type: "boolean", description: "Also return items you have already reported on (default false — those are waiting on the human, not on you)." },
      brief: { type: "boolean", description: "Default TRUE. `false` inlines each symbol's current source — large; page it with limit/offset." },
      limit: { type: "number" },
      offset: { type: "number" },
      disposition: { type: "string", enum: ["open", "confirmed", "partial", "rerated", "refuted", "accepted"], description: "Only items triage concluded this about — `open` is the untouched work." },
      tier: { type: "string", enum: ["unconfirmed", "confirmed", "doubted", "settled"], description: "How settled it is. PREFER this over `disposition` where they disagree — see `findings`." },
      remediation: { type: "string", enum: ["outstanding", "fixed-on-branch", "fixed-on-default", "deferred", "wont-fix"], description: "What HAPPENED about it — the other axis from `tier`." },
      pr: { type: "string", description: "Only items on this pull request." },
      publishState: { type: "string", enum: ["local", "approved", "withdrawn", "posted"], description: "Where it stands on its way to the pull request." },
    }, []),
    handler: (a, c) => ops.reviewQueue(c.universe.path, {
      includeAnswered: Boolean(a.includeAnswered), brief: a.brief !== false,
      limit: a.limit as number | undefined, offset: a.offset as number | undefined,
      pr: a.pr as string | undefined, tier: a.tier as string | undefined,
      remediation: a.remediation as string | undefined,
      disposition: a.disposition as string | undefined, publishState: a.publishState as string | undefined,
    }),
  },
  {
    name: "where_was",
    description:
      "What an anchor id NAMED, at a commit that named it. The one question about an unplaceable id that can be ANSWERED rather than guessed.\n\n"
      + "An anchor id is an opaque digest of file + symbol path + disambiguator, so it cannot be read backwards. But a commit can be indexed and the id looked for: what comes back is an anchor THIS build minted, from source at that commit, whose own id is the one you asked about. Nothing is trusted and nothing is inferred.\n\n"
      + "Four answers, and they are not the same:\n"
      + "  • `found` — that is where it was. The file, the symbol path and the line.\n"
      + "  • `absent` — this build indexed that commit and does not produce that id. Either the code was not there, or another build's derivation spelled the id.\n"
      + "  • `ambiguous` — this build mints that id for more than one symbol there, so it cannot say which. Refuses rather than picking.\n"
      + "  • `unaddressed` — there is no commit to ask about. `@work` is the live index, not a commit.\n\n"
      + "WHAT IT DOES NOT TELL YOU: where that symbol is NOW. A rename or a signature change gives it a different id by construction, so no digest can confirm the pairing — that step is a judgement, and if you cannot make it beyond doubt, say so instead of re-pointing the record.",
    inputSchema: obj({
      anchorId: { type: "string", description: "The id that will not resolve." },
      ref: { type: "string", description: "The commit that named it — a finding's `sourceRef`, a doc version's `createdCommit`." },
    }, ["anchorId", "ref"]),
    handler: (a, c) => ops.whereWas(c.universe.path, String(a.anchorId ?? ""), a.ref ? String(a.ref) : undefined),
  },
  {
    name: "orphans",
    description:
      "What is pointing at code the working tree no longer has — \"what did that refactor break?\"\n\n"
      + "An anchor id is derived from file + symbol path + signature, so it survives a line move or a body rewrite, but NOT a rename, a deletion, or a change to an overload's parameter list. Reindex replaces the live index wholesale, so an annotation whose target the new index does not produce used to be silently stranded.\n\n"
      + "Four buckets, and the difference is the point:\n"
      + "  • `offTree` — the symbol is in a cached commit snapshot, almost always a PR branch. Nothing is lost; the working tree is just on another branch. Re-run against that ref.\n"
      + "  • `retained` — gone from the tree and every snapshot, but its last known file/symbol/line/hash was kept because work pointed at it. Readable and re-anchorable.\n"
      + "  • `located` — no copy here, but the record's OWN commit still produces that id, so this build read that commit and can say what the symbol was. Only appears with `locate`.\n"
      + "  • `lost` — no copy here and nothing found. Each row carries `why`, because *nothing to ask*, *not asked*, *asked and absent* and *asked and ambiguous* are four different situations and only some are fixable.\n\n"
      + "`locate` is an ACT, not a default: it indexes the commit each stranded record names, which is seconds per commit. Without it the reply carries `locatable` — how many records could be asked about and how many commits that would open — and claims nothing it has not checked.\n\n"
      + "Items carrying `posted` are live on a pull request as review comments — a third party can see them, so the map disagreeing with GitHub about them is the worst case.",
    inputSchema: obj({
      locate: { type: "boolean", description: "Index each stranded record's own commit and say what its id named there. Seconds per distinct commit." },
      maxCommits: { type: "number", description: "How many distinct commits `locate` may open (default 25). Whatever it does not reach is reported as `notAsked`, never dropped." },
    }),
    handler: (a, c) => ops.orphanedWork(c.universe.path, { locate: !!a.locate, maxCommits: a.maxCommits as number | undefined }),
  },
  {
    name: "findings",
    description: "Every finding and question on the map — whoever raised them, whether or not anyone was asked to act, and whichever store they live in. Both halves: a finding filed with `report_defect` and a finding the team folded from the sidecar are one row here. `shared_findings` is the other view of the same pull request, from the sidecar's side, and carries the corroboration and thread this list only summarises.\n\n`review_queue` answers \"what have I been asked to do\" and only lists items with an assignment — so a finding raised by `annotate` and published to a pull request was invisible to every query afterwards. This one answers \"what is on this map, and where has it got to\".\n\nFilters: `pr` (one pull request — findings store theirs, so this is exact and not a guess from the diff), `tier` (how settled: `unconfirmed` is the untriaged pile), `disposition` (what triage concluded) and `publishState` (local / approved / withdrawn / posted). `tier` and `disposition` name the same axis in two vocabularies, and where they differ PREFER `tier`: `disposition` is flattened from state and corroboration and cannot tell `invalid` from unreviewed, so a finding closed as invalid reads `disposition:\"open\"` while its tier is `settled`. Ask \"what has nobody looked at\" with `tier:\"unconfirmed\"` — `disposition:\"open\"` puts closed-out findings in the pile. `tier` is also the word `shared_findings` uses, so it reads both lists.\n\n`posted` items carry `postedRef` with the review and comment they landed in. Brief by default, same as `review_queue`. A finding a person's decision holds is marked `held` (which decision, and whether it is ruled or undecided), or `held: \"unknown\"` when the decisions log cannot be read — do not work on a held finding.",
    inputSchema: obj({
      pr: { type: "string", description: "Only findings on this pull request — including those filed on its branch before it was opened." },
      branch: { type: "string", description: "Only findings filed on this branch (`report_defect` with `{kind:\"branch\"}`) — for a branch with no pull request yet." },
      tier: { type: "string", enum: ["unconfirmed", "confirmed", "doubted", "settled"], description: "How settled it is — `unconfirmed` means nobody has weighed in yet. The vocabulary `shared_findings` uses." },
      remediation: { type: "string", enum: ["outstanding", "fixed-on-branch", "fixed-on-default", "deferred", "wont-fix"], description: "What HAPPENED about it — the other axis. `tier:\"confirmed\"` alone cannot tell an outstanding defect from one fixed last night." },
      disposition: { type: "string", enum: ["open", "confirmed", "partial", "rerated", "refuted", "accepted"] },
      publishState: { type: "string", enum: ["local", "approved", "withdrawn", "posted"] },
      includeResolved: { type: "boolean", description: "Also list findings a human has closed out (default false)." },
      includeAnswered: { type: "boolean", description: "Also return items an agent has already reported on." },
      ids: { type: "array", items: { type: "string" }, description: "Exactly these findings, by id — how you DEREFERENCE an id you were handed by `close_finding`, `revise_finding`, `comment`, `corroborate` or `shared_findings`. Applied before paging, and it implies `includeResolved`: you asked for this record, so its state is the answer, not a filter. Pair with `brief: false` to read one in full." },
      brief: { type: "boolean", description: "Default TRUE. `false` inlines each symbol's current source — large." },
      limit: { type: "number" },
      offset: { type: "number" },
    }, []),
    handler: (a, c) => ops.reviewQueue(c.universe.path, {
      assignedOnly: false,
      ids: a.ids as string[] | undefined,
      // Asking for a record by id and being told nothing exists, because a human
      // closed it, is the failure this whole affordance is for — so an id lookup
      // implies `includeResolved` rather than being filtered by it.
      includeResolved: Boolean(a.includeResolved) || !!(Array.isArray(a.ids) && a.ids.length),
      includeAnswered: Boolean(a.includeAnswered),
      brief: a.brief !== false,
      limit: a.limit as number | undefined, offset: a.offset as number | undefined,
      pr: (a.branch ? branchKeyFor(c.universe.path, String(a.branch)) : a.pr) as string | undefined, tier: a.tier as string | undefined,
      remediation: a.remediation as string | undefined,
      disposition: a.disposition as string | undefined, publishState: a.publishState as string | undefined,
    }),
  },
  {
    name: "close_finding",
    description: "Report back on a finding from `review_queue`. This records what you did; it does NOT resolve the finding — reporting and agreeing it is closed are different acts, and the human closes it after reading.\n\nIf you also pass a closing `state`, it is recorded as a PENDING ask (`fixed pending`, `refuted pending`) with your reason on it, and lands in a person's queue — you do not need `request_human` for that. An agent never closes a finding directly: its own closure goes through repair verification (`repair_request`). `result:\"fixed\"` with no `remediation` sets `fixed-on-branch` for you, because a report that says fixed must not leave the finding counted as open.\n\nThe answer is structured: `applied` lists what landed, `refused` says what did not and why, and `ok` is false if anything was refused. Do not read `note` for that.\n\n`result`:\n  • \"fixed\" — you changed the code. List every file you touched in `files`; more than one is refused, by design.\n  • \"answered\" — you investigated. Put the finding in `detail`: whether it is real, why, and what you checked.\n  • \"declined\" — you did not act. Say what it would take. Declining a fix that spans files, or that needs a judgement call you cannot make, is the RIGHT answer.\n\n`result` is what YOU DID; `disposition` is what turned out to be TRUE of the finding. They are different axes — a false positive is `answered` + `refuted`, because you did answer and the answer was \"not a defect\". Set `disposition` whenever you reached a conclusion: it is what decides whether this goes to the submitter, and prose saying \"recommend closing as invalid\" cannot be filtered on.\n\nThe same rule governs the other two conclusions an investigation reaches: a corrected `comment` and a re-rated `severity` go in the FIELDS, on the record, not into `detail`. A severity stated only in prose leaves the finding reading what it was filed as to everyone filtering by it.\n\nTakes any finding id — your own, another agent's, or the TEAM's from `shared_findings`; there is no second tool for the shared half and no `pr` to get wrong. On a team finding `disposition` becomes corroboration where it is a verdict (`confirmed`/`refuted`) and is reported back as not recorded otherwise. `comment`, `line` and `category` land at any point in a finding's life; only `severity` is refused, and only once somebody has confirmed it." + COMMENT_CONTRACT,
    inputSchema: obj({
      id: { type: "string", description: "A finding id, from `review_queue`, `findings` or `shared_findings`." },
      result: { type: "string", enum: ["fixed", "answered", "declined"] },
      detail: { type: "string", description: "What you did or found — the human reads this, so be concrete." },
      disposition: { type: "string", enum: ["open", "confirmed", "partial", "rerated", "refuted", "accepted"], description: DISPOSITION_DOC },
      comment: { type: "string", description: "Rewrite the submitter-facing version if your investigation changed it — as a standalone statement about the code, not as a diff against the filing, which the submitter has never seen. Max 800 characters. The previous wording is kept on the map." },
      line: { type: "number", description: "The line in the finding's own file that it actually points at. SET THIS — you have just read the code, and without it the comment is placed by geometry (the enclosing symbol's first changed line), which lands on a neighbouring member." },
      severity: { type: "string", enum: ["low", "medium", "high", "critical"], description: "Re-rate it, if the investigation changed the rating. Set the value you now believe — not the delta, and not a note about it in `detail`." },
      remediation: { type: "string", enum: ["outstanding", "fixed-on-branch", "fixed-on-default", "deferred", "wont-fix"], description: "What HAPPENED about it, as opposed to whether it is true — a separate axis from `disposition`. Set it when you have verified the code, and say where in `detail`. `fixed-on-branch` vs `fixed-on-default` is load-bearing: a fix on an unmerged branch means the mainline still carries the defect, so a linked bug must NOT be closed. Never reach for `refuted` to mean \"fixed\" — that marks a real defect a false positive and poisons the one question this data answers." },
      state: { type: "string", enum: ["created", "issued", "invalid", "refuted", "resolved", "withdrawn"], description: "Where the finding should END UP, if you have concluded that. Optional — reporting and closing are different acts, and most reports are not closes. A closing state is recorded as a PENDING ask carrying your `detail` as the reason — an agent never closes a finding directly (repair verification is its closure), shows as `refuted pending` / `fixed pending` on the item, and lands in a person's queue." },
      files: { type: "array", items: { type: "string" }, description: "Files you actually changed (for `fixed`). One file maximum." },
      at: RECORD_AT("Your verdict is grounded on it instead of the branch head (a finding witnessed at a commit it does not contain is refused), and the remediation names it."),
      by: { type: "string" },
    }, ["id", "result", "detail"]),
    mutates: true,
    handler: (a, c) => ops.closeFinding(c.universe.path, a as never),
  },
  {
    name: "post_round",
    description: "Post a round of questions for a person to answer, BEFORE asking them. Each decision carries the exact `AskUserQuestion` question it will be asked with (`payload`) and, per option, its `effects`: `{findings, on: \"settle\", as: \"refuted\"}` closes those findings once carried out as refuted, `{findings, on: \"settle\", as: \"accepted\"}` closes them as the person's explicit acceptance (findings only, never bugs), `{findings, on: \"unblock\"}` releases them as fix work. Ask with the `ask` payloads this returns, VERBATIM, then call `log_question` — a paraphrased question cannot be matched and reads as unverified.\n\n`kind`: \"options\" (a picked option is the ruling), \"words\" (the answer IS the words; no effects), or \"bulk\" (a multi-select whose options are items: a CHECKED item is ruled on separately, every unchecked item is approved; it must carry exactly one option with `approveAll: true`, because an empty multi-select cannot be submitted).\n\nThe question TEXT must name its ref and every finding its options act on — e.g. \"D13: close f_09deadcafef3 as refuted?\" — so words the person types back can be bound to what they were shown.\n\nRefused: a question text missing its ref or a finding; a finding this store does not hold, or holds only locally (publish it first); a settle without `as: \"refuted\"` or `as: \"accepted\"`, an `accepted` settle on a bug, an unblock with an `as`, a park option on a multi-select, two options sharing a label, two decisions sharing an id; automatic question supersession (`supersedes`); the follows field links context only, so withdraw explicitly; an option label with a newline or an arrow (a reader's verdict names it on one line); and `closesOnAnswer` (no answer closes a finding). A person's ruling is NOT a close: a settle holds its finding until the verifier carries it out. For an intent conflict, a resolution decision may carry `resolves: {answers: [firstId, secondId]}`; its exact question must show both verified answers' ids and JSON-quoted words, and its two effect-free labels must be `Preserve <id>`. Ask the person verbatim. If they give new Other words, have a reader verify a `(none)` reading before treating those words as the new intent; then ask a fresh valid question for any action they require. A third answer not shown remains unresolved.\n\nFor an organized stakeholder questionnaire, include `round.questionnaire` with stable id, title, optional context and recipient, ordered sections, and question ids matching the decisions. Choice questions have stable option ids and descriptions plus an explicit Other policy; short questions accept text; list questions have stable item ids/context and make unmarked approval explicit. The published form is frozen. Publication returns the questionnaire id, web hash link and retrieval instructions; answer submission is a separate, attested browser act, never performed by this agent tool.",
    inputSchema: obj({
      round: { type: "object", description: "{ id, source, pr?, branch?, notes?, questionnaire?: { id, title, context?, recipient?, sections: [{ id, title, context?, questions: [{ id (same as decision id), kind, prompt, ...format-specific choices/items and action meaning }] }] } }. A questionnaire freezes the entire displayed form and returns its stable retrieval ID and web link." },
      decisions: { type: "array", items: { type: "object" }, description: "Each { id, round, ref (\"D1\"), kind, payload (the AskUserQuestion question), options: [{ label (= the payload's option label, same order), effects, park?, recommended?, approveAll? }], follows?, origin? }" },
    }, ["round", "decisions"]),
    mutates: true,
    handler: (a, c) => ops.postRound(c.universe.path, a as never),
  },
  {
    name: "log_question",
    description: "After EVERY `AskUserQuestion` you put to the person, call this with the `round` (or rounds) you asked it for. Codemap finds the call itself — the one `AskUserQuestion` that asks one of the round's questions (you cannot see its id) — and reads the call and the person's answer from the transcript of a session that holds one of the round's carriers — it posted the round, was handed its question, or read it with `decision_round` — and only after that carrier, never from your summary. It records it as the answer to each decision in those rounds whose exact question it carries, posted before the person answered. A question that is the posted question of two rounds you named is refused on its own; the rest record. Calling it again for the same call records only what is missing, so retry freely after a failure. A confirm from `confirm_reading` is a posted question like any other: log it with its round. Yes (or Reading n) binds that reading as of when the words were typed, \"No — ask me again\" records the rejection (re-ask the original question), and their own words under Other are a typed reply for a reader, which never carries the confirm's meaning. Returns what each answer ruled and what waits on the person. Nothing closes a finding: a settle waits for the verifier. Two unlogged calls asking the round's questions are refused, naming both: then log each by `toolUseId`. In a new session (after /clear, or resuming), call `decision_round` on the round before you ask; a round handled only by a subagent cannot be logged here.",
    inputSchema: obj({
      toolUseId: { type: "string", description: "Only when a refusal named several calls: which one this is." },
      round: { description: "The round you asked it for, or a list when one call asked questions from several. Required: an identical question in another round must not take this answer.", oneOf: [{ type: "string" }, { type: "array", items: { type: "string" } }] },
    }, ["round"]),
    mutates: true,
    handler: (a, c) => ops.logQuestion(c.universe.path, a as never),
  },
  {
    name: "relay_answer",
    description: "The person TYPED their answer instead of picking (\"D2 B\", or free words). Give their whole message as `words`, exactly as typed, plus the round and decision ids you believe it answers: codemap finds the one message whose whole text is those words, typed after this session posted the round, was handed its question, or read it with `decision_round`, and copies it from the transcript — so part of a message never matches (in a new session, read the round with `decision_round` first). Nothing is parsed, not even \"D2 B\": a reader subagent binds the words (`record_reading`). Once bound, it is a verified answer, and between verified answers the later GIVEN stands; a reading may bind it to another question in the round instead, where it ranks the same way. Relaying the same message again is safe: it records nothing new. Two messages with those exact words are refused, naming both entry ids (then pass `entryId`). If no message matches, the words are recorded as UNVERIFIED: it unblocks, and its settles wait for the person; after a verified ruling it is shown to them and never applied.",
    inputSchema: obj({
      round: { type: "string", description: "The round you asked the question in." },
      decision: { type: "string", description: "The decision you believe the words answer." },
      entryId: { type: "string", description: "Only when a refusal named several messages: which one this is." },
      words: { type: "string", description: "The person's whole message, exactly as typed. Recorded unverified if no message in the transcript is exactly these words." },
    }, ["round", "decision"]),
    mutates: true,
    handler: (a, c) => ops.relayAnswer(c.universe.path, a as never),
  },
  {
    name: "reader_brief",
    description: "The exact prompt to launch a reader subagent with, for one answer in the person's own words — and the moment YOUR reading of the words is taken, before any reader exists. Pass your reading as `maps`; it is fixed from here: asking again returns the same brief, and a different reading is refused (it is re-issued only if the round changed under it and no verdict is held). The brief holds their words, the questions they may be read onto with exact labels, a request ID, and the verdict format — nothing of your reading. Launch a NEW general-purpose subagent (not a fork) with exactly this prompt, after the words were typed, and send it nothing else: the reader calls `submit_verdict` itself. Then `record_reading`. Refused: words after a verified ruling that no person confirmed, an unread and unbound answer on a withdrawn question, and a reading that could not bind. Known gaps, left open by the owner: stopping a reader before it submits and launching another, and launching a reader with a hand-built copy of the brief before asking for it.",
    inputSchema: obj({
      answer: { type: "string", description: "The answer id (from `awaitingReading` on `decision_rounds`)." },
      maps: { type: "array", items: { type: "object" }, description: "YOUR reading of the words: [{ decision, option | null }], at least one line. Compared with the reader's verdict." },
      reading: { type: "string", description: "Your reading in prose, shown beside a dispute." },
      asks: { type: "string", description: "Words asking for work no option held — post a decision for it." },
    }, ["answer", "maps"]),
    mutates: true,
    handler: (a, c) => ops.readerBrief(c.universe.path, a as never),
  },
  {
    name: "submit_verdict",
    description: "For a READER subagent only: your verdict on the words in your brief, which the brief tells you to send here yourself. `verdict` is your verdict lines as text — one per pick, `D<n> → <exact option label>`; `D<n> → (none)`; or the single line `unclear: <why>`. It is held on this machine and recorded once codemap finds this call in your own transcript. One that does not parse or could not bind is refused and not held: correct it and call again. Pass the exact `request` ID issued with a new brief; it binds this verdict to that frozen request. Older local answer-keyed briefs may omit it. The successful held result returns a receipt used only for transcript correlation. A session calling this itself is not a reader, and its verdict is discarded.",
    inputSchema: obj({
      answer: { type: "string", description: "The answer id your brief names." },
      request: { type: "string", description: "Exact request ID from a new reader brief; legacy local briefs may omit it." },
      verdict: { type: "string", description: "Your verdict lines." },
    }, ["answer", "verdict"]),
    mutates: true,
    handler: (a, c) => ops.submitVerdict(c.universe.path, a as never),
  },
  {
    name: "record_reading",
    description: "Record the reader's held verdict for an answer — the explicit call when nothing else follows; any later decisions call here that may write records it too. Codemap finds the reader's own `submit_verdict` call on this machine and checks it: a subagent launched after the words with exactly `reader_brief`'s prompt, not a fork, sent no message before it submitted, reading one answer. The first held verdict whose own successful result receipt verifies counts; a later reader is refused. Agree with your reading and the words bind; disagree and they wait for the person (`confirm_reading` offers the reading(s)); unclear and they wait (re-ask the question). `pending` means the reader's call is not in its transcript yet: call again in a moment.",
    inputSchema: obj({ answer: { type: "string", description: "The answer id from `decision_round`." } }, ["answer"]),
    mutates: true,
    handler: (a, c) => ops.recordReading(c.universe.path, a as never),
  },
  {
    name: "operation_signoff_question",
    description: "The exact operation and its framing as a question for the person: sign off this operation, or plan only. Post it as a decision and ask it verbatim. Signs nothing itself.",
    inputSchema: obj({ operationId: { type: "string" }, ref: { type: "string", description: "Decision reference shown in the exact question; defaults to D1." } }, ["operationId"]),
    handler: (a, c) => ops.operationSignoffQuestion(c.universe.path, a as never),
  },
  {
    name: "operation_signoff_reader_brief",
    description: "The brief for an independent reader of a person's sign-off answer. Launch a new subagent with exactly this prompt; it calls submit_operation_signoff_verdict, then you call record_operation_signoff_verdict.",
    inputSchema: obj({ operationId: { type: "string" }, answerId: { type: "string" } }, ["operationId", "answerId"]),
    mutates: true,
    handler: (a, c) => ops.operationSignoffReaderBrief(c.universe.path, a as never),
  },
  {
    name: "submit_operation_signoff_verdict",
    description: "The reader's own verdict: does this answer sign off exactly this operation (sound) or not (unsound)? Held until recorded.",
    inputSchema: obj({ requestId: { type: "string" }, verdict: { type: "string", enum: ["sound", "unsound"] }, rationale: { type: "string" } }, ["requestId", "verdict", "rationale"]),
    mutates: true,
    handler: async (a, c) => ops.submitOperationSignoffVerdict(c.universe.path, a as never),
  },
  {
    name: "record_operation_signoff_verdict",
    description: "Record a reader's held verdict by its receipt: codemap finds the reader's submit call that returned it and checks its transcript (launched with the exact brief, its own call). Returns the agentId and callId that apply_operation_signoff's reader ref takes." + " `pending`: the call is not in its transcript yet — call again in a moment (for up to a minute). An error repeats on every call unless codemap itself changes (a fork, a message sent after launch, a call this machine's transcripts do not show) — launch a new one. The receipt is not spent: if the refusal was codemap's defect, it records after the fix.",
    inputSchema: RECORD_BY_RECEIPT,
    mutates: true,
    handler: async (a, c) => ops.recordOperationSignoffVerdict(c.universe.path, a as never),
  },
  {
    name: "apply_operation_signoff",
    description: "Credit the person with signing off this one operation, from their verified answer and a recorded sound reader. Pulls and rechecks first; any change refuses. It never approves framing, other operations or ratification.",
    inputSchema: obj({ operationId: { type: "string" }, answerId: { type: "string" }, reader: APPLICATION_RECEIPT_REF }, ["operationId", "answerId", "reader"]),
    mutates: true,
    handler: (a, c) => ops.applyOperationSignoff(c.universe.path, a as never),
  },
  {
    name: "application_reader_brief",
    description: "The brief for an independent reader of whether a human ruling applies to one issue. Slots 1 and 2 are readers; slot 3 arbitrates two who disagree (pass their receipts). Launch a new subagent (not a fork) with exactly this prompt and send it nothing else; it calls submit_application_verdict.",
    inputSchema: obj({
      issue: APPLICATION_ISSUE_REF,
      answerId: { type: "string", description: "Exact current verified human ruling answer event ID." },
      role: { type: "string", enum: ["reader", "arbitrator"], description: "Omit for a reader; arbitration requires two recorded readers in disagreement." },
      slot: { type: "integer", minimum: 1, maximum: 3, description: "1 or 2 for readers; 3 for arbitrator." },
      readers: { type: "array", items: APPLICATION_RECEIPT_REF, description: "For an arbitrator, the two recorded reader receipts whose rationales it must read." },
    }, ["issue", "answerId", "slot"]),
    mutates: true,
    handler: (a, c) => applicationReaderBrief(c.universe.path, a as never),
  },
  {
    name: "submit_application_verdict",
    description: "The reader's own verdict, sound or unsound, with its rationale. Held until the launching session calls record_application_verdict.",
    inputSchema: obj({
      requestId: { type: "string", description: "Exact requestId returned by application_reader_brief." },
      verdict: { type: "string", enum: ["sound", "unsound"] },
      rationale: { type: "string", description: "Why the ruling defeats the premise or explicitly accepts the complete finding as real and deliberately not being fixed." },
    }, ["requestId", "verdict", "rationale"]),
    mutates: true,
    handler: async (a, c) => submitApplicationVerdict(c.universe.path, a as never),
  },
  {
    name: "record_application_verdict",
    description: "Record a reader's held verdict by its receipt: codemap finds the reader's submit call that returned it and checks its transcript (launched with the exact brief, its own call). Returns the agentId and callId that apply_ruling's reader refs take." + " `pending`: the call is not in its transcript yet — call again in a moment (for up to a minute). An error repeats on every call unless codemap itself changes (a fork, a message sent after launch, a call this machine's transcripts do not show) — launch a new one. The receipt is not spent: if the refusal was codemap's defect, it records after the fix.",
    inputSchema: RECORD_BY_RECEIPT,
    mutates: true,
    handler: async (a, c) => recordApplicationVerdict(c.universe.path, a as never),
  },
  {
    name: "apply_ruling",
    description: "Apply a current verified human ruling to one issue, closing it. A direct mention needs one sound reader; otherwise two independent readers, and an arbitrator if they disagree — recorded from their transcripts, since a missing transcript never closes an issue. Rechecks authority and the issue under the append lock; a ruling spends only when it closes the issue. Retrying returns the original receipt.",
    inputSchema: obj({
      issue: APPLICATION_ISSUE_REF,
      answerId: { type: "string", description: "Exact current verified human ruling answer event ID." },
      readers: { type: "array", items: APPLICATION_RECEIPT_REF, description: "One or two separately launched, recorded, soundness reader receipts as required by the displayed issue mention." },
      arbitrator: APPLICATION_RECEIPT_REF,
    }, ["issue", "answerId", "readers"]),
    mutates: true,
    handler: (a, c) => applyRuling(c.universe.path, a as never),
  },
  {
    name: "confirm_reading",
    description: "A decision marked `possiblySuperseded` has the person's typed words that may overturn its ruling, not yet bound. Ask them what they meant: this POSTS a confirm question into the words' round, with codemap's own text, and returns it as `ask` — for unread words, your own reading as `maps`, which they confirm (Yes), reject (\"No — ask me again\": then re-ask the original question), or answer in their own words (Other, read by a reader like any reply); for words the reader and you read differently, both readings as options. Until it is answered it holds the findings its readings act on and waits on the person. Ask it verbatim with AskUserQuestion, then `log_question` the call with that round. A Yes binds the reading as of when they TYPED the words. Asking again returns the open confirm rather than posting a second. Refused: a reading that could not bind, a ref two questions in the round share, and an unclear reading. An unread, unbound superseded question needs a fresh question; an already completed reading can still be confirmed.",
    inputSchema: obj({
      answer: { type: "string", description: "The answer id of the words (from `possiblySuperseded` on `decision_round`)." },
      maps: { type: "array", items: { type: "object" }, description: "Your reading of the words, for unread words: [{ decision, option | null }]." },
    }, ["answer"]),
    mutates: true,
    handler: (a, c) => ops.confirmReading(c.universe.path, a as never),
  },
  {
    name: "comparison_detail",
    description: "One pair comparison: both frozen answers, reader judgments and its current state. Pending, unclear, incompatible and disputed pause dependent work; equivalent releases this pair.",
    inputSchema: obj({ id: { type: "string" } }, ["id"]),
    mutates: false,
    handler: (a, c) => comparisonDetail(c.universe.path, String(a.id)),
  },
  {
    name: "request_comparison",
    description: "Ask for a semantic comparison of two current answers from different people. Freezes their full context and the affected issues, and pauses dependent work until a reader judges.",
    inputSchema: obj({ answers: { type: "array", items: { type: "string" }, description: "Two exact answer IDs." },
      issues: { type: "array", items: { type: "object" }, description: "Optional canonical issue refs narrowing the affected scope." } }, ["answers"]),
    mutates: true,
    handler: (a, c) => requestComparison(c.universe.path, a as never),
  },
  {
    name: "comparison_reader_brief",
    description: "The neutral brief for an independent comparison reader. Launch a new subagent with exactly this prompt; it calls submit_comparison_judgment, then you call record_comparison_judgment.",
    inputSchema: obj({ id: { type: "string", description: "Exact comparison request ID." } }, ["id"]),
    mutates: true,
    handler: (a, c) => comparisonBrief(c.universe.path, String(a.id)),
  },
  {
    name: "submit_comparison_judgment",
    description: "The reader's own judgment: equivalent, incompatible or unclear, with a rationale. Held until recorded.",
    inputSchema: obj({ request: { type: "string" }, verdict: { type: "string", enum: ["equivalent", "incompatible", "unclear"] },
      rationale: { type: "string" } }, ["request", "verdict", "rationale"]),
    mutates: true,
    handler: (a, c) => submitComparisonJudgment(c.universe.path, a as never),
  },
  {
    name: "record_comparison_judgment",
    description: "Record a reader's held judgment after checking its transcript: launched with the exact brief, its own submit call and receipt.",
    inputSchema: obj({ request: { type: "string" } }, ["request"]),
    mutates: true,
    handler: (a, c) => recordComparisonJudgment(c.universe.path, a as never),
  },
  {
    name: "comparison_resolution_brief",
    description: "The question that asks the person to choose between two incompatible or disputed answers, with any closures already executed. Ask it verbatim with AskUserQuestion, then call resolve_comparison.",
    inputSchema: obj({ id: { type: "string" } }, ["id"]),
    mutates: false,
    handler: (a, c) => comparisonResolutionBrief(c.universe.path, String(a.id)),
  },
  {
    name: "resolve_comparison",
    description: "Record the person's choice between two answers from their AskUserQuestion call: ask comparison_resolution_brief's question verbatim, then call this. codemap finds the call that asked it (you cannot see its id), after the brief in this session; `toolUseId` only when a refusal named several. A correction names the resolution it revises. Never reverts a past closure.",
    inputSchema: obj({ request: { type: "string" }, preserve: { type: "string" }, rationale: { type: "string" },
      shownHash: { type: "string" }, executionsHash: { type: "string" }, toolUseId: { type: "string" },
      revises: { type: "string" }, shownResolution: { type: "object" } },
    ["request", "preserve", "rationale", "shownHash", "executionsHash"]),
    mutates: true,
    handler: (a, c) => resolveComparison(c.universe.path, {
      request: String(a.request), preserve: String(a.preserve), rationale: String(a.rationale),
      shownHash: String(a.shownHash), executionsHash: String(a.executionsHash),
      ...(a.toolUseId ? { toolUseId: String(a.toolUseId) } : {}),
      ...(a.revises ? { revises: String(a.revises), shownResolution: a.shownResolution as never } : {}),
      source: "question",
    }),
  },
  {
    name: "decision_revision_relay_brief",
    description: "The one question to show a person before recording their revision of a ruling through you. Ask it verbatim, then call record_relayed_decision_revision with the call.",
    inputSchema: obj({ decision: { type: "string" }, revises: { type: "array", items: { type: "string" } },
      findings: { type: "array", items: { type: "string" } },
      issues: { type: "array", items: { type: "object" }, description: "Optional exact canonical issue references." } },
    ["decision", "revises", "findings"]),
    mutates: false,
    handler: (a, c) => ops.revisionRelayBrief(c.universe.path, a as never),
  },
  {
    name: "record_relayed_decision_revision",
    description: "Record a person's revision from the AskUserQuestion call that showed them the ruling and scope (decision_revision_relay_brief's question, verbatim). codemap finds the call that asked it (you cannot see its id), after the brief in this session; `toolUseId` only when a refusal named several. The transcript supplies their words and time; a mismatch refuses.",
    inputSchema: obj({ decision: { type: "string" }, revises: { type: "array", items: { type: "string" } },
      findings: { type: "array", items: { type: "string" } },
      issues: { type: "array", items: { type: "object" } }, toolUseId: { type: "string" } },
    ["decision", "revises", "findings"]),
    mutates: true,
    handler: (a, c) => ops.reviseDecisionRelayed(c.universe.path, a as never),
  },
  {
    name: "report_ruling",
    description: "Report a ruling that looks wrong or conflicts with another: posts the question asking its principal whether to withdraw it. Only their \"Withdraw it\" answer lets withdraw_decision retire it.",
    inputSchema: obj({ decision: { type: "string" }, answer: { type: "string", description: "The ruling (answer id) you are reporting." },
      reason: { type: "string", description: "What looks wrong or conflicting, for the person." } }, ["decision", "answer", "reason"]),
    mutates: true,
    handler: (a, c) => ops.reportRuling(c.universe.path, a as never),
  },
  {
    name: "withdrawal_reader_brief",
    description: "Withdrawing an UNANSWERED question: the brief for reader slot 1 or 2, or 3 to arbitrate when they disagree (pass both readers' refs). Launch each reader subagent with exactly the returned prompt; it calls submit_withdrawal_verdict.",
    inputSchema: obj({ decision: { type: "string" }, reason: { type: "string" }, slot: { type: "integer", enum: [1, 2, 3] },
      readers: { type: "array", items: { type: "object" } } }, ["decision", "reason", "slot"]),
    mutates: true,
    handler: (a, c) => ops.withdrawalReaderBrief(c.universe.path, a as never),
  },
  {
    name: "submit_withdrawal_verdict",
    description: "A withdrawal reader's own verdict: sound or unsound, with its rationale. Held until withdraw_decision checks your transcript.",
    inputSchema: obj({ requestId: { type: "string" }, verdict: { type: "string", enum: ["sound", "unsound"] }, rationale: { type: "string" } }, ["requestId", "verdict", "rationale"]),
    mutates: true,
    handler: async (a, c) => ops.submitWithdrawalVerdict(c.universe.path, a as never),
  },
  {
    name: "withdraw_decision",
    description: "Withdraw an unanswered question with two readers' verdicts (review: readers, and an arbitrator if they disagreed), or retire a ruling as its principal's \"Withdraw it\" answer to report_ruling's question (answer and relay). An agent never retires a ruling on its own.",
    inputSchema: obj({
      decision: { type: "string" }, answer: { type: "string", description: "The ruling being retired; omit for an unanswered question. Only its principal's answers are withdrawn: a colleague's earlier answer stands." },
      reason: { type: "string" }, relay: { type: "string", description: "The report_ruling question the person answered." },
      review: { type: "object", description: "{ readers: [ref, ref], arbitrator?: ref }, each ref { requestId, receipt } — the brief's request id and the receipt the reader reports. codemap finds the reader's call by its receipt." },
    }, ["decision", "reason"]),
    mutates: true,
    handler: (a, c) => ops.withdrawDecision(c.universe.path, a as never),
  },
  {
    name: "questionnaire_list",
    description: "Published questionnaires with per-person progress, and codemapOpen: whether the codemap web UI is open on this machine now — the cue to send questions there instead of asking here. Remote answers arrive after codemap sync.",
    inputSchema: obj({}),
    mutates: false,
    handler: (a, c) => ops.questionnaireList(c.universe.path),
  },
  {
    name: "questionnaire_detail",
    description: "One questionnaire by id: its sections and questions, submitted answers and per-person progress. Remote answers arrive after codemap sync.",
    inputSchema: obj({ id: { type: "string", description: "Stable questionnaire or round ID." } }, ["id"]),
    mutates: false,
    handler: (a, c) => ops.questionnaireDetail(c.universe.path, String(a.id)),
  },
  {
    name: "questionnaire_status",
    description: "A questionnaire's current answers and progress with a content cursor, for questionnaire_wait. Remote answers arrive after codemap sync.",
    inputSchema: obj({ id: { type: "string" }, cursor: { type: "string", description: "Optional cursor from a previous status." } }, ["id"]),
    mutates: false,
    handler: (a, c) => questionnaireStatus(c.universe.path, String(a.id), typeof a.cursor === "string" ? a.cursor : undefined),
  },
  {
    name: "questionnaire_wait",
    description: "Wait up to 60 seconds for a questionnaire to change locally since a cursor. Does not sync.",
    inputSchema: obj({ id: { type: "string" }, cursor: { type: "string" }, timeoutMs: { type: "integer", description: "Finite wait, 0 to 60000 milliseconds." } }, ["id", "cursor", "timeoutMs"]),
    mutates: false,
    handler: (a, c) => waitQuestionnaireStatus(c.universe.path, String(a.id), String(a.cursor), Number(a.timeoutMs)),
  },
  {
    name: "decision_rounds",
    description: "Every posted round, and the three things the person reads: what waits on them (unanswered, or answers that need them again), rulings not yet carried out (a settle waits for the verifier; an unblock is fix work), readings in dispute, and what they parked (until its date; the day after, it waits on them again). `possiblySuperseded`: rulings the person's own later words may overturn, not yet bound — do not act on those rulings until `confirm_reading` settles them. Also free text still waiting for a reader — an agent's job, not theirs. `intentCandidates` contains mechanically detectable independent human rulings, including relayed human words: request an independent semantic comparison of their full intent, including across different questions. Equivalent reader evidence releases only that pair's restriction; incompatible intent needs a shown human resolution, and unclear intent remains pending. Candidate detection is incomplete, and writer causality does not prove what the human knew when speaking. `status: \"blocked\"` means the log could not be read and these lists may be wrong.",
    inputSchema: obj({}),
    mutates: false,
    handler: (a, c) => ops.decisionRounds(c.universe.path),
  },
  {
    name: "decision_round",
    description: "One round: each decision's exact question and effects, its standing answer (what it ruled, what waits, any reading) and any `possiblySuperseded` words, which findings it holds and why (with when each hold began), and the three views for this round, including unresolved human intent candidates. A conflicting ruling is visible but is not uncontested permission to act.",
    inputSchema: obj({ id: { type: "string" } }, ["id"]),
    mutates: false,
    handler: (a, c) => ops.decisionRound(c.universe.path, String(a.id)),
  },
  {
    name: "nominate_comparison",
    description: "Put two verified answers from different people up for comparison when the overlap is not visible from their questions. Name the affected issues and why; pauses dependent work until a reader judges.",
    inputSchema: obj({
      answers: { type: "array", items: { type: "string" }, description: "Two exact original answer ids." },
      findings: { type: "array", items: { type: "string" }, description: "Affected exact finding ids named by either question; ambiguous reviews need typed refs." },
      issues: { type: "array", items: { type: "object" }, description: "Canonical affected finding or bug refs with universe, kind, scope and exact id." },
      reason: { type: "string", description: "Why the answers may govern the same issue." },
    }, ["answers", "reason"]),
    mutates: true,
    handler: (a, c) => ops.nominateComparison(c.universe.path, a as never),
  },
  {
    name: "revise_finding",
    description:
      "Correct a finding — yours or somebody else's — without losing what it used to say.\n\n"
      + "Findings get filed before they are understood: a report goes in, investigation shows it was overstated or aimed at the wrong line, and the correction has to be visible AS a correction. Revisions APPEND; nothing is destroyed, and the previous wording stays readable ON THE MAP.\n\n"
      + "The submitter is not a party to that history: they receive the latest `comment` and nothing else. A revised comment therefore has to STAND ALONE — rewritten as if filed fresh, not written as a correction to the one before it.\n\n"
      + "Use it to sharpen a `comment`, to record what triage concluded (`disposition`), to re-rate a `severity` you now think is wrong, or to set `publishPath` for a finding about code the pull request does not touch.\n\n"
      + "Takes any finding id — your own, another agent's, or the TEAM's from `shared_findings`. The store the row lives in is not yours to work out, and it is not visible in the id.\n\n"
      + "TWO REFUSALS, both because the revision would otherwise be written and then ignored:\n"
      + "  • Already on the pull request — revising it here would diverge from the copy the submitter is acting on. Reply there instead.\n"
      + "  • `severity` on a CONFIRMED finding — the one field where \"somebody stood behind this number\" is the whole content, so re-rating it is theirs. Everything else about the finding you may rewrite at any point in its life, confirmed or not: what a finding SAYS is the text that gets published and acted on, and leaving a wrong one standing under a correction is worse for the reader than replacing it. Nothing is lost — the previous wording stays in `revisions`.\n\n"
      + "On a team finding `disposition` has nowhere true to live: `confirmed` and `refuted` are recorded as corroboration (with your `text` as the rationale), and the other four are reported back as not recorded rather than dropped quietly. `publishPath`/`publishLine` are local publishing fields with no shared equivalent."
      + COMMENT_CONTRACT,
    inputSchema: obj({
      id: { type: "string", description: "A finding id, from `findings` or `shared_findings`." },
      text: { type: "string", description: "The evidence — for the map, not published." },
      comment: { type: "string", description: "The submitter-facing version, rewritten to stand alone — it replaces the old one for the reader, who never sees what it replaced. Max 800 characters." },
      disposition: { type: "string", enum: ["open", "confirmed", "partial", "rerated", "refuted", "accepted"], description: DISPOSITION_DOC },
      severity: { type: "string", enum: ["low", "medium", "high", "critical"] },
      line: { type: "number", description: "The line in the finding's OWN file that it points at — the normal way to say where it is." },
      publishPath: { type: "string", description: "For a finding about code this PR does not touch: the file IN THE DIFF nearest to the problem. An out-of-diff override, not the everyday field — use `line` for that." },
      publishLine: { type: "number", description: "Line within `publishPath`. Only meaningful alongside it." },
      remediation: { type: "string", enum: ["outstanding", "fixed-on-branch", "fixed-on-default", "deferred", "wont-fix"], description: "What HAPPENED about it, as opposed to whether it is true — a separate axis from `disposition`. Set it when you have verified the code, and say where in `detail`. `fixed-on-branch` vs `fixed-on-default` is load-bearing: a fix on an unmerged branch means the mainline still carries the defect, so a linked bug must NOT be closed. Never reach for `refuted` to mean \"fixed\" — that marks a real defect a false positive and poisons the one question this data answers." },
      ref: { type: "string", description: "Re-witness against this ref after re-reading the code — how a finding blocked as \"written against a different version\" is cleared. Not available on a TEAM finding — the fold has no re-witness event, and it says so rather than dropping it." },
      category: { type: "string", description: "Review bucket: Authorization, Logic, Tenant Safety, Performance, Domain Model, Validation, …" },
      allowPostEdit: { type: "boolean", description: "Revise even though it is already posted. The GitHub copy is NOT updated — reply there instead; this only stops the map from silently disagreeing with it. Lifts ONLY the already-posted refusal — there is no gate it lifts on `severity`, and nothing here edits the GitHub copy" },
      by: { type: "string" },
    }, ["id"]),
    mutates: true,
    handler: (a, c) => ops.reviseOn(c.universe.path, a as never),
  },
  {
    name: "questions",
    description: "List open questions a human left during review — the 'answer these to improve the docs' queue. Address each (edit the cited doc), then resolve_question.",
    inputSchema: obj({ includeResolved: { type: "boolean" } }),
    handler: (a, c) => ops.listQuestions(c.universe.path, a),
  },
  {
    name: "resolve_question",
    description: "Close out a review QUESTION (or re-open with resolved:false) once you've answered it by improving the documentation.\n\nQuestions only. Reporting on a finding and agreeing it is closed are different acts — use `close_finding` to say what you did and what you found; the human closes it after reading.\n\nDispatches on the record. Your own question closes here AND on the team's copy — except from an agent, which closes the local one and is told the shared copy is still open, because settling a question for everybody is a person's act. A teammate's question (`shared:true` in `questions`) has no local copy at all, so an agent is refused outright: `answer_shared_note` is the tool for that.",
    inputSchema: obj({ id: { type: "string" }, resolved: { type: "boolean" } }, ["id"]),
    mutates: true,
    handler: (a, c) => ops.resolveAnnotation(c.universe.path, a.id, a.resolved !== false, { actor: "agent" }),
  },

  // --- shared review (the sidecar). Absent a sidecar these say so and change nothing.
  {
    name: "sync",
    description: "Push this session's staged writes — all of them, or none — and bring shared state to the team's latest. A single write outside a transaction already syncs inline; `sync` is how a TRANSACTION (`begin`) lands. Each staged write is checked against the log as it stands now: if any is refused, nothing is pushed and every conflict comes back with why — drop the refused ones (`drop_staged`), add what you need, and `sync` again. Online only: without the network it fails and your staged writes stay staged.",
    inputSchema: obj({}),
    mutates: true,
    handler: (_a, c) => shared.sharedSync(c.universe.path),
  },
  {
    name: "begin",
    description: "Open a transaction for this session: every shared write after this STAGES instead of syncing, reads back as if it had landed, and goes to the team in ONE push when you `sync` — all or none. Use it for anything more than a single act: it is faster (one push, not one per act; GitHub recommends at most 6 pushes a minute per repository) and it lands together. `discard` drops the lot.",
    inputSchema: obj({}),
    mutates: true,
    handler: (_a, c) => shared.beginTransaction(c.universe.path),
  },
  {
    name: "discard",
    description: "Drop every write this session has staged and close its transaction. What was only staged never reaches the team. A write whose push failed while the remote was unreachable may already have landed: it is dropped too and listed in `mayHaveLanded`, so check the shared state before redoing it.",
    inputSchema: obj({}),
    mutates: true,
    handler: (_a, c) => shared.discardTransaction(c.universe.path),
  },
  {
    name: "drop_staged",
    description: "Drop ONE staged write by its event id (from `staged`, or a refused `sync`'s conflicts), or dismiss a local conflict left by a session that ended. The queue is append and drop only: to change a staged write, drop it and write it again — writes after it that depended on it must be dropped and redone too.",
    inputSchema: obj({ id: { type: "string", description: "The staged write's event id." } }, ["id"]),
    mutates: true,
    handler: (a, c) => shared.dropStagedWrite(c.universe.path, String(a.id ?? "")),
  },
  {
    name: "staged",
    description: "What this session has staged and not yet synced, whether a transaction is open, and the local conflicts: writes refused when they were attempted after their session ended (a closed tab, an ended MCP session). Each row carries why it was last refused and the write itself (`data`), so you can redo it. Reading them makes them this session's: resolve each conflict (`drop_staged`, then write it again if it still applies) before the next sync, which refuses until you do; the closed session's valid writes come with them and land on that sync.",
    inputSchema: obj({}),
    handler: (_a, c) => shared.stagedWrites(c.universe.path),
  },
  {
    name: "pull",
    description: "Receive the team's shared review state WITHOUT sending yours. Use it to read what the team knows before deciding whether your own findings are ready to publish; use `sync` when you want both halves. Same fold and the same queueing as `sync` — only the push is missing.",
    inputSchema: obj({}),
    mutates: true,
    handler: (_a, c) => shared.sharedPull(c.universe.path),
  },
  {
    name: "link_review",
    description: "Record that pull request `pr` was opened from `branch`, so the findings filed on that branch before the pull request existed (`report_defect` with `{kind:\"branch\"}`) show under it. Normally automatic: resolving a pull request through `gh` (`pr_packet`, and the other pull-request tools) records its head branch. Use this where `gh` is not available, since a pull request's git ref carries no branch name. Idempotent. Never link a fork's pull request to a local branch that merely shares its name.",
    inputSchema: obj({
      pr: { type: "string", description: "Pull request number." },
      branch: { type: "string", description: "The branch it was opened from." },
    }, ["pr", "branch"]),
    mutates: true,
    handler: (a, c) => shared.linkReviewOp(c.universe.path, a.pr, a.branch),
  },
  {
    name: "mark_pr_reviewed",
    description: "Record, for the team, that you reviewed a pull request (or a branch before its pull request exists) — call it at the END of every PR review, INCLUDING one that found nothing: \"reviewed, 0 findings\" is exactly what nobody can see otherwise. It records the commit reviewed, that an agent did it, and the open-finding count (counted for you). It reads stale on every surface once the pull request is pushed again, so re-run it after re-reviewing. `headSha` defaults to the head you were last shown for the pull request; pass it when you reviewed a specific commit. Needs a sidecar.",
    inputSchema: obj({
      pr: { type: "string", description: "Pull request number." },
      branch: { type: "string", description: "Instead of `pr`: a branch whose pull request is not open yet. Its mark shows on the pull request once that opens." },
      headSha: { type: "string", description: "The commit you reviewed. Defaults to the pull request's head as you were last shown it, or the branch's head." },
      model: { type: "string", description: "Your model id, if you know it. Never guess." },
    }),
    mutates: true,
    handler: async (a, c) => {
      if (!!a.pr === !!a.branch) return { error: "pass exactly one of `pr` or `branch`" };
      return shared.markReviewRan(c.universe.path, a.pr ? String(a.pr) : `branch:${a.branch}`, { headSha: str(a.headSha), model: a.model });
    },
  },
  {
    name: "pr_review_marks",
    description: "Read who has marked a pull request (or a branch) reviewed, and at which commit: each reviewer's latest mark, person or agent, with the open-finding count it recorded. On a pull request, marks on the branches it was opened from count too. `stale` is true when the pull request has moved past the reviewed commit, judged against GitHub's answer, which can be up to a minute old, so a push in the last minute may not show yet; it is null when its head cannot be looked up now (no `gh`, or a branch) — never read null as current.",
    inputSchema: obj({
      pr: { type: "string", description: "Pull request number." },
      branch: { type: "string", description: "Instead of `pr`: a branch (`feature/x`, or `origin/feature/x`)." },
    }),
    handler: async (a, c) => {
      if (!!a.pr === !!a.branch) return { error: "pass exactly one of `pr` or `branch`" };
      // No `head` argument on purpose: every head compared here comes from git or gh, so it is
      // a lowercase full sha, and a caller-supplied one could read a stale mark as current.
      return shared.prReviewMarks(c.universe.path, a.pr ? String(a.pr) : `branch:${a.branch}`);
    },
  },
  {
    name: "pr_links",
    description: "Read the pull requests linked to one (`link_prs`): each partner with its title and state when `gh` can look it up, which must merge first (`order`: together, partner-first or this-first), and its review marks when its repository is a universe in this workspace.",
    inputSchema: obj({
      pr: { type: "string", description: "Pull request: a number in this universe's repository, owner/repo#N, or its GitHub URL." },
    }, ["pr"]),
    handler: (a, c) => shared.prLinks(c.universe.path, String(a.pr), { universes: c.ws.universes.map((u) => ({ id: u.id, path: u.path })) }),
  },
  {
    name: "link_prs",
    description: "Link two pull requests so each one's page shows the other, with its title, state and review marks. Two uses: a FE + BE pair that ships together (e.g. a React PR and the API PR it needs) — link them with no direction; and \"needs X before merge\", for a PR that must wait for another, on a different ticket too — pass `needs` naming the one that must merge first. Display only: nothing is blocked. One record for the whole workspace, so link once from either side. A pull request is a number (in this universe's repository), owner/repo#N, or its GitHub URL. Re-linking with a different `needs` replaces the direction; re-linking without a `needs` keeps it, so re-asserting a link never erases a merge order — pass `needs: \"together\"` to clear one.",
    inputSchema: obj({
      a: { type: "string", description: "One pull request." },
      b: { type: "string", description: "The other, usually in another repository: owner/repo#N." },
      needs: { type: "string", description: "Optional: the one of the two that must merge FIRST, or \"together\" to clear a direction. Omitted: a new link merges together, an existing one keeps its direction." },
      model: { type: "string", description: "Your model id, if you know it. Never guess." },
    }, ["a", "b"]),
    mutates: true,
    handler: (a, c) => shared.linkPrs(c.universe.path, a.a, a.b, { needs: str(a.needs), model: a.model }),
  },
  {
    name: "unlink_prs",
    description: "Remove a link between two pull requests (`link_prs`) that you judge wrong. Logged like any act, and a person can link them again from the PR page.",
    inputSchema: obj({
      a: { type: "string", description: "One pull request." },
      b: { type: "string", description: "The other." },
      model: { type: "string", description: "Your model id, if you know it. Never guess." },
    }, ["a", "b"]),
    mutates: true,
    handler: (a, c) => shared.unlinkPrs(c.universe.path, a.a, a.b, { model: a.model }),
  },
  {
    name: "shared_findings",
    description: "Findings on the sidecar for a pull request — everyone's, not just yours. Read this before filing: a finding somebody has already raised and refuted does not need raising again.\n\nTwo different questions, and they are NOT the same list:\n  • `tier` — how settled each finding is. `unconfirmed` is the untriaged pile: filed, and nobody has weighed in. That is what \"what still needs triage\" means, and it is what you want when somebody asks for the ones not confirmed yet. Also `confirmed` (somebody stood behind it), `doubted` (refuted, withdrawn, or carrying a refuting verdict) and `settled` (closed).\n  • `queue:true` — what is waiting on a PERSON: promoted, confirmed by somebody, or with an outstanding request. An UNTRIAGED finding is waiting on nobody by that definition, so the queue deliberately does not contain it — triaging one is what PUTS it there.\n\n`tiers` on the answer counts all four whatever you filtered by, so the shape of the pull request is visible from any call. A finding a person's decision holds is marked `held` (which decision, and why), or `held: \"unknown\"` when the decisions log cannot be read.",
    inputSchema: obj({
      pr: { type: "string", description: "Pull request number. Includes findings filed on its branch before it was opened." },
      branch: { type: "string", description: "Instead of `pr`: a branch whose pull request is not open yet." },
      tier: { type: "string", enum: ["unconfirmed", "confirmed", "doubted", "settled"], description: "Only findings at this tier. `unconfirmed` = nobody has weighed in yet." },
      remediation: { type: "string", enum: ["outstanding", "fixed-on-branch", "fixed-on-default", "deferred", "wont-fix"], description: "Only findings whose remediation is this — what HAPPENED about them, as opposed to whether they are true." },
      queue: { type: "boolean", description: "Only what needs a human decision. Excludes the untriaged — use `tier` for those." },
      rerated: { type: "boolean", description: "Only findings whose severity is not the one they were filed at — \"real, but not as bad (or worse) than it looked\". Derived from the revision trail, so it cannot disagree with it." },
      terse: { type: "boolean", description: "DEFAULT TRUE, and what you want for triage: `id`, `tier`, `state`, `severity`, `remediation`, any pending ask, and the first line of the comment. `false` returns everything — the investigation text, the thread, every verdict, outcome and ask — which on 25 findings is ~195k characters and spills to a file. Read one in full with `findings` + `ids: [\"f_…\"]`, `brief: false`." },
      limit: { type: "number", description: "How many to return. The answer says `shown`, `more` and `nextOffset` when it is a page rather than the whole list." },
      offset: { type: "number", description: "Where to start, for the next page." },
    }),
    handler: async (a, c) => (!a.pr && !a.branch) ? { error: "pass `pr`, or `branch` for a branch with no pull request yet" } : shared.sharedFindings(c.universe.path, a.branch ? branchKeyFor(c.universe.path, String(a.branch)) : a.pr, {
      queue: !!a.queue, tier: a.tier as never, remediation: a.remediation as never, rerated: !!a.rerated,
      // TERSE BY DEFAULT for an agent. The web calls the same op and passes nothing,
      // so it keeps the full shape its expanded rows render from.
      terse: a.terse !== false,
      limit: typeof a.limit === "number" ? a.limit : undefined,
      offset: typeof a.offset === "number" ? a.offset : undefined,
    }),
  },
  {
    name: "report_defect",
    description: "Report a defect. ONE verb — you say what you were DOING, and that decides what the record becomes.\n\n"
      + "  • `context: {kind:\"pull_request\", pr:\"270\"}` — found while reviewing that pull request. Becomes a FINDING on it, resolved at or before merge, visible to the team and to their agents. Needs `targetKind`/`targetId` (the one symbol or node) and `comment`.\n"
      + "  • `context: {kind:\"branch\", branch:\"feature/x\"}` — reviewing a branch whose pull request is not open yet (typically your worktree's). Becomes a FINDING on that branch, witnessed at its last commit, and it appears under the pull request once one is opened from the branch. A symbol that exists only in uncommitted edits is refused: commit first.\n"
      + "  • `context: {kind:\"topic\", topic:\"fees\", walk?}` — found while walking a review topic. Becomes a FINDING on the TOPIC (it stays with the topic across re-walks), witnessed at that walkthrough's head — the latest one when `walk` is omitted. A retired topic takes none.\n"
      + "  • `context: {kind:\"drive_by\", rationale:\"noticed while changing X\"}` — spotted during unrelated work. Becomes a BUG, which outlives the branch. Needs `title` and `anchors`.\n\n"
      + "There is no storage parameter and there is no way to pick one. A pull-request finding belongs on the pull request, where the person who wrote the code will see it; whether it also reaches the sidecar depends on whether this machine has one, which is not your decision.\n\n"
      + "To defer a pull-request finding into a bug later, use `defer_finding` — that cross-links the two instead of filing a second, unattributed copy."
      + COMMENT_CONTRACT,
    inputSchema: obj({
      context: {
        type: "object",
        description: "What you were doing. `{kind:\"pull_request\", pr}`, `{kind:\"branch\", branch}`, `{kind:\"topic\", topic, walk?}` or `{kind:\"drive_by\", rationale}`.",
        properties: {
          kind: { type: "string", enum: ["pull_request", "branch", "topic", "drive_by"] },
          pr: { type: "string", description: "Pull request NUMBER, for `pull_request`." },
          branch: { type: "string", description: "Branch name, for `branch`." },
          topic: { type: "string", description: "Topic slug, for `topic`." },
          walk: { type: "string", description: "For `topic`: the walkthrough id it was found in (`topic_walkthrough_get`'s `walk`). Default: the latest." },
          rationale: { type: "string", description: "What you were doing when you noticed it, for `drive_by`." },
        },
        required: ["kind"],
      },
      text: { type: "string", description: "The evidence: what you checked, why the obvious alternative fails, what is still unverified. Not published." },
      comment: { type: "string", description: "REQUIRED on a pull-request finding — the submitter-facing version." },
      severity: { type: "string", enum: ["low", "medium", "high", "critical"] },
      category: { type: "string", description: "Review bucket: Authorization, Logic, Tenant Safety, Performance, Domain Model, Validation, …" },
      targetKind: { type: "string", enum: ["anchor", "node"], description: "Pull-request findings: what the target is." },
      targetId: { type: "string", description: "Pull-request findings: the symbol or node it is about. A `file:line` must be a line of the head; for deleted code name the symbol (`file#Symbol`)." },
      line: { type: "number", description: "1-based line the finding is about." },
      ref: { type: "string", description: "The pull request's head, where the target is resolved and witnessed. It DEFAULTS to the head `pr_packet` last showed you, so no lookup per finding, and the call is refused if that head cannot be found; pass `pr_packet`'s `refs.head` then. A symbol the PR DELETES is filed as a deletion (absent at the head, with the body the base holds), and lands when the deletion reaches the trunk. Code only in your unpushed commits is not the PR's yet: file it with `context: {kind:\"branch\"}`." },
      base: { type: "string", description: "The change's base — `pr_packet`'s `refs.mergeBase` — which a symbol the change deletes is measured from. A pull request's own base is looked up when omitted; a branch is measured from where it left the trunk." },
      title: { type: "string", description: "Drive-by bugs: the one line a triage list is read by." },
      anchors: { type: "array", items: { type: "string" }, description: "Drive-by bugs: the code it is anchored to (`file#Symbol`, `file:line`, or an id)." },
      model: { type: "string", description: "YOUR model id, e.g. \"claude-opus-5\". Recorded so the record says which model raised it. Never guess it." },
      harness: { type: "string", description: "The tool running you, e.g. \"claude-code\". Optional." },
    }, ["context", "text"]),
    mutates: true,
    handler: (a, c) => ops.reportDefect(c.universe.path, a as never),
  },
  {
    name: "comment",
    description: "Say something on a finding, a bug, or a SPEC PROPOSAL — the reviewers' thread. For a finding this lives here rather than on GitHub so that findings about ABSENT code, and about code the branch never touched, can be discussed in place.\n\nOne verb for all of them: pass the id and the record decides. There is no separate tool per entity type, and no `pr` to get wrong — a finding carries its own.\n\nOn a spec or an operation each call opens its OWN thread rather than appending to a running log, because a proposal draws several unrelated objections at once and one log makes them unreadable; reply with `answer_shared_note`. It changes nothing about the spec — suggesting a change still means drafting one, which is what keeps the operative content in the operations a principal ratifies. Comment on an OPERATION rather than the spec when the point is about one amendment: that is where the ratifier reads it.",
    inputSchema: obj({
      id: { type: "string", description: "A finding, bug, spec or operation id — from `findings`, `shared_findings`, `list_bugs`, `standard_queue` or `spec`." },
      body: { type: "string" },
      inReplyTo: { type: "string" },
      model: { type: "string", description: "YOUR model id. Never guess it." },
      harness: { type: "string" },
    }, ["id", "body"]),
    mutates: true,
    handler: (a, c) => ops.commentOn(c.universe.path, a as never),
  },
  {
    name: "corroborate",
    description: "Weigh in on somebody else's finding or bug: is it real? This is the point of several models reviewing — DISAGREEMENT is the signal, so refute plainly when you think it is wrong rather than deferring. Your verdict never replaces anyone else's, only your own earlier one. A rationale is required: a verdict without one is a vote, not a review.\n\nCorroborating something raised by the person you are running as does not count as independent — say so anyway, it is still worth recording, and passing `model` is what makes cross-model agreement measurable at all.",
    inputSchema: obj({
      id: { type: "string", description: "A finding or bug id." },
      verdict: { type: "string", enum: ["confirm", "partial", "refute", "unsure"], description: "`partial` — real, but not as filed: the defect is there and the stated impact or scope is not. Say the part that IS real, in full, in `rationale`; it is the commonest honest answer in triage and it counts as standing behind the finding." },
      anyway: { type: "boolean", description: "Record the verdict even though this checkout does not contain the commit the finding was witnessed at. Only when you have read the RIGHT code by another route — `git show <ref>:<file>`, or the pull request on GitHub. The refusal exists because a triage pass once refuted five findings for being \"not present\" while standing on a branch that predated them." },
      rationale: { type: "string", description: "What you actually checked." },
      model: { type: "string", description: "YOUR model id. Never guess it." },
      harness: { type: "string" },
    }, ["id", "verdict", "rationale"]),
    mutates: true,
    handler: (a, c) => ops.corroborateOn(c.universe.path, a as never),
  },
  {
    name: "request_human",
    description: "Ask a PERSON for something that is not a state change you have already concluded — chiefly `promote` (\"this is real, the team should know\"), or a close you want to flag WITHOUT having reached it yourself.\n\nYou usually do not need this to close something. `close_finding` records the ask for you: if the finding is confirmed, or a person filed it, your close is written as a pending `<state> pending` on the record with your reason attached, and it shows in their queue. That is the same act, in the verb you already reached for — two tools that looked more appropriate is exactly why this one went unused.\n\nAsks: `promote | invalidate | refute | resolve | withdraw`. `withdraw` retires the record with the claim intact — a duplicate.",
    inputSchema: obj({
      id: { type: "string", description: "A finding or bug id." },
      action: { type: "string", enum: ["promote", "invalidate", "refute", "resolve", "withdraw", "reopen"], description: "`withdraw` retires the record with the claim intact — a duplicate. The other four say something about whether it is true." },
      rationale: { type: "string", description: "Why. This is what the human reads to decide." },
    }, ["id", "action", "rationale"]),
    mutates: true,
    handler: (a, c) => ops.requestHuman(c.universe.path, a as never),
  },
  {
    name: "relocate_finding",
    description: "Say where a finding's target went, when its symbol is not in the checkout. FIRST check WHY it is missing: `shared_findings` reports `target.where` as `offTree` (the symbol is on another branch — nothing is wrong, do NOT relocate it), `retained` (gone from the tree, last known location recorded), or `lost`. Only the last two are yours to act on.\n\n`moved` needs the anchor id it moved TO — \"it moved\" is not actionable. `gone` says the code was genuinely removed. You may PROPOSE either, which queues it for a person; you may not apply one, because re-pointing a finding at the wrong symbol is worse than leaving it untriaged.",
    inputSchema: obj({
      id: { type: "string", description: "A finding id. It carries its own pull request." },
      kind: { type: "string", enum: ["moved", "gone"] },
      to: { type: "string", description: "For `moved`: the anchor id it is now." },
      rationale: { type: "string", description: "What you checked — the commit that renamed it, or where the code went." },
    }, ["id", "kind", "rationale"]),
    mutates: true,
    handler: (a, c) => ops.relocateOn(c.universe.path, String(a.id ?? ""), a.kind, String(a.rationale ?? ""), { to: str(a.to) }),
  },
  {
    name: "shared_docs",
    description: "The TEAM's documentation, each doc resolved against the code you have checked out. One sidecar serves every branch: a doc is a set of immutable versions, each recording the anchors it cites with the body hashes it was confirmed against, and the version whose hashes match your checkout is the one you get — no branch tags, no git. Read `citations[].matches` to tell fresh from stale; a version being returned does NOT mean it describes your code.",
    inputSchema: obj({
      nodeId: { type: "string", description: "Only this node (default: all)." },
      terse: { type: "boolean", description: "Titles, summaries and status without the doc BODIES — and `citations`/`citationsMatching` as counts instead of the array. What you want to ask \"does the team already document this?\"; re-read the one you want with `nodeId`." },
      limit: { type: "number", description: "Cap the rows returned. `total` still counts the corpus and the reply says `truncated`." },
    }),
    handler: (a, c) => shared.sharedDocs(c.universe.path, { nodeId: a.nodeId, terse: !!a.terse, limit: a.limit as number | undefined }),
  },
  {
    name: "confirm_shared_doc",
    description: "Record that a shared doc is still true of the code YOU have checked out. This is what lets one version be valid on several branches at once: it adds your body hashes to the version's accepted set rather than writing a new version. Use it when you have read the doc against the code and it holds; write a new version instead when it does not.",
    inputSchema: obj({ nodeId: { type: "string" }, versionId: { type: "string", description: "Defaults to the version that resolves here." } }, ["nodeId"]),
    mutates: true,
    handler: (a, c) => shared.confirmSharedDoc(c.universe.path, a.nodeId, a.versionId),
  },
  {
    name: "finding_backlog",
    description: "Every open finding, sorted by what the CODE says about it — the queue for findings that were real but never disposed of.\n\nThe pile this answers: a finding neither severe enough to hold a pull request nor worth promoting to a bug had nowhere to go, so it stayed open on a pull request that merged and nothing looked at it again. Measured across two universes: 97 of them, 46 still exactly true of the trunk.\n\nJudged against the DEFAULT BRANCH — a finding not yet landed against its change's current head — never your working tree. Eight buckets, each with a different next action:\n\n- `live` — the witnessed code is on the default branch UNCHANGED, so the claim is still true and nobody has disposed of it. The real backlog.\n- `moved` — the code changed where it is judged; re-validate before believing either way.\n- `unjudgeable` — no witness, or one this build cannot compare, so no drift question can be asked. Repair with `rewitness_finding`; this is the bucket that is never fixed if you leave it.\n- `unfetched` — the change this finding is about is not in this clone, so nothing here can judge it. An absence of evidence, NOT drift: the repair is to fetch the change's head, and `rewitness_finding` would refuse one that already has a witness. Listed, NOT in `attention`.\n- `due` — carried, and the release date has passed.\n- `woken` — carried, and the exact code the deferral was about changed where it is judged.\n- `inReview` — not landed, and its change still holds what it witnessed: ordinary review, owed on its PR or branch. NOT in `attention`.\n- `sleeping` — carried, still asleep. NOT debt, and deliberately not in `attention`.\n\nCarrying a finding is a person's act and there is deliberately no tool for it here. What you can do: investigate the live and unjudgeable buckets, then report what you found through the ordinary finding verbs.",
    inputSchema: obj({ asOf: { type: "string", description: "ISO date to judge carries against. Defaults to today." } }, []),
    // Builds and caches a snapshot when one is missing: a write, so under the lock (R27).
    mutates: true,
    handler: (a, c) => shared.findingBacklog(c.universe.path, { asOf: a.asOf }),
  },
  {
    name: "rewitness_finding",
    description: "Attach a witness to a finding that was filed without one — the one repair here an agent may make on its own.\n\nA finding with no witness cannot be judged against code by anything: it cannot be re-checked when a branch lands, it cannot be shown as live or fixed, and it can never leave `finding_backlog`'s `unjudgeable` bucket. That was 19% of the measured backlog. It is evidence-gathering rather than a disposition, which is why it is not gated on a person.\n\nIt hashes the anchor AS IT IS NOW, so the witness testifies from now on and NOT about the code when the finding was filed — the record says so, and you should read the finding against the code before attaching one, because a witness on a finding whose subject has since moved silently makes a stale claim look current.\n\nRefused when the finding already has a witness: replacing one would re-baseline every drift answer that depends on it.",
    inputSchema: obj({
      id: { type: "string", description: "The finding id — it carries its own pull request." },
      anchorId: { type: "string", description: "Which anchor witnesses it. Defaults to the finding's own anchor target." },
    }, ["id"]),
    mutates: true,
    handler: (a, c) => ops.rewitnessOn(c.universe.path, a.id, { anchorId: a.anchorId }),
  },
  {
    name: "shared_triage",
    description: "What the TEAM says a symbol is worth — everyone's stakes, with the receipt for each. Read it before you triage: somebody may already have decided this is business-critical, and the ordinary triage surfaces show you only the effective value, not who set it or why.\n\nEach field carries its own receipt, because a mark whose importance is a person's and whose complexity is an agent's has no single author. `escalatedByAgent` means an agent raised it above the human baseline, which is shown beside it — that is a proposal awaiting confirmation, not a decision.\n\nOmit both arguments for the whole universe.",
    inputSchema: obj({
      targetKind: { type: "string", enum: ["node", "anchor"], description: "Optional filter." },
      targetId: { type: "string", description: "Optional: one anchor or node id." },
    }, []),
    handler: (a, c) => shared.sharedTriage(c.universe.path, a.targetKind, a.targetId),
  },
  {
    name: "shared_notes",
    description: "What the TEAM knows about a symbol — everyone's notes, questions and pointers on it, not just this store's. Read it before investigating: somebody may already have worked out why the obvious answer here is wrong, and that knowledge cost them real reading time. Answers to a question are listed with it.",
    inputSchema: obj({ targetId: { type: "string", description: "The anchor, node, spec or operation id." } }, ["targetId"]),
    handler: (a, c) => shared.sharedNotes(c.universe.path, a.targetId),
  },
  {
    name: "answer_shared_note",
    description: "Answer somebody's open question about a symbol. You may ANSWER; you may not mark it settled — that is a person's act, same as closing a finding. Say what you found and let them close it.",
    inputSchema: obj({ targetId: { type: "string" }, id: { type: "string" }, body: { type: "string" } }, ["targetId", "id", "body"]),
    mutates: true,
    handler: (a, c) => shared.answerSharedNote(c.universe.path, a.targetId, a.id, a.body),
  },
  {
    name: "inbound_replies",
    description: "What the pull request's SUBMITTER said back about findings this team published. Read-only and one-directional: the reviewers' discussion lives on the sidecar (GitHub cannot host a conversation about code the branch never touched, or about an ABSENCE), but the person who has to fix it answers on the pull request and that answer exists nowhere else. Read it before acting on a finding — they may have already explained why it is not a defect.",
    inputSchema: obj({ pr: { type: "string" } }, ["pr"]),
    handler: (a, c) => shared.inboundReplies(c.universe.path, a.pr),
  },
  {
    name: "record_published",
    description: "Record WHERE a finding landed on the pull request, after you posted it there. `inbound_replies` reads nothing else — a finding with no record here is one whose replies nobody will ever be shown, however loudly the submitter answers. `key` is the review comment's numeric id (the `id` field of the GitHub API's comment object, not the node id), which is what ties the thread back to this finding.",
    inputSchema: obj({
      id: { type: "string", description: "A finding id. It carries its own pull request." },
      key: { type: "string", description: "The review comment's numeric id on GitHub." },
      url: { type: "string", description: "Its permalink, for people reading the finding." },
    }, ["id"]),
    mutates: true,
    handler: (a, c) => ops.recordPublishedOn(c.universe.path, String(a.id ?? ""), { key: a.key, url: a.url }),
  },
  {
    name: "share_doc",
    description: "Publish ONE doc version to the sidecar — the doc you just wrote, rather than the whole store. The CLI's `codemap publish-docs` is the bulk backfill for a store that predates its sidecar; this is the ordinary act. The version is immutable and records the commit and branch it was written on, so a later reader can tell whether it describes their checkout.",
    inputSchema: obj({ version: { type: "object", description: "The doc version: `nodeId`, `type`, `title`, `summary`, `body`, `citations`." } }, ["version"]),
    mutates: true,
    handler: (a, c) => shared.shareDoc(c.universe.path, a.version),
  },
  // --- the standard -----------------------------------------------------------
  //
  // The reads are named individually, per the note above this table — except the six
  // QUEUES, which are collapsed behind `standard_queue`. That is not the tidy-up the note
  // warns against: an agent finds the queues through `standard_status`, whose RESULT names
  // them, and a result always reaches the caller where a deferred description may not. The
  // steering is not carried by those six names, so collapsing them costs nothing.
  {
    name: "standard_status",
    description: "The state of the standard — the binding business rules — and every queue over it. START HERE for anything about requirements. Reports how much of the standard is `conformant` / `gap` / `debt` / `unknown`, plus `regressed` (met once, no longer known to be). `unknown` means nobody has checked, and is never the same as fine. `settledWithoutAdjudication` counts business questions that got answered by somebody changing code — read that queue if it is nonzero.\n\nEVERY read on this surface carries `scope` when the answer is NOT authoritative, and omits it otherwise. `blocked` means the shared log refuses to be read as settled — a fork, a duplicate id, a broken chain — and `diagnostic` names the evidence to repair. `stale` means the rows are behind a log that is otherwise fine. The rows still come back either way, because a reader who can see what the team wrote is better placed to fix it than one staring at an empty page; what the marker forbids is presenting the answer as settled.",
    inputSchema: obj({}),
    handler: (_a, c) => ops.standardStatus(c.universe.path),
  },
  {
    name: "standard_queue",
    description: "Open one of the queues `standard_status` counts. `pending_specs` — proposals awaiting a principal, with how many operations each carries, whether any is irreversible, and how many arrive already `silenced` by a gap. `awaiting_adjudication` — discrepancies nobody has decided; this is deliberately NOT a fix queue. `actionable` — problems already decided, i.e. work that is owed. `settled_without_adjudication` — the andon signal. `promotable_audits` — branch findings whose evidence still holds on the default branch. `acknowledgements_due` — silencers past their revalidate-by date.\n\nEach answers under its own key (`specs`, `problems`, `audits`, `acknowledgements`), plus `scope` when the answer is not authoritative — see `standard_status`.",
    inputSchema: obj({
      queue: {
        type: "string",
        enum: ["pending_specs", "awaiting_adjudication", "actionable", "settled_without_adjudication", "promotable_audits", "acknowledgements_due"],
      },
    }, ["queue"]),
    handler: (a, c) => {
      const p = c.universe.path;
      switch (a.queue) {
        case "pending_specs": return ops.pendingSpecs(p);
        case "awaiting_adjudication": return ops.awaitingAdjudication(p);
        case "actionable": return ops.actionableProblems(p);
        case "settled_without_adjudication": return ops.settledWithoutAdjudication(p);
        case "promotable_audits": return ops.promotableAudits(p);
        case "acknowledgements_due": return ops.dueForRevalidation(p);
        // Unreachable while the enum above is enforced, and named rather than defaulted so
        // that ADDING a queue and forgetting the case is an error instead of silently
        // serving a different queue. That list-drifts-from-the-handlers shape has bitten
        // this file twice before; see the note on `mutates`.
        default: return Promise.resolve({ error: `unknown queue "${String(a.queue)}"` });
      }
    },
  },
  {
    name: "requirements",
    description: "The standard itself: the binding rules, filed taxonomically. A requirement is UPSTREAM of the code — the code exists to satisfy it — so it never goes `stale` when code drifts, and there is no edit path on it. Filter by `section` or `status`. To see where the sections are, call `requirement_sections`. Answers under `requirements`, plus `scope` when the answer is not authoritative — see `standard_status`.",
    inputSchema: obj({
      section: { type: "string", description: "Filter to one section path, e.g. \"Credit/Limits\"." },
      status: { type: "string", enum: ["ratified", "retired"] },
    }),
    handler: (a, c) => ops.listRequirements(c.universe.path, a),
  },
  {
    name: "requirement",
    description: "One rule, with the whole history of operations that introduced and amended it, and `recheckDue` when the code it cites has moved since it was ratified. `audits` is the CODEBASE's record; branch work is beside it under `provisionalAudits` — this machine's and the team's — because an audit history that mixes the two is how a branch observation gets taken for the state of the code.",
    inputSchema: obj({ id: { type: "string" } }, ["id"]),
    handler: (a, c) => ops.getRequirement(c.universe.path, a),
  },
  {
    name: "requirement_sections",
    description: "The standard's taxonomy — the section index a reader opens before any individual rule, with a count per section. These are the STANDARD's sections, not the shape of whatever spec introduced a rule; they are different axes. Answers under `sections`, plus `scope` when the answer is not authoritative — see `standard_status`.",
    inputSchema: obj({}),
    handler: (_a, c) => ops.requirementSections(c.universe.path),
  },
  {
    name: "conformance",
    description: "Per-requirement classification: `conformant` (checked, and it holds) / `gap` (no code that should conform exists yet — roadmap, not a defect) / `debt` (conforming code should exist and does not) / `unknown` (nobody has checked). `conformant` is reachable only through an audit that touched code, so nothing about merging or time passing ever produces it. A PROVISIONAL audit never moves this — it is an observation of somebody's branch — unless you ask for `about: \"branch\"`, which is the reviewer's read and feeds no queue. Answers under `conformance`, plus `scope` when the answer is not authoritative — see `standard_status`.",
    inputSchema: obj({
      asOf: { type: "string", description: "ISO timestamp — classify as of then rather than now." },
      about: {
        type: "string", enum: ["codebase", "branch"],
        description: "`codebase` (default) is the team's standard: provisional evidence is excluded, so the answer means the same on every machine. `branch` is the reviewer's question — does the code checked out HERE conform — and is the only read that counts branch findings, this machine's and the team's alike.",
      },
    }),
    handler: (a, c) => ops.conformance(c.universe.path, {
      ...(a.asOf ? { asOf: String(a.asOf) } : {}),
      ...(a.about === "branch" ? { about: "branch" as const } : {}),
    }),
  },
  {
    name: "spec",
    description: "A proposal against the standard, rendered per operation as what the rule says now and what it would say — plus `adoptable`, which is false when any operation's context has moved since it was written. Read `watchedBy` too: it is what is currently watching the rule an operation moves, and a ratified amendment means code that was conformant may not be any more — the person deciding is the one who cannot otherwise see how much is pointed at the rule they are about to change. Read `silencedBy` before adopting: a gap acknowledgement raised against an operation binds the moment the spec is ratified, so the rule arrives classified `gap` rather than `unknown`. Approving the rule is not approving that classification.",
    inputSchema: obj({ specId: { type: "string" } }, ["specId"]),
    handler: (a, c) => ops.getSpec(c.universe.path, a),
  },
  {
    name: "audits",
    description: "Every audit recorded against one requirement, OLDEST first — the LAST row is the current word on the rule, which is the one `conformance` reads. Each is marked `superseded` when the code it examined has moved. A superseded audit is not wrong — it was true of what it read — it just no longer speaks about what is there now. Answers under `audits`, plus `scope` when the answer is not authoritative — see `standard_status`.",
    inputSchema: obj({ requirementId: { type: "string" } }, ["requirementId"]),
    handler: (a, c) => ops.auditsFor(c.universe.path, a),
  },
  {
    name: "provisional_audits",
    description: "Branch findings — audits taken off the default branch, or on a dirty tree. Pass `commit` to ask the question a REVIEWER asks: what does codemap know about the code in front of me? Without one you get every provisional finding this store can see.\n\nThese are NOT the state of the codebase and can never become it: a provisional audit is not folded, so no clone has a row for it and `conformance` cannot count it. What they are is the branch author's work, made visible to whoever reviews the branch — including a teammate, whose findings travel as documents filed under the commit they were taken at. A finding whose code survives to the default branch is offered by `standard_queue` → `promotable_audits`, on the witnesses rather than on the merge.\n\nAn audit taken on a DIRTY tree never travels: its witnesses came off the filesystem while `commit` names an unchanged HEAD, so filing it under that commit would attribute uncommitted work to a commit that does not contain it. Answers under `audits`, plus `scope` when the answer is not authoritative — see `standard_status`.",
    inputSchema: obj({ commit: { type: "string", description: "The commit the findings were taken at. Omit for all of them." } }),
    handler: (a, c) => ops.provisionalAudits(c.universe.path, { commit: a.commit ? String(a.commit) : undefined }),
  },
  {
    name: "criteria",
    description: "The acceptance criteria on one rule: what discharges it, what would REFUTE it (`falsifier`), how it gets discharged (`evidenceKind`), and the detector pointers that assert it (`detectors`).\n\nThree derived fields carry the warning COD-18 attaches to this relation. `assertionMoved` — the check's own code has changed since ratification, so the DETECTOR moved, which is a different and stronger signal than the rule's subject moving. `vacuity` — whether anybody has established the check CAN fail (`unchecked` by default, and it must never be read as `demonstrated`); it reverts to `unchecked` when the assertion moves, because whatever was established was established about code that is no longer there. `unasserted` — no check at all.\n\nWhy it matters: citing an assertion makes a claim STRONGER — it converts \"nobody edited the cited code\" into \"green as of the last build\". Over a check that cannot fail, that is manufactured confidence with a mechanism attached.",
    inputSchema: obj({ requirementId: { type: "string" } }, ["requirementId"]),
    handler: (a, c) => ops.criteriaSummary(c.universe.path, a),
  },
  {
    name: "weak_assertions",
    description: "The criteria nobody can currently lean on, in five buckets kept apart because the remedy differs. `unchecked` — has a check, nobody has tried to break it. `vacuous` — somebody tried and it cannot fail. `wrongLayer` — it fails, but somewhere that cannot observe the violation (a Validate-only test on a handler bug is green paint). `unasserted` — no check at all, which is a rule waiting for one rather than a defect. `moved` — the assertion's code changed, so every verdict about it is about code that is gone. Carries `scope` when the answer is not authoritative — see `standard_status`.",
    inputSchema: obj({}),
    handler: (_a, c) => ops.weakAssertions(c.universe.path),
  },
  {
    name: "scrub_plan",
    description: "What to look at because it has NOT been looked at lately — the complement to `audit_queue`, and neither is optional. Differential audit is cheap precisely because change drives it, so a rule whose pointers never move is never audited; that turns *never fires → false calm* from an accident into a structural property. Differential covers what moved; the scrub covers what did not, which is also where a quietly wrong rule has had the most time to matter.\n\nA COVERING audit is what resets a deadline — `scrub` or `baseline`, or a `differential` one whose evidence is proven against the default branch. Branch work resets nothing, and an `ad-hoc` audit resets nothing because nobody asked what it would look at. `due` is ordered least-recently-covered first, never by what moved — coverage is the property being guaranteed. `neverScrubbed` is the sharpest bucket and is where seeding lands everything. `perDay` is the BUDGET: rules per day to cover the population every `coverageDays`, so the cost is visible before it is incurred.\n\n`policy: null` is a FINDING, not a default. Without a stated period this is \"whenever somebody remembers\", which is the thing the scrub exists to replace — set one with `set_scrub_policy`.\n\n`pathologies` are firing rates that say a pointer is not doing the job it looks like it does: `never-fires` (false calm — it looks like coverage and is not) and `always-fires` (cry-wolf — a pointer that goes off on every commit gets ignored, and then so does the rule behind it). Neither is reported below `minObservations`, because a rate from one look is not a rate.",
    inputSchema: obj({ asOf: { type: "string", description: "ISO timestamp — plan as of then rather than now." } }),
    handler: (a, c) => ops.scrubPlan(c.universe.path, a),
  },
  {
    name: "baseline_plan",
    description: "Every rule in force at once, with when it was last covered and how much is watching it — the sweep you run before a high-risk feature ships or a large refactor lands. Not a queue and not scheduled: it is expensive on purpose, so it is asked for. Record each pass with `record_audit` under `trigger: \"baseline\"`, which resets every coverage deadline it touches.",
    inputSchema: obj({}),
    handler: (_a, c) => ops.baselinePlan(c.universe.path),
  },
  {
    name: "scrubs",
    description: "Every COVERING audit of one rule, oldest first. This is the history a firing rate is derived from — one scrub says nothing about whether a pointer never fires or always does; a sequence says both.",
    inputSchema: obj({ requirementId: { type: "string" } }, ["requirementId"]),
    handler: (a, c) => ops.scrubsFor(c.universe.path, a),
  },
  {
    name: "population",
    description: "What a rule RANGES OVER — a hash-pinned lint, with the members it examined.\n\nThree states and they are three different answers. `pinned` — a lint enumerated the population; `counts` gives conforms / violates / **undecidable** (its own number: folding it into conforms is unknown reading as conformant one level down, folding it into violates is the false-positive shape). `not-expressible` — no lint can express this, with the reason; some rules genuinely have none, and a population spanning two repos is not one lint. `absent` — nobody has pinned one, and that must not read as anything else: it is where \"no code should conform to this yet\" still means \"I looked and did not find any\".\n\n`pinBroken` means the LINT ITSELF was edited since it was pinned. That is the pathology a scrub cannot reach — fired, then edited, then quiet — and it is why the pin exists.",
    inputSchema: obj({ requirementId: { type: "string" } }, ["requirementId"]),
    handler: (a, c) => ops.populationFor(c.universe.path, a),
  },
  {
    name: "broken_pins",
    description: "Every pinned population whose lint has been edited or has left the tree since it was pinned. A broken pin is not an accusation — it says nobody has looked at the edit, on the one artifact the gap/debt classification rests on.",
    inputSchema: obj({}),
    handler: (_a, c) => ops.brokenPins(c.universe.path),
  },
  {
    name: "pointers",
    description: "What is watching a rule — WHERE an auditor goes to decide whether it still holds.\n\nDistinct from the acceptance criterion beside it: the criterion says WHAT would discharge the rule and HOW it would be refuted, a pointer says the ADDRESS. `moved` means the watched code has changed since the baseline — the pointer is FIRING, which raises the rule in the queue and never touches its conformance.\n\n`rank` is the abstraction ladder, derived rather than declared. `check` (a test or lint) covers a whole population and survives any single site changing; `pattern` (a doc) covers everything the pattern governs and survives refactors within it; `symbol` (one anchor) is the LAST RESORT — it covers one symbol and a rename mints a new id, so it goes quiet exactly when the code it governs is edited.",
    inputSchema: obj({ requirementId: { type: "string" } }, ["requirementId"]),
    handler: (a, c) => ops.pointersFor(c.universe.path, a),
  },
  {
    name: "rests_on",
    description: "What a rule rests on, and what rests on IT. When a rule's falsifier fires, `restedOnBy` is what goes to the owner with it: each of those rules was ratified on the assumption the lapsed one held. Links are set by `add_requirement` / `amend_standing` (`restsOnRules`).",
    inputSchema: obj({ requirementId: { type: "string" } }, ["requirementId"]),
    handler: (a, c) => ops.restsOn(c.universe.path, a),
  },
  {
    name: "generate_rules",
    description: "Write this universe's in-force rules as `docs/rules/` markdown — what `codemap rules` does, for a session that has no CLI. The files are a GENERATED reading surface, never an authority: change a rule with a spec. Use it where a repository is cut over (git ignores `docs/rules/`) and the directory is missing, e.g. a fresh worktree: pass `out` as that worktree's `docs/rules/`, since the worktree has no store of its own. Never writes into a directory git tracks (a repository that is not cut over keeps its hand-written rules). Writes and warns where the standard is blocked or stale — say so rather than treat the rules as settled.",
    inputSchema: obj({
      out: { type: "string", description: "ABSOLUTE path to write into instead of this universe's own `docs/rules/` — e.g. a worktree's." },
    }),
    handler: async (a, c) => {
      if (a.out && !isAbsolute(String(a.out))) return { error: "`out` must be an absolute path: a relative one would resolve against the MCP server's directory, not yours" };
      return ops.writeRulesProjection(c.universe.path, a.out ? { out: String(a.out) } : {});
    },
  },
  {
    name: "audit_queue",
    description: "What to audit next, ordered by what actually MOVED. This is the payoff of the whole relation: without it, re-checking the standard is a sweep of every rule against the whole tree, which is the cost that makes an auditor agent unaffordable and its output noise.\n\n`firing` — rules whose watched address changed, each with the pointers that fired, so the audit starts from an assembled backtrace rather than from a rule and a codebase. `unwatched` — rules with NO pointer, which matters just as much: a rule with nothing watching it can never rise, so its silence must not read as calm. It is the requirement-side twin of `unknown`. `broken` — pointers whose address no longer resolves; those fire never, which also reads as coverage.\n\nA firing pointer is a PRIOR, never a verdict. Even a failing test proves only that the invariant broke; whether the RULE broke depends on whether the check faithfully encodes it, so `conformant` still needs a code-backed audit.",
    inputSchema: obj({}),
    handler: (_a, c) => ops.auditQueue(c.universe.path),
  },
  {
    name: "acknowledgements",
    description: "The silencers: records saying the rule stands, we know it is not met, do not raise it. `basis` is `gap` (nothing that should conform exists yet) or `debt` (it should and does not). One record kind for both, so there is exactly one thing to count when asking how much of the standard is currently silenced. Answers under `acknowledgements`, plus `scope` when the answer is not authoritative — see `standard_status`.",
    inputSchema: obj({
      requirementId: { type: "string" },
      state: { type: "string", enum: ["active", "released"] },
      asOf: { type: "string" },
    }),
    handler: (a, c) => ops.listAcknowledgements(c.universe.path, a),
  },
  {
    name: "problems",
    description: "Discrepancies between the standard and the code. Each carries the audit that established it and, once decided, its disposition. Closure is DERIVED from the named move actually happening, so a problem that has been adjudicated is not thereby closed. Answers under `problems`, plus `scope` when the answer is not authoritative — see `standard_status`.",
    inputSchema: obj({ requirementId: { type: "string" } }),
    handler: (a, c) => ops.listProblems(c.universe.path, a),
  },
  {
    name: "draft_spec",
    description: "Open a proposal against the standard. A spec is the only way the standard ever changes — a ratified rule has no edit path — so this is where a disagreement between code and rule goes when the rule is what should move. Add operations with `add_operation`, then a principal ratifies. The narrative is a reading aid and is never the thing signed.",
    inputSchema: obj({
      title: { type: "string" },
      narrative: { type: "string", description: "Background and argument. Explicitly NON-OPERATIVE: nothing here changes the standard." },
      model: { type: "string", description: "YOUR model id, e.g. \"claude-opus-5\". Never guess it." },
      harness: { type: "string" },
    }, ["title"]),
    mutates: true,
    handler: (a, c) => ops.draftSpec(c.universe.path, a as never),
  },
  {
    name: "add_operation",
    description: "Add one operation to a draft spec: `add_requirement`, `amend_statement`, `retire_requirement`, `add_criterion`, `move_section`, or `amend_standing` (a rule's level, interim, authority, lapsesWhen and restsOnRules, stated whole). A requirement CITES NOTHING — a rule is upstream of code, so where the code is goes in a `declare_pointer`, which names one universe and carries its own baseline. Operations are the operative content — the before/after a reviewer reads is rendered FROM them. Amending replaces one statement rather than reprinting a section, so nothing unnamed by an operation is ever touched. `rationale` and `reversibility` are per operation, not per spec, so there is no free-floating prose to drift from what lands.",
    inputSchema: obj({
      specId: { type: "string" },
      kind: { type: "string", enum: [...OPERATION_KINDS] },
      rationale: { type: "string", description: "What provoked this operation." },
      reversibility: { type: "string", enum: ["reversible", "irreversible", "unknown"], description: "Whether SATISFYING this can be undone. Declared before ratification because it changes the decision, and because it makes the rule harder to amend later." },
      requirementId: { type: "string", description: "The rule being amended or retired." },
      title: { type: "string", description: "New requirements: the name a queue row is read by." },
      section: { type: "string", description: "New requirements: where it files in the standard, e.g. \"Settlement/Float\"." },
      statement: { type: "string", description: "The rule itself." },
      provenance: { type: "string", description: "Where the rule comes from — a contract term, an IATA standard, a credit policy, a customer demand, our own past choice." },
      evidence: { type: "string", description: "For an amendment: what shows the base state you wrote this against." },
      criterion: { type: "string", description: "`add_criterion`: what must be true, concretely and verifiably." },
      falsifier: { type: "string", description: "`add_criterion`, REQUIRED: the observation that would show the criterion is NOT met. The part authors skip and the part that does the work — if you cannot write what would refute it, it is prose rather than a criterion, and finding that out now is the whole point of writing it at drafting time." },
      evidenceKind: { type: "string", enum: [...EVIDENCE_KINDS], description: "`add_criterion`: how it gets discharged. A closed list. An invariant — anything phrased always/never/every, and \"writes zero rows\" counts — wants `lint-test`, because a green suite at merge does not prove nobody reintroduces the thing next quarter. `attestation` is the last resort and weak by construction: reaching for it for anything that can be rendered, captured or run is skipping the evidence rather than choosing a type." },
      fromSection: { type: "string", description: "`move_section`: the section path to move, WITH its subtree — moving \"Credit\" takes \"Credit/Limits\" with it. Sections are derived from the rules filed in them, so this must be a path something files under." },
      toSection: { type: "string", description: "`move_section`: where it lands. Renaming and re-parenting are one act on a path tree. A destination an untouched rule already occupies is refused: that merges two headings, and the index is how a reader finds the rule governing an area. Fixing a case split (\"credit\" -> \"Credit\") IS a legal move." },
      level: { type: "integer", enum: [1, 2, 3, 4], description: "`add_requirement` / `amend_standing`: the rule's solidity level — 1 natural law, 2 law or regulation, 3 industry or vendor rule, 4 business rule. Levels 5-8 are never stored. A level needs `authority` and `lapsesWhen`; `amend_standing` requires one." },
      interim: { type: "boolean", description: "`add_requirement` / `amend_standing`: true for a provisional rule — in force, and expected to lose ground when `lapsesWhen` fires. Absent is firm, so an `amend_standing` without it makes the rule firm." },
      authority: { type: "string", description: "`add_requirement` / `amend_standing`: the citation for levels 1-3, or who holds the rule for level 4." },
      lapsesWhen: { type: "string", description: "`add_requirement` / `amend_standing`: the rule falsifier — what would make it stop applying. Not `falsifier`, which is a criterion's." },
      restsOnRules: { type: "array", items: { type: "string" }, description: "`add_requirement` / `amend_standing`: requirement ids of the rules this one rests on — so when one of them lapses, `rests_on` finds what goes with it. A rule another `add_requirement` in this same spec creates has no id yet: name that operation's id and it is stored as the rule's. Retired rules may be named. `amend_standing` states the whole standing: omit it and the links go." },
      targetOperationId: { type: "string", description: "`add_criterion` attaching to a rule THIS SAME SPEC creates: the `add_requirement` operation, since the rule has no id until ratification. Use instead of `requirementId`." },
      model: { type: "string", description: "YOUR model id. Never guess it." },
      harness: { type: "string" },
    }, ["specId", "kind", "rationale", "reversibility"]),
    mutates: true,
    handler: (a, c) => ops.addOperation(c.universe.path, a as never),
  },
  {
    name: "revise_spec",
    description: "Correct a DRAFT proposal's title or narrative — your own mistake, fixed where the ratifier reads it. Open to any actor: correcting a proposal is authoring it, and the asymmetry is in adoption, not authorship.\n\nRefused once the spec is ratified. Immutability attaches when a claim becomes binding — a draft binds nothing, a ratified spec is the act that produced a rule — so after adoption the path is a new spec amending it.\n\nIt MUTATES the text rather than appending a correction, because the whole trade this surface makes is that a principal reads one current text instead of 5,000 lines; a correction chain they have to reassemble is that trade failing at its last step. Nothing is lost — the prior wording is kept underneath in `revisions`. Do NOT put a correction in a `comment`: the narrative is what renders, so the ratifier reads the wrong framing first and the retraction second.",
    inputSchema: obj({
      specId: { type: "string" },
      title: { type: "string", description: "Leave out to keep the current one." },
      narrative: { type: "string", description: "Background and argument. Explicitly NON-OPERATIVE. Pass an empty string to remove it." },
      reason: { type: "string", description: "Why you are correcting it. Goes on the revision, NOT into the text — write the corrected title and narrative as if they had always said this." },
      model: { type: "string", description: "YOUR model id. Never guess it." },
      harness: { type: "string" },
    }, ["specId"]),
    mutates: true,
    handler: (a, c) => ops.reviseSpec(c.universe.path, a as never),
  },
  {
    name: "revise_operation",
    description: "Correct one operation on a DRAFT spec. Every field you leave out keeps its current value, and the whole payload is re-validated exactly as `add_operation` validates it — so a revision can never produce an operation the authoring path would have refused.\n\n`kind` cannot be revised: a different kind is a different operation, checked against fields this one was never written with. Use `remove_operation` and add the one you meant.\n\nRefused once the spec is ratified, and refused while somebody ELSE's pending acknowledgement or comment hangs off the operation — they approved or argued about THIS text, and changing it under them leaves a record about something nobody can read.\n\nPut WHY you are correcting it in `reason`, never in `rationale`. Revision mutates, so the fields you send are what the ratifier reads and what survives adoption: `rationale` has to stand years later as the justification for the rule, and it cannot do that if it opens by discussing a draft nobody can see any more. Write every field as if it had always said this.",
    inputSchema: obj({
      operationId: { type: "string" },
      rationale: { type: "string" },
      reversibility: { type: "string", enum: ["reversible", "irreversible", "unknown"] },
      requirementId: { type: "string" },
      title: { type: "string" },
      section: { type: "string" },
      statement: { type: "string" },
      provenance: { type: "string" },
      evidence: { type: "string" },
      criterion: { type: "string" },
      falsifier: { type: "string" },
      evidenceKind: { type: "string", enum: [...EVIDENCE_KINDS] },
      targetOperationId: { type: "string" },
      fromSection: { type: "string" },
      toSection: { type: "string" },
      level: { type: "integer", enum: [1, 2, 3, 4] },
      interim: { type: "boolean", description: "false makes it firm." },
      authority: { type: "string" },
      lapsesWhen: { type: "string" },
      restsOnRules: { type: "array", items: { type: "string" }, description: "Replaces the list; [] removes every link." },
      reason: { type: "string", description: "Why you are correcting it. Goes on the revision, where a reader looking for the draft's history will find it — NOT into `rationale`." },
      model: { type: "string", description: "YOUR model id. Never guess it." },
      harness: { type: "string" },
    }, ["operationId"]),
    mutates: true,
    handler: (a, c) => ops.reviseOperation(c.universe.path, a as never),
  },
  {
    name: "remove_operation",
    description: "Pull an operation out of a DRAFT spec — the one you now believe is wrong, before a principal is asked to adopt it.\n\nThis is the verb whose absence made the asymmetry run backwards: `acknowledge_gap` lets you ADD a silencer constraining what a ratifier approves, and nothing let you REMOVE an operation you had come to believe was wrong.\n\nIt is a tombstone, not a delete: the operation stops applying, stops counting and stops rendering among the live ones, and stays readable as history with your reason on it. Refused once the spec is ratified; refused while somebody else's pending acknowledgement or comment hangs off it; and refused while another operation in the same draft names it as a criterion's target, which would leave that criterion with no rule.",
    inputSchema: obj({
      operationId: { type: "string" },
      reason: { type: "string", description: "Why. The ratifier is reading a proposal that changed shape." },
      model: { type: "string", description: "YOUR model id. Never guess it." },
      harness: { type: "string" },
    }, ["operationId", "reason"]),
    mutates: true,
    handler: (a, c) => ops.removeOperation(c.universe.path, a as never),
  },
  {
    name: "withdraw_spec",
    description: "Take a spec back. A DRAFT may always be withdrawn — nothing applied, and it is what ends a pre-approved gap's life along with the proposal it was attached to. An AGENT may withdraw its own principal's draft, and only that: nothing applied, so nothing is unbound, and taking back your own unratified proposal is authorship. It is refused while somebody else's pending gap or comment hangs off it, because withdrawing would leave their record with no proposal to be about.\n\nWithdrawing a RATIFIED spec TOMBSTONES what it introduced: its rules go to `retired`, which is the same end state a compensating `retire_requirement` reaches. Nothing is deleted, so nothing has to be counted first — an audit, pointer or population on one of those rules keeps resolving, and the rule simply stops binding (every queue filters on `ratified`). It is not a delete of the spec either: the row and its ratification stay, because removing a ratified act destroys the audit trail of the thing most worth auditing.\n\nThe one refusal left is the operation KIND. A spec that amended, retired or re-filed something that already existed cannot be withdrawn at all, however little touches it: putting the old statement back would need the witnesses taken when it was adopted, which the amendment re-baselined away, so the restored text would be witnessed against today's code as though the amendment never happened. That case is REPEAL — a new spec whose operations reverse this one's, which restores the text as its own witnessed act.",
    inputSchema: obj({
      specId: { type: "string" },
      reason: { type: "string", description: "Why. It stays on the record as the act it is." },
      model: { type: "string", description: "YOUR model id. Never guess it." },
      harness: { type: "string" },
    }, ["specId", "reason"]),
    mutates: true,
    handler: (a, c) => ops.withdrawSpec(c.universe.path, a as never),
  },
  {
    name: "set_scrub_policy",
    description: "State the rate and coverage period: every rule in force is looked at at least every `coverageDays`. Open to any actor — a schedule silences nothing, and the failure mode is a policy nobody set, so making this hard would gate in the wrong direction.\n\nThe shape is an array's scrub, deliberately: some share of the population per period, so everything is covered every T. Stating the period and knowing the population size is what derives the daily budget — and an unbudgeted schedule is an intention rather than a schedule.",
    inputSchema: obj({
      coverageDays: { type: "number", description: "T: the period within which every rule in force is looked at." },
      minObservations: { type: "number", description: "How many observations a pointer needs before its firing RATE is reported as a pathology. At least 2, default 3 — a rate from one look is not a rate, and reporting one would make the scrub commit the error it exists to catch." },
      model: { type: "string", description: "YOUR model id. Never guess it." },
      harness: { type: "string" },
    }, ["coverageDays"]),
    mutates: true,
    handler: (a, c) => ops.setScrubPolicy(c.universe.path, a as never),
  },
  {
    name: "pin_population",
    description: "Pin what a rule ranges over: the lint's anchors, plus the MEMBERS it examined.\n\nMembers, not a verdict — pass/fail carries no arity, so a green lint cannot say whether the population is empty (which decides gap versus debt) or whether a gap is one null check or the whole system. Each member is `{id, state}` where state is `conforms`, `violates` or `undecidable`; `id` is whatever the lint calls it (a type, a route, a file:symbol) and codemap never parses it.\n\nA lint reporting ZERO members is refused. Zero members is green and green reads as conformant — with a lint that is the default failure mode, not an edge case.\n\nRe-pinning is gated BY CONSEQUENCE. Widening or re-stating the same members is open. NARROWING — dropping members — needs a principal, because it can turn debt into a gap, which is silencing; narrowing a population until the violators fall outside it is the third laundering door, after \"amend the rule to match the code\" and \"declare the rule not yet applicable\". The refusal reports the delta: how many members are dropped and how many of those were violating.",
    inputSchema: obj({
      requirementId: { type: "string" },
      lint: { type: "array", items: { type: "string" }, description: "Anchors of the lint. These are what the pin HASHES, so an edit to the detector becomes visible." },
      members: {
        type: "array",
        description: "Everything the lint examined. The enumeration is the only review anybody can perform on a predicate — `is this correct?` has no finite answer, `show me the members` does.",
        items: obj({
          id: { type: "string" },
          state: { type: "string", enum: ["conforms", "violates", "undecidable"] },
        }, ["id", "state"]),
      },
      model: { type: "string", description: "YOUR model id. Never guess it." },
      harness: { type: "string" },
    }, ["requirementId", "lint", "members"]),
    mutates: true,
    handler: (a, c) => ops.pinPopulation(c.universe.path, a as never),
  },
  {
    name: "declare_not_expressible",
    description: "Record that NO lint can express this rule's population — distinct from an empty one and from an absent one. Use it for a rule whose population spans repos (which is not one lint, and must not become two that drift), or a product-strategy statement wearing a requirement's clothes. Needs a reason: it is the one basis nothing can check, so the argument is all a reader gets. Replacing an existing pinned population with this drops every member it was counting, which is narrowing at its limit, so a principal has to make that call.",
    inputSchema: obj({
      requirementId: { type: "string" },
      reason: { type: "string" },
      model: { type: "string", description: "YOUR model id. Never guess it." },
      harness: { type: "string" },
    }, ["requirementId", "reason"]),
    mutates: true,
    handler: (a, c) => ops.declareNotExpressible(c.universe.path, a as never),
  },
  {
    name: "propose_pointer",
    description: "Propose a detector alongside a draft spec's `add_criterion` — the check that would fail if the rule stopped holding. It is `pending` until that spec is ratified, then binds in the same act that creates the criterion.\n\nUse it whenever you add a criterion and the check already exists. A criterion's check is NOT part of what a ratifier signs — the address lives on a pointer, which names one universe, and a rule is workspace-scoped — so a detector declared after adoption is a check the person who adopted the rule never saw. Proposed here, it is on the page while they decide.\n\nOpen to any actor: proposing a check is not adopting one. Refused once the spec is no longer a draft — the criterion exists by then, so use `declare_pointer` with its `criterionId` instead.",
    inputSchema: obj({
      operationId: { type: "string", description: "The `add_criterion` operation this check discharges." },
      targetKind: { type: "string", enum: ["node", "anchor"], description: "`node` is a doc (prefer it); `anchor` is one symbol, the last resort." },
      targetId: { type: "string" },
      rationale: { type: "string", description: "Why this address is the check for that criterion." },
      model: { type: "string", description: "YOUR model id. Never guess it." },
      harness: { type: "string" },
    }, ["operationId", "targetKind", "targetId", "rationale"]),
    mutates: true,
    handler: (a, c) => ops.proposePointer(c.universe.path, a as never),
  },
  {
    name: "declare_pointer",
    description: "Declare where an auditor should look for a rule. Open to any actor — a pointer cannot reach the conformance state, so there is nothing here to silence; what it changes is queue position.\n\nAIM AS HIGH UP THE ABSTRACTION LADDER AS YOU CAN REACH, which cuts against the instinct because this map's own primitive is a citation to an anchor. A lint covers a population; a doc describing a pattern covers everything the pattern governs and already has drift detection attached; an anchor covers one symbol and survives almost nothing. An anchor target is accepted and FLAGGED, never refused — and where a doc already cites it, the reply names that doc, because it is the better pointer.\n\nTwo target kinds only. A check is not a third: it is an anchor in a `[tests]` path, and `rank` derives that.",
    inputSchema: obj({
      requirementId: { type: "string" },
      criterionId: { type: "string", description: "Makes this a DETECTOR for that criterion — the check that would fail if the rule stopped holding — rather than an address of the rule's subject. Must be a criterion of `requirementId`." },
      targetKind: { type: "string", enum: ["node", "anchor"], description: "`node` is a doc (prefer it); `anchor` is one symbol, the last resort." },
      targetId: { type: "string" },
      rationale: { type: "string", description: "Why this address is the one to watch. A pointer nobody can evaluate is the vacuity problem arriving at the record that exists to make auditing cheaper." },
      model: { type: "string", description: "YOUR model id. Never guess it." },
      harness: { type: "string" },
    }, ["requirementId", "targetKind", "targetId", "rationale"]),
    mutates: true,
    handler: (a, c) => ops.declarePointer(c.universe.path, a as never),
  },
  {
    name: "restate_pointer",
    description: "Re-baseline a pointer: somebody looked, and this is the new quiet. Call it after auditing a rule whose pointers fired — otherwise they keep firing on the same movement for ever, which is the `always fires` pathology that gets a pointer ignored, and then the rule behind it.",
    inputSchema: obj({
      id: { type: "string" },
      model: { type: "string", description: "YOUR model id. Never guess it." },
      harness: { type: "string" },
    }, ["id"]),
    mutates: true,
    handler: (a, c) => ops.restatePointer(c.universe.path, a as never),
  },
  {
    name: "retire_pointer",
    description: "Stop watching an address. RETIRED, never deleted — a pointer's own history is where its firing rate is read, and deleting it destroys the evidence that it was vacuous. Needs a reason: a rule quietly losing what watches it is how a standard comes to look settled.",
    inputSchema: obj({
      id: { type: "string" },
      reason: { type: "string" },
      model: { type: "string", description: "YOUR model id. Never guess it." },
      harness: { type: "string" },
    }, ["id", "reason"]),
    mutates: true,
    handler: (a, c) => ops.retirePointer(c.universe.path, a as never),
  },
  {
    name: "record_vacuity_check",
    description: "Record that you tried to make a criterion's assertion FAIL, and what happened. Open to any actor — verifying a check is exactly what an auditor agent is for, and the gate is what was DONE, not who did it.\n\n`demonstrated` needs a `method`: what you broke and what went red. It is the silencing direction — it makes the check trustworthy enough for an audit to lean on — so a demonstration recording nothing is the vacuous claim wearing the shape of evidence. `vacuous` and `wrong-layer` WEAKEN a criterion and need no method: their failure mode is noise, and gating what unsilences is the wrong asymmetry.\n\nThere is no way to record `unchecked`. That is the absence of a check, not a finding — and writing one would let an actor clear a real verdict by asserting ignorance. What does return a criterion to `unchecked` is the assertion moving, which supersedes every verdict about it.",
    inputSchema: obj({
      criterionId: { type: "string" },
      verdict: { type: "string", enum: ["demonstrated", "vacuous", "wrong-layer"] },
      method: { type: "string", description: "REQUIRED for `demonstrated`: the mutation you made and what the assertion did in response." },
      model: { type: "string", description: "YOUR model id. Never guess it." },
      harness: { type: "string" },
    }, ["criterionId", "verdict"]),
    mutates: true,
    handler: (a, c) => ops.recordVacuityCheck(c.universe.path, a as never),
  },
  {
    name: "review_proposal",
    description: "Step one of approving a proposal: take the team's changes, then see exactly what has moved since YOU last signed off on it.\n\nIt pulls first, and that is not convenience — law is workspace-scoped, so ratifying on a stale fold binds the team against a standard state teammates have already moved past. If the pull brings in a revision your sign-off goes stale and `ratify_spec` will refuse; this is where you find out, with the field-by-field diff rather than a mystery at the last step.\n\nAnswers `review` — which operations you have never signed off, which changed after you did and WHAT changed in each — plus `complete`, which is what `ratify_spec` requires. A failed pull is reported rather than fatal.",
    inputSchema: obj({ specId: { type: "string" } }, ["specId"]),
    mutates: true,
    handler: (a, c) => ops.reviewProposal(c.universe.path, a as never),
  },
  {
    name: "sign_off_operation",
    description: "Record that YOU read one operation, at the text it says now.\n\nA content hash, so revising a draft and revising it back to identical wording does not invalidate anybody's reading — nothing they read changed. It also means a later edit can be rendered field by field, which is what makes re-review cheap enough to actually happen.\n\nA PRINCIPAL's act, and not for symmetry: if an agent could write its principal's sign-off, an agent would approve twelve operations and the principal would ratify having read none. That is the gate voiding itself in one step. It pulls first and REFUSES if the pull moved the text you are signing, because signing then would record that you read something you have not seen.",
    inputSchema: obj({ operationId: { type: "string" } }, ["operationId"]),
    mutates: true,
    handler: (a, c) => ops.signOffOperation(c.universe.path, a as never),
  },
  {
    name: "sign_off_framing",
    description: "Record that you read the spec's TITLE and NARRATIVE — the frame every operation under it is read in the light of.\n\nWitnessed separately because correcting it has to invalidate your reading of the whole proposal: a spec whose narrative named the wrong git branch is one where the framing you decided under was wrong, and that changes how each operation reads. Non-operative does not mean it does not matter to the decision.",
    inputSchema: obj({ specId: { type: "string" } }, ["specId"]),
    mutates: true,
    handler: (a, c) => ops.signOffFraming(c.universe.path, a as never),
  },
  {
    name: "sign_off_section",
    description: "Sign off a whole GROUP of operations at once, saying how many.\n\n`count` is required and is CHECKED: this writes one approval per operation, so twelve witnesses each claim an operation was read, and a bulk act has to read as bulk at the moment it is made. A caller that thought it was signing three and is told it would sign twelve has learned something.\n\nTwo axes, because a spec's sections are not the standard's sections — a bill argues in its own order and names the code locations it amends. `standard` groups by where each operation files in the taxonomy (pass `section`), which is what a reviewer who owns an area asks by. `spec` groups by the proposal's own order and has exactly ONE group, the whole spec, because a spec's internal hierarchy is narrative and nothing stores it — an invented heading would be a hierarchy nobody authored.",
    inputSchema: obj({
      specId: { type: "string" },
      axis: { type: "string", enum: [...SIGN_OFF_AXES], description: "`standard` — one heading of the standard. `spec` — the whole proposal, its only group." },
      section: { type: "string", description: "`axis: \"standard\"`: the heading, e.g. \"Credit/Limits\". Left out for `axis: \"spec\"`." },
      count: { type: "number", description: "How many operations you are signing off. Refused unless it matches, so the size of the claim cannot go unnoticed." },
    }, ["specId", "axis", "count"]),
    mutates: true,
    handler: (a, c) => ops.signOffSection(c.universe.path, a as never),
  },
  {
    name: "ratify_spec",
    description: "Adopt a draft spec: apply every operation to the standard, all or nothing. Each operation is re-checked against the state it was written against, and the whole spec refuses if any of them has moved — a reviewer who approved a rendering built from the standard as of sign-off did not approve the result of applying it to a standard something else has since changed.\n\nIt also refuses unless YOU have signed off every operation and the framing, at the text they say now: adoption is all-or-nothing, so your signature covers every operation whether you looked at it or not. The refusal carries `review` — which operations are unread, which moved since you read them, and what changed in each — so the answer is `review_proposal`, then sign off, then ratify. It pulls first, so a teammate's revision arriving is what makes the refusal fire rather than something that lands silently.",
    inputSchema: obj({
      specId: { type: "string" },
      model: { type: "string", description: "YOUR model id. Never guess it." },
      harness: { type: "string" },
    }, ["specId"]),
    mutates: true,
    handler: (a, c) => ops.ratifySpec(c.universe.path, a as never),
  },
  {
    name: "refile_requirement",
    description: "Change a rule's title or the section it files under, leaving the statement alone. This is filing, not amendment — amendment goes through a spec.",
    inputSchema: obj({
      id: { type: "string" },
      title: { type: "string" },
      section: { type: "string" },
      model: { type: "string", description: "YOUR model id. Never guess it." },
      harness: { type: "string" },
    }, ["id"]),
    mutates: true,
    handler: (a, c) => ops.reorganizeRequirement(c.universe.path, a as never),
  },
  {
    name: "record_audit",
    description: "Record that a rule was checked against the code. `evidence` is what you ACTUALLY read and ran — it is the audit's substance, not paperwork, because a positive audit closes a gap and silences the mechanism that would have caught the thing. Doc-only evidence is recorded but is weaker on purpose: auditing a document against a rule inherits the document's errors, and that failure is silent. Use `indeterminate` for \"I could not verify this\" — that is an unverified rule, not a violation.",
    inputSchema: obj({
      requirementId: { type: "string" },
      outcome: { type: "string", enum: ["conformant", "nonconformant", "indeterminate"] },
      trigger: {
        type: "string", enum: ["differential", "scrub", "baseline", "ad-hoc"],
        description: "WHY you are auditing, which decides what the record counts for. `differential` — something moved and may have broken this rule. `scrub` — its coverage deadline came up, whether or not anything moved. `baseline` — everything is being swept, because a landmark warrants it. `ad-hoc` (the default) — you looked because you wanted to; nobody asked what you would look at, so it resets no deadline.",
      },
      observations: {
        type: "array",
        description: "REQUIRED for `scrub` and `baseline`, and refused otherwise: what each of the rule's ACTIVE pointers was doing. Those triggers reset the rule's coverage deadline, which is the quieting direction, so a pass that skips a pointer buys a fresh period without having looked at it. Get the ids from `pointers`. This is also the history a firing rate is derived from. A rule with nothing watching it observes nothing, and that IS the finding.",
        items: obj({ pointerId: { type: "string" }, firing: { type: "boolean" } }, ["pointerId", "firing"]),
      },
      finding: { type: "string", description: "What you concluded, in your own words." },
      evidence: {
        type: "object",
        description: "What you actually did.",
        properties: {
          read: { type: "array", items: { type: "string" }, description: "Anchors whose source you read." },
          ran: { type: "array", items: { type: "object" }, description: "Commands you executed: `{command, passed}`." },
          consulted: { type: "array", items: { type: "string" }, description: "Documentation you read. Weaker than the other two." },
        },
      },
      at: RECORD_AT("Witnesses come from that commit's code, not the working tree. The audit is about the codebase only if every anchor it read is verbatim the same on the default branch's tip; otherwise it is provisional."),
      model: { type: "string", description: "YOUR model id. Never guess it." },
      harness: { type: "string" },
    }, ["requirementId", "outcome", "finding"]),
    mutates: true,
    handler: (a, c) => ops.recordAudit(c.universe.path, a as never),
  },
  {
    name: "promote_audit",
    description: "Put a provisional audit — one taken off the default branch — in front of the team. Decided on WITNESSES: whether the exact source it examined is still verbatim present. Never on commit ancestry, because a commit being in history does not mean the code is still that way. Re-records the finding as a fresh observation rather than rewriting the branch audit to claim it was something else.",
    inputSchema: obj({
      auditId: { type: "string" },
      model: { type: "string", description: "YOUR model id. Never guess it." },
      harness: { type: "string" },
    }, ["auditId"]),
    mutates: true,
    handler: (a, c) => ops.promoteProvisionalAudit(c.universe.path, a as never),
  },
  {
    name: "raise_problem",
    description: "File a discrepancy: the standard and the code disagree. Takes the AUDIT that established it rather than prose, so a problem cannot rest on a suspicion. Raising is what an auditor is for; it says nothing about which side should move.",
    inputSchema: obj({
      auditId: { type: "string", description: "The non-conformant audit this rests on." },
      summary: { type: "string", description: "The disagreement, stated plainly." },
      prior: { type: "string", description: "A pointer that raised this in the queue, if one did. Never a verdict." },
      model: { type: "string", description: "YOUR model id. Never guess it." },
      harness: { type: "string" },
    }, ["auditId", "summary"]),
    mutates: true,
    handler: (a, c) => ops.raiseProblem(c.universe.path, a as never),
  },
  {
    name: "adjudicate_problem",
    description: "Decide which side moves. `requirement-misstated` — the rule did not change, our statement of it was incomplete; this is FIRST because it is the commonest real outcome and the one that otherwise evaporates (\"USD-only, except settlement float\" — an exception that lives in one person's head until a discrepancy forces it out), and a surface that offers `code-wrong` first systematically converts learning into defects. `code-wrong` — the rule stands and the code violates it. `requirement-changed` — the business moved. `accepted` — non-conformant and we are living with it. Adjudication is NOT closure: naming the move does not make it, and the problem stays open until the named move actually happens.",
    inputSchema: obj({
      problemId: { type: "string" },
      disposition: { type: "string", enum: ["requirement-misstated", "code-wrong", "requirement-changed", "accepted"] },
      reason: { type: "string" },
      model: { type: "string", description: "YOUR model id. Never guess it." },
      harness: { type: "string" },
    }, ["problemId", "disposition", "reason"]),
    mutates: true,
    handler: (a, c) => ops.adjudicate(c.universe.path, a as never),
  },
  {
    name: "acknowledge_gap",
    description: "Record that a rule has no code that should conform to it yet — roadmap work, not a defect. Minted against an `add_requirement` operation on a spec that is still a draft, so holes are poked while the rule is a proposal. Saying \"no code should conform to this yet\" is only decidable against a population you can enumerate; without one it means \"I looked and did not find any\", which is a different claim — pin one with `pin_population`, and a pin that enumerates members RELEASES a gap on that rule automatically, because a gap claims there are none.\n\nA gap is minted PENDING and becomes live only when the spec is ratified — in the same act that creates the rule — so a proposal nobody adopts leaves behind no silencer nobody approved. It stays visible on the spec meanwhile, because the ratifier is the only person who can refuse it. Accepting non-conformance with a rule ALREADY IN FORCE is not a gap at all; that is a waiver, and it is `acknowledge_debt`.",
    inputSchema: obj({
      operationId: { type: "string", description: "The `add_requirement` operation this gaps." },
      rationale: { type: "string" },
      priority: { type: "string", enum: ["high", "medium", "low"] },
      revalidateBy: { type: "string", description: "ISO date this must be looked at again. A linked work item is evidence, never the release condition." },
      workItem: { type: "string", description: "A ticket, as evidence. It does not close this." },
      model: { type: "string", description: "YOUR model id. Never guess it." },
      harness: { type: "string" },
    }, ["operationId", "rationale", "priority", "revalidateBy"]),
    mutates: true,
    handler: (a, c) => ops.acknowledgeGap(c.universe.path, a as never),
  },
  {
    name: "acknowledge_debt",
    description: "Record that conforming code should exist, does not, and we are living with it — at the cost of a waiver. Post-hoc, unlike a gap. Carries a priority and a revalidate-by DATE, because a release condition living in a system nothing guarantees becomes unreachable and silences the audit permanently.",
    inputSchema: obj({
      requirementId: { type: "string" },
      rationale: { type: "string" },
      priority: { type: "string", enum: ["high", "medium", "low"] },
      revalidateBy: { type: "string", description: "ISO date this must be looked at again." },
      workItem: { type: "string", description: "A ticket, as evidence. It does not close this." },
      model: { type: "string", description: "YOUR model id. Never guess it." },
      harness: { type: "string" },
    }, ["requirementId", "rationale", "priority", "revalidateBy"]),
    mutates: true,
    handler: (a, c) => ops.acknowledgeDebt(c.universe.path, a as never),
  },
  {
    name: "release_acknowledgement",
    description: "Lift a silencer, so the rule is audited again. Open to any actor: gating what UNSILENCES would be backwards — granting is the act that needs authority.",
    inputSchema: obj({
      id: { type: "string" },
      reason: { type: "string" },
      model: { type: "string", description: "YOUR model id. Never guess it." },
      harness: { type: "string" },
    }, ["id", "reason"]),
    mutates: true,
    handler: (a, c) => ops.releaseAcknowledgement(c.universe.path, a as never),
  },
];

function send(msg: unknown): void {
  process.stdout.write(JSON.stringify(msg) + "\n");
}

/**
 * On connect, bring every universe's index up to date in the background:
 * `check_stale` picks up drift and (via the branch-change guard) re-baselines
 * if the checkout moved to a different branch. Fire-and-forget so the handshake
 * stays fast; each runs under the universe's write lock, so a subsequent tool
 * call just waits on the lock and then sees the fresh index. Runs once.
 */
let connectRefreshed = false;
async function refreshOnConnect(): Promise<void> {
  if (connectRefreshed) return;
  connectRefreshed = true;
  for (const u of ws.universes) {
    try {
      const r: any = await withLock(u.path, () => ops.checkStale(u.path));
      const reb = r?.rebaselined ? ` rebaselined ${r.rebaselined.from}→${r.rebaselined.to} (${r.rebaselined.anchors} anchors)` : "";
      const add = r?.indexUpdate ? ` +${r.indexUpdate.added} anchors` : "";
      process.stderr.write(`codemap-mcp: check_stale on connect [${u.id}]: ok=${r?.ok ?? "?"}${reb}${add}\n`);
      // Loud on connect, because the thing it warns against — a full reindex —
      // is a reasonable-looking next step that would flood the store with false
      // staleness, and nothing else would have told anyone.
      if (r?.derivationDrift) {
        process.stderr.write(`codemap-mcp: WARNING [${u.id}]: ${r.derivationDrift.note}\n`);
      }
    } catch (e: any) {
      process.stderr.write(`codemap-mcp: check_stale on connect [${u.id}] skipped: ${e?.message ?? e}\n`);
    }
  }
}

async function handle(msg: any): Promise<void> {
  const { id, method, params } = msg;
  const isRequest = id !== undefined && id !== null;

  switch (method) {
    case "initialize":
      // Who is on the other end, as the transport saw it — the host sends this
      // before the model has any say, so it is the one piece of agent identity a
      // model cannot spell for itself. Everything else about `via` is self-report.
      markObservedClient(params?.clientInfo?.name);
      send({
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: params?.protocolVersion ?? PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: { name: "codemap", version: "0.2.0" },
          instructions: METHODOLOGY,
        },
      });
      void refreshOnConnect(); // background: freshen indexes / re-baseline on branch change
      return;
    case "ping":
      send({ jsonrpc: "2.0", id, result: {} });
      return;
    case "tools/list":
      send({ jsonrpc: "2.0", id, result: { tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) } });
      return;
    case "tools/call": {
      lastCall = Date.now();
      // The verifier claim, in memory: see `RepairConnection`.
      const gate = connection.enter(params?.name);
      if (!gate.ok) {
        send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: `Error: ${gate.error}` }], isError: true } });
        return;
      }
      const tool = tools.find((t) => t.name === params?.name);
      if (!tool) {
        send({ jsonrpc: "2.0", id, error: { code: -32602, message: `unknown tool: ${params?.name}` } });
        return;
      }
      const args = params.arguments ?? {};
      const bad = violates(tool.inputSchema, args);
      if (bad) {
        send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: `Error: ${bad}` }], isError: true } });
        return;
      }
      const universe = args.universe ? ws.byId.get(args.universe) : readerUniverse(ws, tool.name, args) ?? ws.primary;
      if (!universe) {
        send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: `Error: unknown universe "${args.universe}"` }], isError: true } });
        return;
      }
      try {
        // Damage anywhere this process can see locks every tool in every universe (plan 1.2).
        if (!RUNS_WHILE_LOCKED.has(tool.name)) {
          const lockout = await lockoutGate(ws.universes.map((u) => u.path));
          if (lockout) throw lockout;
        }
        const run = () => tool.handler(args, { ws, universe });
        const locked = typeof tool.mutates === "function" ? tool.mutates(args) : tool.mutates;
        const answered = locked ? await withLock(universe.path, run) : await run();
        const out = BRIEF_TOOLS.has(tool.name) && !args.workspace && ws.universes.length > 1 && answered && typeof answered === "object" && !Array.isArray(answered) && !("error" in answered)
          ? { ...answered, universe: universe.id } : answered;
        // Every call from a session holding staged writes says so (plan 4.1): "sync and push often".
        const held = shared.stagedCount(ws.universes.map((u) => u.path));
        const defect = await foldDefectGate(ws.universes.map((u) => u.path));
        const notes = { ...(held ? { reminder: `${held} shared write(s) staged by this session and not yet synced — \`sync\` to push them (all or none), \`staged\` to see them, \`discard\` to drop them.` } : {}),
          ...(defect ? { foldDefect: defect } : {}) };
        const noted = Object.keys(notes).length > 0;
        const shown = noted && out && typeof out === "object" && !Array.isArray(out) ? { ...out, ...notes } : noted ? { result: out, ...notes } : out;
        send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: JSON.stringify(shown, null, 2) }] } });
      } catch (e: any) {
        const lockout = await asLockout(e, ws.universes.map((u) => u.path)).catch(() => null);
        const text = lockout ? lockout.message : "Error: " + (e?.message ?? String(e));
        send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text }], isError: true } });
      }
      return;
    }
    default:
      if (isRequest) send({ jsonrpc: "2.0", id, error: { code: -32601, message: `method not found: ${method}` } });
  }
}

let buffer = "";
// Everything below this line is being driven by an agent, not a person — so the
// ratchet in the shared store applies. See `markAgentSession`.
markAgentSession();
// One MCP process is one session: what it stages is its own, and is attempted when it closes.
setProcessSessionKind("mcp");
void shared.attemptGoneSessions(ws.universes.map((u) => u.path));
let lastCall = Date.now();
shared.startPullLoop(ws.universes.map((u) => u.path), () => lastCall);
void projectRulesOnOpen(hadStore, (msg) => process.stderr.write(`codemap-mcp: ${msg}\n`));

process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let nl: number;
  while ((nl = buffer.indexOf("\n")) !== -1) {
    const line = buffer.slice(0, nl).trim();
    buffer = buffer.slice(nl + 1);
    if (!line) continue;
    let m: unknown;
    try {
      m = JSON.parse(line);
    } catch {
      process.stderr.write("codemap-mcp: bad JSON line\n");
      continue;
    }
    handle(m).catch((e) => process.stderr.write(`codemap-mcp: handler error: ${e}\n`));
  }
});
// The connection is gone: attempt what this session staged before going (plan 2.5).
process.stdin.on("end", () => {
  shared.endSession(ws.universes.map((u) => u.path)).finally(() => process.exit(0));
});
process.stderr.write(`codemap-mcp: serving ${ws.universes.length} universe(s): ${ws.universes.map((u) => u.id + (u.primary ? "*" : "")).join(", ")}\n`);
