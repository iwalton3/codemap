## Settle, first pass

Read `references/settling.md` and run its first pass: every item that reaches the plan becomes a
logged decision of yours or a decision for the owner, in `RECORD/decisions.md`.

## The summary

**Z3. The summary**, for someone who has not read the input, in three parts: a head, a reference and
a close. Every line is something the owner can mark wrong. The owner reads the first and last lines;
the middle is usually skimmed, and the head sets the frame they answer the rest of the plan with, so
check the facts it rests on before they read it. On a handoff, summarise the state it carries and
what has landed since.

**The head**, in prose, as `ez-assess` writes its reports but for one kind of list: the governing
thought first; no ids, codes, finding numbers or `file:line`; things named the way the owner would
say them aloud. A list goes only under the cause that explains it: *"organized and actually
meaningfully grouped by a wider cause"* is what the owner wants from one, not *"a barrage of bullet
points"*.
1. **What we're building**: the unit's goal from its prior records (`references/shared.md` K5), a
   change from the previous round's shown as a change; on a unit's first round, the session's reading
   of it, marked as its own; on a document, what the artifact is for (`references/shared.md` S1).
2. **What went wrong, or what we're planning**, opening on what would surprise the owner given their
   rulings (`references/shared.md` W): design defects, assumptions and defect patterns as claims, not
   as a plan. On a large round, the state of the branch — the headline findings and the shape of what
   is wrong, general enough for a manager deciding the next sprint's direction and briefing an
   architect. **An empty set says so**: no design defects and no assumptions is said in as many words.
   **Where a carried sentence (item 8) ties several items to one rule or question nobody has decided,
   open on it instead**: in the owner's terms, what is undecided, which of the problems it explains,
   and what fixing them one at a time would do. Where none does, don't look for one and don't mention
   it.

**The reference**, marked as such; ids are allowed here.
3. What landed, one line each.
4. **What the agent decided** (`references/settling.md` Z14, the first pass), as counts per level,
   with those still *to measure* counted and every level-7 change named — an approved decision the
   plan changes — and **the decisions left for the owner**, one line each, in Z14's order, level-4
   ones marked for whoever holds them.
5. Counts per group; group 4's count and every suggestion worth attention; group 5 by refutation.
6. The sentence of counts about the input, verbatim.
7. Where sorters disagreed in substance, how it was settled — **reported, never asked here**.
   Arbitrated conflicts are reported with their outcome, not re-opened.
8. Carried sentences, verbatim, the one item 2 opens on included.

**On a todo list the reference lists every item**, its group and one line, because the owner reads
every item.

**The close**: the one thing that would most change how the owner answers, chosen by what would
surprise them given their rulings (`references/shared.md` W). Then the opening, in the same message.

## Is anything left for a plan?

**Z4. One plan.** This gates every ending: the opening is where the work goes, not whether there is
any. **If nothing is left, say so, write the choice line and the journal in one act (Z8, below), and
stop**: every item landed, or is group 4 or 5 on a triage
round, or the owner declined it in a discussion. An over-reification route's frame break
(`references/settling.md`) is always left. Otherwise there is one plan.

On a triage round, suggestions are excluded from planning by default: they are reported, and one
enters a plan only where it applies to the plan's goal or to its other items. On a todo list a
suggestion is a scope decision, so it is left for a plan.

## The opening

In the same message as the summary, recommend one option and say why, and what each option costs:
planning here buys independence from this session's priors where a drafter runs, but shares a
context that may already be long; the page lets the owner answer in any order and talk while they
do, but is a page to open and a round trip per pass; a new session is dedicated and resumable, but is
a second session to drive and carries only what was written down. Then put the options with
`AskUserQuestion`.

**Z5. The opening.** Four options, the name the picker's label and the line its description, not
restated beside the picker:
- **Discuss First** — *discuss before deciding what to do*;
- **Plan with Questions** — *answer the decisions here, a few at a time*;
- **Plan with Artifact** — *answer the decisions on a page, in any order, and talk while you do*;
- **Plan Later in a New Session** — *saves a file to allow you to plan in a fresh session whenever
  you're ready*.

**On a handoff Plan Later is dropped** — offering to hand off again at once is a loop — though the
owner may still ask for it after a discussion.

Recommend the first of these that fits. The session recommends and does not decide, except under
express mode, where the opening is not asked (`references/shared.md` M):
- **Discuss First** when a couple of turns would settle it, or the decisions don't fit options;
- **Plan with Artifact** when there are many;
- **Plan Later** when this session has run long, by its own judgement of its length — not on a
  handoff, and on a planning-only conversation by `references/planning-only.md`'s test instead;
- otherwise, **Plan with Questions**.

## The choice line

**Z8. The choice line.** Each `ez-plan` session writes one line in `RECORD/sort.md`, in two acts: the
opening choice **as soon as it is taken**, before anything else, yielding included; and the outcome
when the session ends — *planned*, *handed off*, *stopped with nothing left*, or `cancelled`. It
stands incomplete for the length of a discussion. Where nothing is left for a plan, the opening is
never offered and the line is written in one act: *stopped with nothing left*. An earlier session's
line is never overwritten. The session writes its journal entry (`references/journal.md` K6) with the
line's first act, and the same outcome to it with the second.

Then:
- **Plan with Questions**, or **Plan with Artifact** → `SKILL_DIR/steps/3-plan.md`, from the top.
- **Plan Later** → `SKILL_DIR/steps/handoff.md`.
- **Discuss First** → `SKILL_DIR/steps/discuss.md`, **before the first turn of the discussion**: it
  holds what still binds in one.
