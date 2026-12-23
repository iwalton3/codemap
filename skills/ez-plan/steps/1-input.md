Read `SKILL_DIR/references/codemap-workflow.md` at entry if not already read. Its capability and record-identity rules apply before publishing or consuming authority.

For a versioned Artifact unit outside git, preserve its existing absolute current-directory
RECORD and artifact URL/version identity. Skip the git resolver; never use the temporary replay's
common directory as this run's durable record. This exception is only the existing Artifact route.

## Which input

**Z1. Inputs.** Exactly one of these, read from the arguments:

1. **A handoff** (`--resume <path to handoff.md>`), written by an earlier `ez-plan` session.
   `RECORD` is the path's parent directory. Read `handoff.md`, then `sort.md`, `decisions.md`,
   `owner.md` and any `open-decisions.md` and `lookback.md` by the paths it names, and every
   `--spec` path it names. The unit is `sort.md`'s round section.
2. **Anything else**, called *a todo list* in the rest of this skill — a todo list, the session's
   items, or diffuse context: a file, pasted text, or what this session already holds. The owner
   reads every item. Establish the unit from the work and say it (`references/shared.md` U), with
   the logical unit of work — a branch, a ticket or a feature group — said the same way, correctable
   and not a question (`references/shared.md` S2). `RECORD` is created after the tree survey below,
   under `plan/` (`references/shared.md` K1), with a slug chosen from the work.
3. **A `triage-review` round** (`--round <RECORD>`), sorted by two sorters and an arbitrator, and
   handed over in this session after its settled fixes landed, or named in a diagnosis relay for a
   later one. Read `RECORD/sort.md`, `RECORD/owner.md`, and `RECORD/open-decisions.md` and
   `RECORD/lookback.md` where they exist, and every `--spec` path passed with it. The unit is
   `sort.md`'s round section.

   `open-decisions.md` holds any open decisions the session carried (`triage-review`'s
   `--decisions`), and any easy moves a diagnosis wrote, each with its `rests on:` line where it has
   options, under a heading naming the report. **Where there are moves**, read the report's §2, §3,
   the opening of §5 and the three kill conditions, never the whole file, as the frame the round's
   items are planned under, and judge nothing in them. The moves are just more decisions, planned
   with the `sort.md` items as one whole picture under that frame; `references/settling.md` Z14
   orders them and keeps a move out of the log.

With `--resume`, any other argument is a declared no-op; `--test` and `--since` are on every input.
Say so rather than dropping one silently.

For git runs, on `--resume`/`--round`, validate the retained absolute `RECORD` with
`python3 SKILL_DIR/scripts/run_record.py --repo REPO --skill ez-plan --record RECORD --resume`
before consuming any codemap ID or owner authority. For a new run after the tree survey, use
`python3 SKILL_DIR/scripts/run_record.py --repo REPO --skill ez-plan --slug <date-slug>`;
add `--record <explicit skill destination>` where instructed, and retain the returned absolute path.
A legacy run without a manifest needs an explicit ownership check before adopting it; do not
silently create a manifest around another repository's records.

## The tree

Run `references/shared.md` G1 on every member before anything else, whichever input this is: a
discussion may land fixes, and a committed record needs a clean tree. Where it commits in-flight
work on a handoff, append that commit to `sort.md`'s round section under its member, marked as a
resume-time commit no review covered; on a todo list, it is the member's in-flight commit in the
round section you write below.

**On a versioned Artifact round** there is no tree: check the replay path `sort.md` names instead, and
stop as `references/shared.md` U says if it is gone.

Commit the record as it is written where it is in the working tree (`references/shared.md` K2).

## The walls

Find what already decides fixes in this unit: `docs/rules/INDEX.md` and the area docs it points to,
and the `## PRINCIPLES` section of each `CLAUDE.md` in scope, the user's global one included. Where
the project generates `docs/rules/`, regenerate it first, every round and on `--round` too, whether
or not it is there: `references/codemap-workflow.md`, *The rules*. Note each path, or `none`.
Settling cites them. On `--round`, use the list in `sort.md`'s round section; where it has none,
find them as above.

## The sort, on a todo list only

**Is this a planning-only conversation** — one solely about planning this work, with no unrelated
work or code review before it? Measuring is still planning. If it is, read
`references/planning-only.md` now: it says what to write before the sort. If not, don't open it.

**Z2. The todo list's sort.** The session sorts alone; there is no blind sorter and no arbitrator,
which is what `triage-review` buys.

1. **Itemize** the input into `RECORD/findings.md` (`references/shared.md` S2), numbered as
   received. Where it was diffuse — a discussion, things mentioned in passing — say at its head that
   you itemized it, so the owner can see what you took to be an item.
2. **Sort** into `RECORD/sort.md`: deduplicate, group, and give each item with sites its command,
   what settles it and its level — as `SKILL_DIR/../triage-review/prompts/sorter.md` defines them,
   or `references/shared.md` L where that file is not installed. Measure what can be measured to
   place an item in its category rather than argue it. What would only decide between fixes is
   measured later, when the items are settled. A work item is wanted work, not a reviewer's
   proposal, so it goes in one of four categories rather than the five groups:
   1. **Mechanical** — one correct, obvious way to do it; isolated or a pattern, as group 1.
   2. **Requires additional design** — a decision, a requirement or an assumption stands between the
      item and the work: groups 2 and 3 together.
   3. **Suggestion** — the item may be worth doing; **the plan decides its scope**. Unlike a review's
      design suggestion, it is not set aside.
   4. **Not correct as written** — not correct or accurate as written: say why, as a group-5
      refutation does. It is **mentioned to the owner** in the summary, and **still needs their
      ruling** — dropped, or restated as work — with the planning questions (`steps/3-plan.md` Z10).

   Elsewhere in this skill, groups 1, 2-3, 4 and 5 read as these four in order.
3. **Write everything `references/shared.md` S2 lists**, because a later `--resume` recovers the
   unit from it: that one sorter sorted it and the owner reads every item, the round with the unit
   and each member's in-flight commit, the sentence of counts, carried sentences and `Uncovered:`.
4. **Land nothing** before the owner rules: autonomy to fix a worklist is `triage-review`'s, and only
   for findings two agents sorted.

Next: `SKILL_DIR/steps/2-opening.md`.
