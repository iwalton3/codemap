# The standard across universes — normative

> **Kind: current design** — settled 2026-08-28. NORMATIVE for how the standard relates to
> more than one repository. It EXTENDS `docs/requirements-architecture.md` and outranks it
> where that document assumes one universe, which it does implicitly throughout.

One sentence carries it: **the standard is a property of the business, and a universe is an
index of code — so the law is workspace-scoped and the evidence is not.**

## What is BUILT, and what is only decided

The design below is settled. Most of it is not implemented yet, and a document that reads
as though it were is worse than no document — so the state is stated once, here, rather
than hedged in every section.

**Built:** `Pointer.universe` and `Audit.universe`; a pointer baseline is `contested`
rather than overwritten, with the order-insensitive comparator that keeps it from firing
when auditors agree (`545226f`). **The law/evidence scope split itself**, folded through
`readCachedMerged`, with `MATERIALIZER_VERSION` at 16 and the guard that refuses a
withdrawal whose evidence half could not be read.

Also built: **a requirement cites nothing** — `Requirement.cites`, `Requirement.witnesses`
and `Operation.cites` are gone, `recheckDue` derives from this universe's pointers, and the
`/diff` rollup travels along pointers.

Also built: **provisional audits travel as commit-discovered documents** (`provisional.ts`)
— the last piece of this arc.

Also built: `spec.reviewed` — a reviewer's sign-off — and the three DRAFT correction events
(`spec.revised`, `spec.operation.revised`, `spec.operation.removed`) are LAW, like every
other `spec.*` — a proposal is not about a
repository. `isLawEvent`'s prefix test already covered them. See
`docs/requirements-architecture.md` § *Immutability attaches at ratification*; the one
guard that could not be restated in the fold is the comment count, for the reason § *The
fold cannot be split in two* gives.

**Migration is free, and that was not a given.** Law events written before the split sit in
`standard/<universe>`; the fold reads BOTH scopes and merges, so a pre-split log folds
exactly as it did and only new law lands in the shared scope. Nothing rewrites history.

**One materializer per entity, and this is where it bites.** The standard is folded from two
scopes, so `projectionFor` deliberately does not offer it: the generic loop would fold one
half alone and write a LAW-LESS standard under the real key. That bug was written twice
during the split — once in `projectionFor`, and again on the READ path, where
`standardScopeWarning` folded the evidence scope by itself and silently replaced the
standard on every read, so requirements vanished from the rows moments after ratification.
`materializeUniverse` and `standardScopeWarning` both go through `cachedStandard` now, and
`sharing-boundary.test.ts` holds both halves of the rule.

## The problem, and why the obvious fix is the wrong one

`Acme.API` and `Acme.React` implement one business. A rule like *a credit limit change
requires dual approval* governs a handler in one repo and a screen in the other. Today the
standard is scoped `standard/<universe>`, so stating that rule means stating it twice.

Duplicating it is the failure this project already shipped once and already argued against
at length: `Pricing-Engine.md` was a requirements document later read as an as-built
description, and its misnomer propagated into code comments and a codemap node. The
positive-law section of the requirements architecture exists to prevent exactly two
representations of one rule, one nominally authoritative, drifting. A "mirrors" link
between two copies is that failure with a pointer attached.

**And scoping the standard to a universe inverts the subsystem's own premise.** A
requirement is upstream of code — the code exists to satisfy it. A universe is a code
index. Tying the rule to the index makes authority follow the implementation, which is the
inversion the requirement record was separated from `LogicalNodeType` to avoid.

## The split: law is workspace-scoped, evidence is not

| Scope | Records | Why |
|---|---|---|
| **Law** — one workspace scope | requirement, spec, operation, acceptance criterion, **gap** | A rule, and the acts that author it. None of them is about a repository. |
| **Evidence** — per universe | audit, pointer, population predicate, problem, **debt** | Each is an observation OF CODE, and code lives in a repository. |

The transport is already shared: `codemap.workspace.json` declares one sidecar for every
universe in the workspace, so the separation between the two scopes is a key, not
infrastructure.

**Gap and debt land on different sides, and the asymmetry is the same one that governs
their minting.** A `gap` is granted before ratification, chained to an operation, and says
*nothing satisfies this rule yet* — a statement about the whole system, so it belongs with
the rule. A `debt` is post-hoc and says *this code does not conform and we accept that* — a
claim about one implementation. Law-scoping debt would let accepting it for the React app
silence the rule for the API, which is the "declare the rule not yet applicable" escape the
mint-time asymmetry exists to close.

### Decisions join the law's side

Decision rounds are workspace-scoped too (plan 2026-10-19-batch-release-held-sorts, owner:
"Workspace scope, since the system is now linear I am less worried about FKs between scopes"):
one `law/decisions` beside `law/standard`, because a ruling — most of /ez-plan's — governs
whatever it names in any repository of the workspace. The migration is this document's: new
rounds post to `law/decisions`; the fold reads it AND every legacy `decisions/<universe>` and
merges them in `seq` order, so a log from before folds exactly as it did and nothing is
rewritten. Unlike the standard, every universe reads every decisions scope, so the view is the
same in each; the rows are stored under the universe's legacy key, so every reader of them is
unchanged.

Two things differ from the law/evidence split, and each is load-bearing:

- **An act on a decision is written where the decision was posted** (`decisionHome`), not
  always to the workspace scope. An event's `after` names only its own scope's heads, and the
  fold's "saw" rules — a withdrawal saw the answers, a resolution saw the judgments — are about
  events of one decision; an act on a legacy decision written to `law/decisions` would read as
  having seen none of them. A comparison between two decisions goes to their shared scope, else
  the workspace's.
- **A decision may name an issue in another universe** by its exact reference (kind, universe,
  scope, review). That store holds no rows for it, so posting checks it against the sidecar's
  log, as the door does. Carrying a ruling out happens in the issue's own universe, which
  resolves it locally; a bare finding id is in its round's universe.

### Links between pull requests are the workspace's, review marks are not

A link between two pull requests (`links/prs`, plan 2026-11-24-pr-review-requests §3; owner:
"One workspace record") names two repositories, so no universe's scope owns it: one workspace
scope, beside `law/` and not under it — a link is display only and governs nothing. Like the
decisions it is folded explicitly (`materializeUniverse`), since the per-universe loop skips a
scope outside the universe. A pull request is `owner/repo#N`, lowercased, so it reads the same
from every clone. "A review ran" (`review.ran`, §2) is the opposite case: an observation of
one repository's code, so it is evidence and lives in that universe's `reviews/<universe>`; a
link shows a partner's marks by reading the partner's universe, when it is in the workspace.

**That last rule holds only at some sites — an accepted residual.** It is enforced by
`heldFindings` and `supersededFindings`, the ruled-release check, the comparison-request fold and
`decisionReferences` at the door. It is not enforced by `intentCandidates`, `answerRestricted`,
`currentAnswersForIssue`/`revisionCovers`, `answerHasCurrentAuthority` (so by ruling application
and repair verification), the fold-side application check in `ruling-application.ts`,
`nominateComparison` or `ops/comparisons.ts`; `git grep -n "\.findings\.includes(\|named("` finds
them. It fires only when two universes' findings share an id: ids are random (`f_` + `mintId`, and
the legacy `finding_` + hex), no front end lets a caller choose one, so it takes a hand-chosen id or
a planted event. When it fires, a ruling about A's finding can raise a false intent comparison that
refuses a valid release, or pass B's authority check so that B's finding closes on it. Closing it is
one universe-aware "this decision names this finding ref" predicate used at every site
(review round 2026-10-20, I1).

**A confirm written outside its round's scope is a known, unresolved gap.** Codemap's ops write a
`decision.confirm.posted` in its round's home and refuse a reading that maps onto another round's
question (`bindRefusal`, at the op and in the fold), so no conforming op binds across scopes. But
the merged fold does not know which scope an event came from, so a confirm that something else
wrote elsewhere (another build, a hand-written event) folds as valid, and the acts on it sit
outside the decision's home. In the run that checked it, its rulings could still be withdrawn
through their source and nothing became stuck. A decision issue accepted at either scope (I5) is
the same gap (review round 2026-10-20, I9).

**The decisions door folds whatever decisions scopes are on disk — an accepted residual.** A
store records which decisions scopes it has folded events from, and reads decline when one of them
is gone (`decisionsAbsence`, in `cachedDecisions` and before each fresh `readDecisionLog`). The door
has no store: `otherDecisionEvents` and replay judge an act against the scopes present, so a
vanished scope is invisible to them. Ops that refuse a blocked view (`writable`,
`requestComparison`) never reach the door that way. Comparison judgment and resolution
(`comparisonDetail`) and ruled release (`heldSort`) act on the blocked view's stored rows, which
still hold what the vanished scope said, and then write through a door that does not see it. It
needs a decisions shard lost from the team's log or this clone's tree, which a sync refuses or
restores, so it is accepted. Closing it means refusing a blocked view at those ops (the door and
replay stay blind), or making the set of decisions scopes a fact of the log so any door can check it
(review round 2026-10-20 r3, C4a).

## A requirement cites nothing

**`Requirement.cites` goes.** A requirement citing code is the inversion again in
miniature: the rule is upstream, so it does not point down at an implementation. Where a
reader wants the code that implements a rule, they want **pointers** — which are
auditor-maintained, aimed as high up the abstraction ladder as they reach, and already
defined as *a prior, not a verdict*.

Three consequences, and none is a loss:

- **The `/diff` rollup keeps working.** It already fires on any of three signals, and the
  third is pointers — added precisely for *"a requirement that cites nothing and asserts
  nothing… could not be reached by a set-op over anchors at all"*. Removing `cites` retires
  the weakest signal, not the audit trigger.
- **`recheckDue` re-derives from pointer staleness.** A pointer is witness-hashed, so code
  moving under a pointer is what calls for the re-audit. This is the same signal, taken
  from the record that actually knows which universe it is in.
- **An auditor must cite what they read.** `recordAudit` merged the rule's `cites` into the
  audit's evidence, so an audit silently inherited citations it never looked at. With no
  `cites` to inherit, the auditor's own evidence is load-bearing — which is what an audit
  was always supposed to mean. One consequence worth knowing before it surprises somebody:
  a PASSING COMMAND ALONE no longer supports a `conformant` audit, because nothing can then
  ever move under the claim. The rule's citations used to supply that baseline invisibly.

**A pointer names exactly one universe at a time.** A requirement may carry pointers in
several; a pointer that spanned two would have no coherent re-audit timing, because
staleness is evaluated against one checkout.

## Pointers are never provisional

Provisionality exists for one purpose: to keep an observation about somebody's branch out
of the team's conformance state. **A pointer cannot reach conformance** — it changes queue
position and nothing else. So there is nothing on a pointer for provisionality to protect,
and marking one provisional would suppress the one signal whose over-firing is free: the
worst case of a stale pointer is a re-audit.

This is what keeps the design from circling. Pointer staleness is the antidote to a
provisional audit going unnoticed; if pointers were themselves provisional, the antidote
would be suppressed by the thing it treats.

## A pointer's baseline is contested, never overwritten

Two auditors re-baselining one pointer from two branches used to resolve to whoever folded
last. Both baselines are CORRECT — they are observations of two directions the codebase is
being taken in — so the fold has no basis to pick, and the discarded one is worth most in
exactly the load-bearing code where two branches touch one rule at once.

`contested` here is **preservation, not arbitration**: the residue hands whoever audits
next the context that was being thrown away. Two mechanics matter and both are tested:

- Comparison is **order-insensitive over the witness set**. `applyRevision` compares with
  `===`, and two identical witness arrays are different objects — so the default would
  raise a contest on every concurrent restate, including when both auditors agree
  completely. A conflict marker that fires when nobody disagrees is the eager failure that
  trains people to clear the state without reading it.
- Concurrency must be tested with **two clones**. `emit` reads the log for its causal heads,
  so two writes into one root are sequential by construction and nothing is ever concurrent.

## Provisional audits: a document found by commit, not a folded event

The hole this closed: a provisional audit was invisible to everyone but its author, and
`promotableAudits` read local rows — so it was promotable only by that author, on that
machine. A teammate reviewing the branch could not see that it fails a rule.

A provisional audit **travels** as a document at
`provisional/<universe>/<commit>/<auditId>.json` in the sidecar, and is **never folded into
the standard**. Not folding it is what keeps a branch observation out of a receiving clone's
standard STRUCTURALLY rather than by a filter: there is no row for it there at all, so
nothing downstream has to remember to exclude it. The existing fold guard is therefore MORE
load-bearing, not less: `foldStandard` still refuses a provisional audit arriving in the
standard scope, in case a client publishes one there, and `sharing-boundary.test.ts`
registers both ends.

**And conformance has a SUBJECT, decided with it.** The author's machine still writes a
local row — it has to, so the author can promote the finding and raise a problem from it —
and `conformance()` used to count it, so a branch finding moved the author's own verdict
and nobody else's. That is now an explicit question rather than an accident:

- `conformance({ about: "codebase" })`, the default, is **the team's standard**. Provisional
  evidence is excluded, so `silenced()` means the same number on every machine.
- `conformance({ about: "branch" })` is **the reviewer's question** — does the code checked
  out here conform — and is the only read where provisional evidence counts. It reads local
  rows AND the team's documents, on the discriminator used everywhere else: a finding whose
  witnesses still match is about the code in front of you, whoever took it.

The branch read must never leak back. It feeds no queue, resets no coverage deadline and
releases no acknowledgement — `settleAcknowledgements`, `scrub.ts` and `problems.ts` already
filter provisional, and `conformance()` was the one that did not.

Three mechanics carry it, and each is where the design could have gone wrong:

- **One file per audit**, which makes it conflict-free with no merge driver: two people
  auditing one commit write two names, and nobody rewrites anybody's file.
- **The READER binds the writer.** A document is written by whatever client its author was
  running, so `readProvisionalAudits` re-checks everything the path claims — `provisional`,
  the universe, the commit, and that the filename is the id. Without the first of those a
  document would be a second route to a `conformant` claim no fold ever agreed to.
- **A dirty tree does not travel at all.** Its witnesses come off the filesystem while
  `commit` names an unchanged HEAD, so filing it under that commit would attribute
  uncommitted work to a commit that does not contain it — COD-3's dirty snapshot with a
  directory name on it. The finding stays local and the author is TOLD (`notShared`), because
  believing your team can see a finding it cannot is the failure this path exists to fix.

Promotion is unchanged and still decided on **witnesses**: `promotableAudits` now reads the
union of local rows and documents, so a teammate can promote a finding they did not take.
The promotion is an ordinary audit of the codebase and travels in the log like one.

**On the surfaces:** MCP `provisional_audits` (optional `commit` — the reviewer's question),
a *branch findings* page in the browser, and a section of the same name on the rule dossier.
`getRequirement` serves `audits` (the codebase's record) and `provisionalAudits` separately
for the same reason the conformance subject exists: an audit history that mixes the two is
how a branch observation gets taken for the state of the code. The conformance page carries
the `about` toggle, and says on the page which code the answer is about.

**Partial staleness at promotion is deliberately not handled.** If some of the bodies an
audit witnessed have changed by merge time, it will not promote. That is correct rather
than a gap: an audit is an observation of specific bodies, and promoting it past the
evidence that earned it would carry a verdict the code no longer supports. Re-auditing is
the honest answer, and the scrub is the mechanism built to schedule re-looks. Chasing the
partial case would fill the auditor queue with noise to recover a verdict that should be
re-taken anyway. A staled fault node also stales the pointer that watches it, so the
re-audit is already queued by the machinery.

A sign-off is law for the same reason: a reading of a proposal is not an observation of any
repository's code, and the proposal it is about is workspace-scoped. It is also why the pull
matters before an approval rather than after — law is shared, so adopting on a stale fold
binds the team against a standard state teammates have already moved past. See
`docs/requirements-architecture.md` § *The ratifier signs what they read*.

## The browser's principal is a notice, not a boundary

`serve.ts` binds 127.0.0.1 and resolves the actor from git identity with no agent marker,
which is what lets a person ratify, withdraw, adjudicate, grant debt and re-file — the five
acts the MCP agent latch is a ratchet to prevent. Anything that can reach that port can
perform them and be recorded as the repository's principal, an agent with a shell included.

**No gate closes it, and one is built anyway — for a reason that is not security.** An agent
that would do this could equally write events into the sidecar by hand — the store is a git
repository and the schema is in this tree — so nothing on the HTTP route removes the
capability, and this must never be described as authentication.

What it removes is the *cheapness*. The failure mode this subsystem is built against is not
malice, it is completion drive under deadline pressure taking the shortest path, and
`curl -XPOST .../adjudicate` was that path. The five acts now require the sentence handed
back by `GET /api/standard/attest`, and the sentence is the mechanism: it says **"I am a
person, acting at a browser… If you are an agent assembling this sentence in order to send
it, you are claiming to be a person so that you can perform an act this system reserves to
one. That is off the rails."** An agent can satisfy it in one extra request. It cannot
satisfy it truthfully, and it cannot satisfy it without having been told, in the response it
just fetched, what sending it would mean.

So: **do not harden this and do not make it opaque.** Hashing or signing the token would make
it easier to satisfy without reading, which is the only property it has. See
`PRINCIPAL_NOTICE` in `src/serve.ts`.

The threat model is otherwise unchanged and is the one principal identity makes everywhere
else here: **attribution without prevention.** Identity forgery is accepted; what is defended
is that nothing *silently* attributes an agent's act to a person — and now that nothing does
it *accidentally* either.

## The fold cannot be split in two

Law and evidence are folded together, over a merged event stream, because `spec.ratified`
binds and activates the acknowledgements chained to its operations. That is safe:
`sortEvents` is a deterministic topological sort that treats a parent outside the input set
as already satisfied, so folding the union of two scopes yields the same order on every
clone with no new machinery.

**NO LAW ACT IS DECIDED BY EVIDENCE ANY MORE, and that was the hard-won part.**
`spec.withdrawn` used to call `foldReliance` over audits, pointers, populations, problems
and criteria — evidence — to decide whether a law act was permitted, and a machine that
could not read the evidence scope then computed a WRONG verdict rather than an incomplete
one: it saw no reliance and permitted a withdrawal that something already cited. The fold
carried an `evidence` flag to refuse in that case. Withdrawal tombstones now (below), so it
reads law only, the flag is gone, and the hazard with it.

**Blocked and merely absent are still worth distinguishing for the reads that DO consult
evidence** — the served conformance answer, the audit queue — and the guard cannot make the
distinction. An absent scope reads `complete` with zero events, because a scope that nobody
has written and a scope this clone did not receive are the same thing on disk. Ordinarily
that is right: the sidecar is one git repository, `pull` takes all of it, and a scope with no
events genuinely has no reliance in it.

### A ratified spec's rules are TOMBSTONED, and that is what removed the problem

The paragraph above defends the case where THIS clone cannot read its own evidence. There
was a larger one: withdrawal DELETED the rules a spec introduced, which orphaned every
audit, pointer, population and problem citing them — so it had to prove that nothing in
**any** universe relied on the rule. Evidence is per-universe by design, so no fold can
answer that: universe A refused on its audit, universe B had none and dropped the rule, and
the two standards diverged permanently with nothing anywhere saying so.

The attempt to answer it produced a cross-scope scan of every `standard/*` shard, a pull, a
pinned scope list on the event, a look-ahead over later events, a retry state, and **six
defects in a day** — the last of which reversed a withdrawal that had already applied,
because the look-ahead substring-matched serialized payloads and an unrelated draft
mentioned the requirement id in prose.

**Withdrawing a ratified spec now RETIRES its rules instead**, which is the same end state a
compensating `retire_requirement` reaches. That needs no proof of anything:

- the record survives, so every citation still resolves — nothing is orphaned, so there is
  no negative to establish;
- `status: "retired"` is what takes a rule out of force, and `scrubPlan`, `conformance` and
  `weakAssertions` all filter to `ratified`;
- the arm reads LAW only, so every clone reaches the same standard by construction. There is
  nothing left for two universes to disagree about.

Criteria are untouched, exactly as `retire_requirement` leaves them: they are filtered by
their rule's status, which is why there is no `retire_criterion` and no need for one.

**One refusal survives, and it is not about reliance.** A spec that AMENDED, retired or
re-filed pre-existing state still cannot be withdrawn: undoing an amendment means restoring
a statement *and* the witnesses taken when it was adopted, which the row no longer holds —
the amendment re-baselined them — so the restored text would be witnessed against today's
code as though the amendment had never happened. Only a compensating spec can put text back
honestly. Draft withdrawal is unchanged throughout: a draft applied nothing.

## What the build cost, kept because the next scope change pays it again

The whole arc landed before seeding, which is what made it a refactor with tests rather than
a migration with referential integrity to preserve: after ~150 requirements exist, audits,
acknowledgements and pointers hold their ids.

- `MATERIALIZER_VERSION` had to bump (15 → 16). The cache fingerprint is over the sidecar's
  SHARDS, which do not move when the fold's mind changes, so a store that had already folded
  the old scope would have served a standard missing everything — and `served()` would have
  called it authoritative.
- `served()` spanning two scopes is **compiler-enforced**: its return type carries the
  `scope` field, so an unmarked read does not type-check. The `blocked-scope` sweep is a
  second line, not the first — and it had been failing open on `withdrawSpec` for two
  commits before that was noticed.
