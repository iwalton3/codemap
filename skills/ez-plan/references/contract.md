# The contract

What `ez-plan` is for, its flow, what it writes, and where each of its rules is. **Each rule is
written once**, in the file the index names, and other files cite it by ID. Where another file
describes a rule differently, the rule's own file is right. The rules shared with `triage-review`
are in `references/shared.md`, which wins over anything here.

## What it is for

It turns sorted work into one checked plan, and puts to the owner only the decisions that are
theirs: each broken down into an approachable chunk, its consequences already analysed, put at the
altitude the owner rules at (`Q3`). **Who decides follows the ladder** (`L`): what a rule, a
principle, a sibling or a check already settles, the agent decides and logs; what nothing settles,
and every level-5 fork, goes to the owner. The plan has value unread: it is the checked log of what
is done and why. It never reviews its own work.

## The flow

Diamonds are the skill's decisions; hexagons are forks the owner decides. The opening's
recommendation and the planning questions are asked inside their nodes and not drawn. Discuss
First is an interrupt inside the opening, not a node.

```mermaid
flowchart TD
  I["1 Input: a triage round, a todo list or session items, or a handoff"]
  T{"2 Every tree committed?"}
  S["3 Todo list or session items only: itemize and sort, one sorter"]
  D["4a Settle, first pass: classify from the sort by level; what needs measuring waits"]
  X["4 Summary: a head (what we're building, what went wrong or is planned), a reference (what was decided, the decisions left), a close"]
  N{"5 Anything left for a plan?"}
  O{{"6 Opening: Discuss First / Plan with Questions / Plan with Artifact / Plan Later"}}
  P(["7 Plan: settle the rest by measuring, the decisions put, draft, coherence check, final summary shown, then the paste line; stop"])
  H(["8 Handoff written; path and resume command given; stop"])
  E(["9 Stop"])
  I --> T
  T -- "clean, or in-flight work committed" --> S
  T -- "clean, or in-flight work committed; not a todo list" --> D
  T -- "not clean, or git does something unexpected" --> E
  S --> D
  D --> X --> N
  N -- no --> E
  N -- yes --> O
  O -- "plan with questions or with an artifact" --> P
  O -- "plan later" --> H
  H -. "a new session, later: /ez-plan --resume RECORD/handoff.md" .-> I
```

## Where each rule is

| rule | what | file |
|---|---|---|
| `Z1` | the inputs | `steps/1-input.md` |
| `Z2` | the sort of a todo list or a session's items | `steps/1-input.md` |
| `Z3` | the opening summary | `steps/2-opening.md` |
| `Z4` | one plan, and whether anything is left for one | `steps/2-opening.md` |
| `Z5` | the opening's options and which to recommend | `steps/2-opening.md` |
| `Z6` | Discuss First is a breakpoint | `steps/discuss.md` |
| `Z7` | how a discussion ends | `steps/discuss.md` |
| `Z8` | the choice line | `steps/2-opening.md` |
| `Z9` | who drafts the plan | `steps/3-plan.md` |
| `Z10` | the planning questions, and the checks on every question | `steps/3-plan.md` |
| `Z11` | the fix-all guard | `steps/discuss.md` |
| `Z12` | the log form of a plan | `steps/3-plan.md` |
| `Z13` | the handoff | `steps/handoff.md` |
| `Z14` | settling: who decides each item | `references/settling.md` |
| `Z15` | Plan with Artifact, the page | `steps/page.md` |
| `Z16` | the final summary (part of `Z14` until 2026-12-21) | `steps/3-plan.md` |

## The files

In `RECORD` (`K1`): `findings.md` and `sort.md` on a todo list (`S2`); `decisions.md` (`Z14`), the
decision log and the decisions left for the owner; `decisions-r<n>.json` (`Z15`), each page
round's data; `owner.md` (`K3`), with each session's questions and rulings under a heading naming
the session — a picked option as its label, its text marked as not the owner's; `plan.md`, ending on
the journal's closing step (`K6`); `handoff.md` (`K4`).
