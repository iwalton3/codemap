---
name: triage-review
description: Handle a review round's findings without starting a repair loop. It blames each finding for whether it lands in an earlier round's fixes, clusters them by cause, sorts the clusters with two sorters, one blind, and an arbitrator (implementation defect, design defect, assumption, design suggestion, or invalid with the reason — and what already settles each fix, and at what level of the owner's ladder), lands the defects both sorters agree are settled, each red first, and hands the rest to /ez-plan to decide with the owner — or, when fixes keep landing on fixes over a hole nobody named, diagnoses the loop into a report the owner can forward. Runs on its own when a review returns more than four findings; the owner can run it on any.
argument-hint: "[<path to the review output> | <reference to the findings>] [--since <last-known-good ref>] [--spec <path>]... [--test <path>] [--decisions <path>]..."
---

Findings carry assumptions. Applying a list nobody has ruled on rots the artifact: it drifts from
what it was for into a thing defending itself against review, and the next round finds the
patches. But a long round cannot be hand-sorted by the person who owns the intent, because they no
longer hold the implementation — and you do. **This skill is that translation, and it never starts
a loop:** it does not review its own fixes.

**E1. It starts on its own only when a review returns more than four findings.** At four or fewer the
owner triages them, and runs this skill if they want help. Findings from any source count:
`/code-review`, Codex, Copilot, PR comments, a bug report.

`references/contract.md` is this skill's flow and the index of its rules, each written once in the
file the index names; `references/diagnose.md` holds its diagnosis route's rules, and
`references/shared.md` the rules it shares with `ez-plan`. Read the contract and the shared rules
before step 1. A rule is cited by its ID and its file. **Planning is `ez-plan`'s**: this skill hands a
round over to it and stops (`steps/5-land-and-hand-over.md` H). **Run under Codex**, read
`references/codex.md` before step 1: launches use the Delegate Model, and questions become
a turn that ends on them, or a file the owner marks.

**Codemap mode is inert until it is reworked**: skip every codemap portion of this skill — this
file's codemap lines, `references/codemap-workflow.md`, and any step's shared-mode clause — and run
markdown-only. When it is live again: **at entry**, read
[references/codemap-workflow.md](references/codemap-workflow.md) for capability checks, durable IDs,
where questions go and independent verification.

**The arguments.** `--spec` reaches both routes: the diagnosis route's evidence pack reads it, and
`ez-plan` receives it as a written criterion. `--test` and `--since` are the diagnosis route's —
`--since` names a git member's window base — and are a **declared no-op** on a round that is handed
to `ez-plan`. Say so rather than dropping one silently. **`--decisions`** names a file of open
decisions the session was already carrying — lingering questions, not findings: they are copied into
the record, never sorted, and handed to `ez-plan` with the round; on the diagnosis route they wait
in `RECORD/open-decisions.md` with the diagnosis's easy moves. Resuming a plan is `ez-plan
--resume`, not an argument here.

The skill runs from the unit's **primary** member (`references/shared.md` U). `REPO` is a member's
repository root: where a step says `REPO`, it means each member in turn unless it names the primary.
`RECORD` is the run's directory (`references/shared.md` K1), under `triage/` unless **a `CLAUDE.md`
in scope names a destination for this skill by name**, created at step 1. `SKILL_DIR` is the
absolute base directory the skill loader printed when this file loaded. Every agent is launched as
`references/shared.md` A says, with every bracket, `SKILL_DIR`, `REPO` and `RECORD` substituted
before it is sent.

**The Delegate Model** is the model every agent this skill launches uses. On Claude Code it is the
user's currently selected model, unless that model is Fable; then use Opus. On Codex it is the
latest GPT Sol model, not Astra unless the user explicitly asks for it.

## Steps

Read each file when you reach it, not before. Each ends by naming what comes next. Open this skill's
files with the Read tool (under Codex, in parts): the shell cuts long output to a short preview, and
`references/shared.md` is past its limit.

1. `SKILL_DIR/steps/1-blame.md` — the tree, the record and the findings, purpose, the walls,
   clustering by cause, the blind sorter's launch, then blame every finding
2. `SKILL_DIR/steps/2-sort.md` — the first sort
3. `SKILL_DIR/steps/3-blind-sort.md` — collect the blind second sort
4. `SKILL_DIR/steps/4-route.md` — reconcile, look back at the previous round, route, write `sort.md`

No diagnosis:

5. `SKILL_DIR/steps/5-land-and-hand-over.md` — land the settled fixes, then hand over to `ez-plan`

Diagnosis route:

5. `SKILL_DIR/steps/diagnose-1-checkpoint.md` — checkpoint and scope, asking nobody
6. `SKILL_DIR/steps/diagnose-2-deposition-and-owner.md` — the deposition, then the owner
7. `SKILL_DIR/steps/diagnose-3-evidence.md` — the evidence pack
8. `SKILL_DIR/steps/diagnose-4-lens-readers.md` — two blind lens readers
9. `SKILL_DIR/steps/diagnose-5-triage-and-relay.md` — the triager's report, relayed

## Stop conditions

- **The Delegate Model is not available at a launch** → an outage
  (`references/shared.md` A). Never cut a reader either: two lens readers and the triager, every
  time.
- **Not a git repository** → blame has nothing to read; say "not a git repository" and stop. A
  versioned Artifact is the one exception (`references/claude-artifact.md`); a session transcript is not.
- **`/ez-plan` is not installed** at the handover → say so and stop: `sort.md` is complete and
  what landed is committed, so the owner can install it and run `/ez-plan --round <RECORD>`
  with every `--spec` this run was given.
- **The owner wants a recovery executed** → that is a separate ask, after they have read the
  report, and **where it is executed is theirs to say. There is no default**, except under express
  mode (`references/shared.md` M).
