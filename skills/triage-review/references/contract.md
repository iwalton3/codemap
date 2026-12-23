# The contract

What `triage-review` is for, its flow, what it writes and who may never see what, and where each of
its rules is. **Each rule is written once**, in the file the index names, and other files cite it by
ID. Where another file describes a rule differently, the rule's own file is right. The rules shared
with `ez-plan` are in `references/shared.md`, which wins over anything here.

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
question about the artifact is 15, under `references/diagnose.md`, *Diagnosis questions*; 18 asks
nothing.

## Where each rule is

| rule | what | file |
|---|---|---|
| `E1` | when it starts on its own | `SKILL.md` |
| `R1` | what counts as fixes on fixes | `steps/1-blame.md` |
| `R3` | two sorts of the clusters, one blind | `steps/1-blame.md` |
| `R4` | the route | `steps/4-route.md` |
| `R5` | the arbitrator (part of `R3` until 2026-12-21) | `steps/4-route.md` |
| `P1` | what lands before the handover | `steps/5-land-and-hand-over.md` |
| `H` | the handover to `ez-plan` | `steps/5-land-and-hand-over.md` |
| `D1`-`D7` | the diagnosis route, and its questions | `references/diagnose.md` |

The sorting rules both sorts follow are `prompts/sorter.md`, and a round on a versioned Artifact is
`references/claude-artifact.md`.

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
