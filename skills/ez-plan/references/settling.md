# Settling

**Z14. Settling.** Every item that reaches the plan is either decided by the agent and logged, or
made a decision for the owner, by its level (`references/shared.md` L), in two passes. **Settling
asks nothing and records no ruling.** Its log is the agent's decisions; the owner's words are
collected only by the planning that follows — the questions, the page or the discussion — into
`owner.md`.

## First pass, before the summary

**From the sort alone** — on a planning-only conversation, from the sort and the record in
`RECORD/owner.md`, any ruling there counting as an owner ruling. Measure nothing yet: an item you
cannot place without a measurement is marked *to measure*. This is what the summary counts.

**On a handoff, keep `RECORD/decisions.md`** and settle again only what changed since it was
written: a ruling in `owner.md`, a commit touching an item's sites, a rule or principle added.

1. **On a triage round, reconcile the two sorts.** Where they differ only in group and neither
   called the item invalid, they agree: file it under the more cautious group. Where they differ in
   evidence, in what settles it, in level or in a fork, settle it from both readings' evidence
   together, as `sort.md` keeps them, never by picking a sorter. The raw `sort-a.md` and `sort-b.md`
   go to nothing downstream of the arbitrator.
2. **Decide and log** what the agent decides (below), each with what settled it, its level, and its
   check, red on the claim (`references/shared.md` T1).
3. **Make a decision for the owner** of the rest (below).

Write the result to `RECORD/decisions.md`: the log, by level, then the decisions left. Commit it as
the record is committed (`references/shared.md` K2).

## Second pass, once the owner picks a planning mode

Measure every item marked *to measure* — count the sites, read the code, run the check — and move
it into the log or the decisions left, before anything is put to the owner. Ask nothing yet. It runs
for Plan with Questions and Plan with Artifact alike; Discuss First and Plan Later do not wait on it.

## What the agent decides and logs

None of these is asked:
- an item at level 8 or 7 that a rule, a principle, a sibling or its own check settles — **every
  level-7 change named as one**;
- an item within a cited principle (6);
- a defect pattern with no level-5 fork, at every site or where its cause is;
- an arbitrated item, where the verdict settled what the arbitrator was asked. **The verdict settles
  only its tie** — valid or not, one cause or two, which sites — and a level-5 fork in the fix
  still goes to the owner;
- an item `sort.md` marks `settled by <run>'s ruling`, citing that ruling;
- an open decision a round brought (`open-decisions.md`, O1..On) that a rule, principle, sibling or
  check settles — but never a diagnosis's easy move (below).

**Between two fixes that both work**, the skill developer's tie-break, verbatim: *"Pick the fix that avoids
creating technical debt while also taking care not to do risky refactors unless they genuinely pay
off. If uncertain, measure and ask if still uncertain. Combinatorial complexity, addition of guards
especially away from the place they defend, and possible damage due to refactor blast radius all
risk creating debt."* Where it needs a measurement in the first pass, mark the item *to measure*.

A conflict with a level 1-3 rule makes the item, or the plan, wrong. It is never a question.

**The log is shown in `plan.md`**, which the owner is shown, and on the page collapsed below the
decisions (`steps/page.md` Z15); it is not printed in the session's message under a question asking
whether any of it is a problem. On a todo list the owner reads every item anyway, so it is listed in
the opening summary's reference too (`steps/2-opening.md` Z3), and nothing in it lands before they
have seen it. What they read of it is the final summary (`steps/3-plan.md` Z16). An item they name
at the final summary or on the page comes out of the log and becomes a decision.

## What the owner decides

In this order:
1. **A rule a finding refuted**, or whose falsifier it tripped.
2. **The frame break**, where `sort.md`'s route is over-reification (`triage-review`'s R4), a level-5
   fork: *why does this keep breaking?*, with the route's evidence and three options, each with its
   cost and none the default — scrap the design; re-rule a more global invariant; or neither, more
   effort at the sites. It is always asked: a measurement is stated in it, never put in its place,
   and where the fact that would inform it is costly, the spike or measurement joins the options.
3. **The rest:**
   - **a level-5 fork**, put as the fork: each option, what it costs, what depends on it. Recommend
     one where you have a reason to; it is still asked, however clear the answer looks;
   - **anything touching a level-4 rule**, marked for whoever holds it in the project's chain of
     command (where the project's rules are not written by hand, what they rule is drafted there in
     their words: `references/codemap-workflow.md`, *The rules*);
   - **an item nothing settles** after measuring;
   - **an item carried as "may overturn `<run>`'s ruling"**, and a fixed re-raise: each put with both
     texts from `lookback.md` written out (`references/shared.md` Q1), so the owner can mark a false
     match;
   - **an easy move a diagnosis wrote to `open-decisions.md`**: asked, or discussed where it is
     open-ended (`steps/3-plan.md`, *Back to discussion*), never logged. Where a rule settles it, the question names the
     rule: a diagnosis raised it, so *"the ruling system that would dismiss the questions diagnosis
     emits is under question"*;
   - **any other open decision** a round brought.

**The fact that decides a fork.** Where it is cheap to measure, measure it and state it instead of
asking — in the first pass, mark the fork *to measure*. Where it is costly, name the gap and offer
the spike or measurement as an option.
