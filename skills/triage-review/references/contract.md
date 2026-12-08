# The contract

What `triage-review` does, what it writes, and who may never see what. The rules it shares with
`ez-plan` — the unit, the tree and git stops, agents, the groups, the sort, questions, records,
checks and commits — are in `references/shared.md` and cited by ID; the diagnosis route's own rules
are in `references/diagnose.md`. The step files carry out all three; where a step file disagrees
with any of them, the step file is the defect. Keeping this file accurate and free of conflict with
the skill is a standing obligation, not a tie-break used after the fact.

## What it is for

It decides who reads a review's findings. One agent clusters them by cause; two sorters, one blind,
and an arbitrator rule on every cluster, so the owner does not have to read them; isolated defects
both sorters agree something already settles — a rule, a principle, a sibling in the code — land at
once, each with a check that failed first; and the rest is handed to `ez-plan`, which settles what
it can and puts the rest to the owner — or, where fixes keep landing on fixes over a hole nobody
named, the loop is diagnosed instead. It exists for review work; general planning is `ez-plan`'s
alone.

## The flow

Diamonds are the skill's decisions; hexagons are forks the owner decides. Nodes 9-13 and 20 are
unused; the handover is `H`.

```mermaid
flowchart TD
  F["1 Findings arrive: the owner runs the skill, or a review returns more than four"]
  T{"2 Every tree committed?"}
  Q1{{"3 Something objects to committing: owner decides"}}
  B["4 Purpose (documents only); the walls; cluster by cause; the blind sorter launches; blame every finding: fixes on fixes?"]
  S["5 Sort the clusters: two sorters, one blind — group, what settles it, level; arbitrate conflicts"]
  R{"6 Look back at the previous round; route"}
  Q2{{"7 In doubt: owner picks the category — which of these is it?"}}
  L["8 Land settled defects both sorters agree on, red first, outside the plan's reach"]
  H(["H Hand the round to ez-plan in this session: /ez-plan --round RECORD"])
  D["14 Deposition, from memory; evidence pack starts"]
  G{{"15 Owner: what it must guarantee"}}
  Y["16 Two blind lens readers"]
  TR["17 Triager writes the report"]
  M["18 Easy moves written to the record"]
  E(["19 Stop: nothing applied that the owner did not rule on"])

  F --> T
  T -- "clean, or in-flight work committed and the owner told" --> B
  T -- "something objects" --> Q1
  Q1 -- "every tree now clean" --> B
  Q1 -- "not clean" --> E
  T -- "anything unusual in git status: aborted, told" --> E
  T -- "git does something unexpected: stopped, told" --> E
  Q1 -- "git does something unexpected: stopped, told" --> E
  B --> S --> R
  R -- "no fixes on fixes, no re-raise" --> L
  R -- "1 insufficient buildout" --> L
  R -- "3 over-reification: route recorded for ez-plan" --> L
  R -- "2 incoherent assumptions" --> D
  R -- "in doubt between categories" --> Q2
  Q2 -- "1 or 3" --> L
  Q2 -- "2" --> D
  L --> H
  D --> G --> Y --> TR --> M --> E
```

Nodes 2 and 3 are `references/shared.md` G1. Questions 3 and 7, and node 4's question on a Claude
Artifact, are about process; asking them before the deposition does not contaminate it. The only
question about the artifact is 15, under `references/diagnose.md`, *Diagnosis questions*; 18 writes
the easy moves to the record and asks nothing.

## The rules

**Entry**
- **E1.** The skill starts on its own only when a review returns more than four findings. At four
  or fewer the owner triages them, and runs the skill if they want help.

**Router**
- **R1.** Fixes on fixes is a relation with two ends — this round's findings landing in an earlier
  round's fixes — and both are checked.
  - **The findings' end.** Findings are a review of the work only where they came from one.
    Findings that are **new work against existing code** — a bug tracker's issues, a feature list,
    a report from outside the project — are not fixes on fixes whatever blame reaches. The round
    section of `sort.md` says which it was, in one sentence.
  - **The fixes' end.** A finding is fixes on fixes when blame on its lines, in the member that
    holds them, reaches a commit with a `Review-round:` trailer or a message saying it applied
    review findings, **and that commit wrote those lines** rather than only moving them. A commit
    whose diff deletes a line at one place and adds it at another did not write it. A
    `Work-plan:` commit is not a review fix.
  - **The owner's rulings are not fixes.** A commit that only records the owner's words —
    `owner.md`, `owner-late.md`, anything under a run's `RECORD`, a file of rulings — is not fixes
    on fixes, whatever its trailer or message says. A commit mixing a ruling with a fix counts only
    where blame reaches the fix.
- **R3.** The findings are numbered as received, and purpose is stated as `references/shared.md` S1
  says. The session finds the walls — `docs/rules/` (generated, where the project generates it:
  `references/codemap-workflow.md`, *The rules*) and each `CLAUDE.md`'s `## PRINCIPLES` — and
  clusters the findings by cause into `clusters.md`, ordering and adding only, and checks that every
  finding is in a cluster (`references/shared.md`, *Clustering*). Two sorters, one blind, sort the
  clusters: each is an item, split where a sorter reads two causes, put in a group, with what
  settles it and the level its fix decides at (`references/shared.md` L).
  - **The blind sorter** is launched before blame, as soon as `clusters.md` exists and purpose is
    stated. It sorts only — no blame, no purpose — and writes `sort-b.md` itself instead of
    returning its sort.
  - **One arbitrator breaks every tie in the round**, launched once, on three conflicts: whether a
    finding is valid, whether a cluster is one cause or two, and whether an implementation defect is
    isolated or a pattern. It settles validity for every tied item first, then the action axis — the
    covers split, and isolated versus pattern — skipping the action question on anything it
    invalidated.
  - Per tie, the arbitrator is given only the `sort-a.md` / `sort-b.md` entries covering that tie's
    findings; across ties, the union of those and nothing else of either reading. It says what it
    rested on per tie, and each ruling rests on evidence from the artifact, never on the other
    sorter's record across ties.
  - It may spawn its own reader **for depth, not for count**, reserved for a tie that needs a lot
    of code or docs read; one arbitrator is the default. The reader is launched under the same rules
    as any agent here (`references/shared.md` A), is given only what that tie was given, and its
    reply returns verbatim and attributed.
  - Every other disagreement is carried in `sort.md` verbatim, for `ez-plan` to settle.
- **R4.** No fixes on fixes and no re-raise from the previous round (`steps/4-route.md`, *Look
  back*) → land, then hand over. Otherwise one of the owner's three categories (2026-10-22), a round
  that follows a design change classified like any other:
  1. **Insufficient buildout** — *"We know what we were trying to do, but we missed something we
     are now aware of. Doesn't need a diagnose."* → land, then hand over; nothing asked.
  2. **Incoherent assumptions** — *"conflicting assumptions were baked into the code and no one
     decided them. Needs a diagnose."* → diagnose.
  3. **Over-reification** — *"We had a good idea, but it keeps breaking and creating exceptions
     that call for narrower rules, which inevitably conflict."* → land what is settled, then hand
     over with the route recorded as over-reification and its evidence; `ez-plan` opens on the frame
     break. Its signals are stated with their evidence, never against a threshold: fixed re-raises
     from the previous round; findings in the previous round's fixes where those fixes added a
     narrower rule, exception or guard; clusters piling on one question.

  In doubt between categories — including work left incomplete because it rests on a hole — tell
  the owner the disposition and let them pick the category (node 7). The question keeps its
  altitude, and its answer goes to `sort.md`. Each candidate opens on what would surprise the owner
  given their rulings (`references/shared.md` W), and none argues from the owner's having settled
  something ("each settled by you"): that the rules were ruled says nothing about whether the
  round has outgrown them (owner, 2026-12-01: *"One other place this surprise principle should
  apply is the route question too."*).

**Landing and handing over**
- **P1.** A fix lands before the handover only when both sorters called it valid and an isolated
  defect — never a pattern, which the plan settles — named what settles it and put it at level 6-8
  with no level-5 fork, disagree on none of it, it re-raises no declined or fixed finding and no
  previous ruling settles it, and it is outside the files, rules or sections any remaining item
  touches. Its check is red on the claim (`references/shared.md` T1), and a fix that grows past what
  settled it goes to the plan instead. A level-5 change always goes through a plan (the skill
  developer: *"Level 5 design changes should probably go through a plan"*). Anything that needed
  the arbitrator is marked **"don't fix early"**, like an item inside that reach, whatever the
  arbitrator ruled; so is a re-raise, declined or fixed, and an item a previous ruling settles, so
  that neither a ruling is overturned nor a fix that did not hold re-applied without the owner. Each
  lands in the member that holds its lines, under `references/shared.md` C with `Review-round:`, and
  is recorded in `sort.md`'s *what landed* (`references/shared.md` S2). Nothing reviews these fixes
  here: the owner does, after the work lands. In shared mode, independent bounded verification
  follows `references/codemap-workflow.md`; this is repair verification, not another review round.
- **H.** After landing, the skill hands the round to `ez-plan` **in the same session** — `/ez-plan
  --round RECORD`, passing on every `--spec` it was given, with any `--decisions` already copied to
  `RECORD/open-decisions.md` — and stops. `ez-plan` settles what it
  can, summarises it, decides with the owner whether anything is left for a plan, and plans,
  discusses or hands off. This skill writes no summary, asks no planning question, and writes no
  `plan.md` of its own.

**Diagnose** — `D1`-`D7` and the diagnosis questions are in `references/diagnose.md`.

**The unit, beyond the shared rules** (`references/shared.md` U). Node 2, blame, the checkpoint, the
evidence pack and the readers' windows cover every member; the report, earlier runs and earlier
reports live in the primary. **Each `--test` path goes only to the members that hold it**, at its
checkpointed head; a `--spec` path goes to a member holding it at its window base or head. A member
no `--test` names finds its own tests. A member has its own checkpoint tag and window. Uncommitted
changes are node 2's to commit and the checkpoint's to refuse (`references/diagnose.md` D6), and
`checkpoint.py` refuses anything unusual as `references/shared.md` U does.

**For a versioned Artifact:**
- **The replay.** Its versions are replayed into a fresh git repository in a temporary directory
  (`mktemp -d`), one commit per version, message its label or `unlabelled`. A version is dated by
  its publish time where the session holds one; otherwise by the nearest later time it holds,
  keeping the order, and that commit's message says `publish time not held`. That repository is
  `REPO` for blame, the evidence pack and the readers' window. No way to fetch past versions is
  assumed: the versions come from what the authoring session holds — files it published, its
  conversation, a handoff file — plus the live version from the Artifact tool's `read`. Using the
  session's own context as the source of the versions is not the transcript route. A version not
  held is named in `sort.md` as not held, the gap is noted in the next replayed commit's message,
  and it is treated like an unlabelled version. The replay's window base, where `--since` does not
  give one, is its first commit, v1, stated and not asked.
- **No tree.** Node 2 does not apply.
- **Fixes on fixes, per version**, from its label, the session's record or a handoff file; failing
  those, inferred from the versions and the context held. `sort.md` says per version which it rested
  on, inferred ones marked. Where an inferred call alone decides whether the round is fixes on
  fixes, it is put to the owner at node 4 as a process question, and the question, its
  `rests on:` line (`references/shared.md` Q3) and the answer go verbatim into `sort.md` under the
  round.
- **A settled fix** lands as a new published version of the same Artifact — read first, then
  published to its URL — its label saying it applies findings from the run (`references/shared.md`
  C).

## The files

`RECORD` is placed as `references/shared.md` K1 says, and committed or ignored as K2 says; for this
skill, record commits are also the only thing that may move a member's `HEAD` under a run
(`references/diagnose.md` D6).
**The report is written into the primary's working tree** — a `CLAUDE.md` override does not move it
— or `./POSTMORTEM-<YYYY-MM-DD>-<slug>.md` in the current directory on a versioned Artifact run outside
git.

"Never shown to" means the reader is not given the file and is told not to open it. Every reader
says where each of its claims came from; that is the check.

**1. A reading, verbatim.** Never shown to: the lens readers, except their own; the triager, the
findings, both raw sorts and `lookback.md`.
- `findings.md` (`references/shared.md` S2); `clusters.md`, the findings by cause.
- `sort-a.md` (the session's own sort), `sort-b.md` (the blind sort), `arbitration.md` (the
  arbitrator's reply, a heading per tie).
- `evidence/` and `evidence-summary.txt`; `lens-a.md`, `lens-b.md`.
- `lookback.md`, the re-raised findings' texts side by side (`steps/4-route.md`, *Look back*).

**2. The sort** — `sort.md` (`references/shared.md` S2). Never shown to: the lens readers, the blind
sorter, the arbitrator. This skill writes 7's answer verbatim in it, with the route and why, and
node 4's process question, its `rests on:` line and answer on a versioned Artifact.

**3. The owner's words, verbatim** (`references/shared.md` K3). The lens readers get `owner.md` and
nothing else of these. Answers after the lens readers launch and before the diagnosis ends go in
`owner-late.md`; 18's moves go to `open-decisions.md`; `ez-plan` asks them in a later session and
writes the answers to `owner.md`, whose freeze (`references/diagnose.md`) lasts until the diagnosis
ends. Node 3 is preflight and is written nowhere.

**4. A deliverable.** `deposition.md` (14), the report (17). The lens readers never see the
deposition.
