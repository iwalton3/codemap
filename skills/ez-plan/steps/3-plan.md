## Settle, second pass

Run the second pass of `references/settling.md`: measure every item `RECORD/decisions.md` marks *to
measure* and place it, before anything is put to the owner.

**Where that leaves the owner no decision**, the plan takes the log form (Z12, below); the goal is
still asked. **Where the owner picked Plan with Artifact**, go to `SKILL_DIR/steps/page.md`, with the
planning questions below as cards on it.

## The questions

Ask the decisions `RECORD/decisions.md` left for the owner, and the planning questions.

**Z10. The planning questions** are asked when planning begins, in whichever session:
- what counts as critical, in the owner's words, offered as concrete cases;
- acceptance, taste and missing-requirement questions;
- on a todo list, the scope of each suggestion and a ruling on each item not correct as written;
- a sorter disagreement settling could not settle;
- the goal, verbatim, where a derived goal is marked as the session's and offered for correction;
  under express mode it is asked as `references/shared.md` M says;
- **timing**, where review of this logical unit of work (`references/shared.md` S2) has run long: it
  has had three or more `triage-review` rounds, this one included where it is one, or more than a day
  has passed since its first round began — measured from that round's record: its earliest commit's
  time where the record is committed (`references/shared.md` K2), else its `findings.md`'s mtime. Say
  how many rounds and since when, then ask whether time now bounds the scope and, if it does, where
  the line falls. It is asked once per unit; a later run on the unit takes the answer its prior
  records hold (`references/shared.md` K5).

Skip a question only where a discussion — on a planning-only conversation, the one before `/ez-plan`
ran included — clearly and unambiguously ruled it; an ambiguous or partial answer does not discharge
one. Nothing in the decision log is asked or printed.

**Draft every question of a batch before asking any**, and check the draft against
`references/shared.md` Q1-Q4 and these. **Every question, the design decisions included:**
1. Can a group of them be answered by one rule or principle? Ask about the rule instead.
2. Where is a downstream conflict or an invented requirement likely? Ask about those on their own,
   even where the answer looks obvious.

**The planning questions only**, never a decision settling left for the owner: a design fork is
factored by the two above and never bulk-decided by these.

3. Is there one clear and unambiguous answer to this question? It is not a question: decide it at its
   level and log it (`references/settling.md` Z14). A recommended answer the owner would pick is a
   level-7 decision, not a wall.
4. Would a different answer change what gets built or checked? If not, don't ask: decide it, and say
   what was decided.

Write the `rests on:` line of each question whose recommendation or options rest on facts and run
its checks (`references/shared.md` Q3). Then ask with `AskUserQuestion` (in shared mode,
`references/codemap-workflow.md` *Asking* says how the answer is recorded), at most four per call, the
ones that shape the plan first. Put the context each needs in the question itself; where it won't
fit, a set of many questions goes on the page, that set alone (`SKILL_DIR/steps/page.md`), and a few
are asked as plain text (`references/shared.md` Q1). Each option carries its consequences and what
choosing it covers up. Write every question, its line and its answer verbatim to `RECORD/owner.md`,
and say what you decided instead of asking.

**Back to discussion**, from the picker or the page: where a decision does not fit multiple choice,
the answers start refining each other, or the owner answers a question with a question or from a level
above it, write the answers so far to `owner.md` and move the round back into discussion
(`SKILL_DIR/steps/discuss.md`), opening on what the owner's answer asked.

Wherever the owner's words — an answer to a question, a mark on the page or a discussion — send
work out as a spike or to a card, append *spiked out to* or *parked to* to this run's journal entry
(`references/journal.md` K6), any condition kept verbatim.

## The plan

One plan (`steps/2-opening.md` Z4), written to `RECORD/plan.md`. It covers every design
defect, assumption, defect pattern, disputed item and open decision (`open-decisions.md`), and its
goal is the owner's, in their words:

- the decision log from `RECORD/decisions.md`, each item with what settled it and its check, and
  the owner's decisions with their answers — grouped by area for reading, not by finding;
- a defect pattern without a fork is fixed where its cause is; one with a fork carries the owner's
  pick;
- group-1 items inside the plan's reach, and relevant suggestions, are inputs, not requirements;
- it names its run at its head (`references/shared.md` C), says what already landed, and lists what
  was decided instead of asked, each with its reason;
- every check an item adds is red on the claim (`references/shared.md` T1): shown so while drafting
  where *What is tried while drafting* (below) calls for it, and otherwise by the build. An item
  adding a recurring step — a verifier, a review round — states its agent cost per use; a one-off
  launch carries none;
- where its goal says what success looks like — a cost, a count, how a real case behaves — it names
  the check that measures it, on a real case where one exists, and makes running that check the last
  step before the work is merged, installed or called done; the journal's closing step follows it.
  Work that has not run it reports the goal as unmeasured, never as met.
- it ends on the journal's closing step, as `references/journal.md` K6 gives it, with the journal's
  path written out.

**What is tried while drafting.** Run code only where the plan depends on the result: a fix that may
not work, a choice between designs, or two changes that interact. For a settled fix, write its check
as the command and what it should say before the fix and after, mark it *not run*, and leave it to
the build, which shows it red before making the fix. Don't break code to prove a settled item's test
can fail: write down the break to make. An item whose check nobody can say how to turn red, or that
rests only on its own check and nobody has seen that check fail, is not settled, so try that one. A
check that was run says what it printed. The plan's reader loads no skill, so near its head the plan
says: before making a fix, write its check if it does not exist yet and watch it fail for the reason
the plan gives (finding no test is not a failure); where the plan names a break to make, make it,
watch the test fail, and restore the code; and where a check does not fail as written, find out why
before going on.

**Z12. The log form.** Where settling left no decision for the owner — read from `decisions.md`,
never from your own impression of the round — the plan is the decision log alone. Write `plan.md`
yourself and launch no drafter: per item the sites, the command, the fix, what settled it, and its
check (`references/shared.md` T1), grouped by area, with the head's line on checks not run, then the
closing step. Where unsure, launch the drafter. The coherence check still runs, and the final
summary is still written.

**Z9. Who drafts**, otherwise:

- **You draft it** where this session is fresh or early, in your own judgement of its length; always
  on a handoff; and on a planning-only conversation, whatever its length. Incorporate the owner's
  answers yourself.
- **A drafter drafts it** where the plan comes after concrete work in this session, a triage round's
  included: what it buys is independence from priors this session picked up. Launch it with
  `SKILL_DIR/prompts/drafter.md`. Its open choices come back as draft questions: check them like
  your own, ask what survives in your own words, write the answers to `RECORD/owner.md`, and send
  them to the drafter with `SendMessage`. It revises its own plan; nobody edits `plan.md` around it.

Each `--spec` path its member holds goes to the drafter and the coherence check as a written
criterion, never a source of plan items. **Only the planner writes `plan.md`**: the planning session
may revise it, from the coherence check and the owner's feedback, until it is finalised
(`references/shared.md` K3); the session executing it does not.

## The coherence check

One check, whoever drafted. Launch one agent with `SKILL_DIR/prompts/coherence.md`. Fix in the plan
what can be fixed — through the drafter where there is one — and append, with a summary, anything it
cannot address. **A plan item that contradicts a recorded measurement is never fixed in the plan**:
put it to the owner as a level-5 fork before the plan is shown — build it anyway, or drop the
direction — each with its cost, its `rests on:` line written and its checks run first
(`references/shared.md` Q3).

## The final summary

**Z16. The final summary** is what the owner reads of the log, and it is the veto. The coherence agent
writes it, by `prompts/summary.md`, the one home of what it selects, how it checks each entry and what
form it takes: pass paths, and do not restate its rules. That file is the agent's to read, not yours.

1. **When.** Once the coherence check's fixes are applied, or at once on a null report, `SendMessage`
   the same coherence agent the message below — or, where it last ran more than about five minutes ago
   and you judge a fresh agent cheaper, launch one (the Delegate Model) with the same message. A plan changed
   after this does not rerun the coherence check: rewrite the summary on the revised plan, rerun its
   premise checks, record it and show it again.

   > The plan is final. Follow `<SKILL_DIR>/prompts/summary.md` verbatim: it is your whole procedure,
   > and this message adds only paths.
   >
   > - the plan: `<RECORD>/plan.md`
   > - this run's rulings, verbatim: `<RECORD>/owner.md`
   > - this run's late answers: `<RECORD>/owner-late.md, or "none">`
   > - the owner's rulings from the unit's prior runs: `<each prior run's owner.md and owner-late.md
   >   path (references/shared.md K5), or "none">`
   > - the sorted items: `<RECORD>/sort.md`
   > - the decision log and the owner's decisions: `<RECORD>/decisions.md`
   > - open decisions the round brought: `<RECORD>/open-decisions.md, or "none">`
   > - what already decides fixes in this project: `<the docs/rules/ paths and the CLAUDE.md files with
   >   a PRINCIPLES section, or "none">`
   > - the rules both planning skills share: `<SKILL_DIR>/references/shared.md`

2. **Failed premises.** Its reply carries a `rests on:` line below the summary for each entry, its
   checks run. A decision reported failed is not summarised as decided: reopen it as a decision before
   anything is shown. A side effect reported failed is dropped: it stays only under the recorded
   checks, blocks nothing and is never reopened, since nobody decided it.
3. **Where it goes**, its lines with it — recorded, not shown:
   - **In `plan.md`**, under the run's name line, headed as the session's text, with one line telling
     its reader to build and document from the plan's items, never from the summary's sentences — that
     reader opens `plan.md` from the paste line and never reads this skill. The `rests on:` lines go
     directly under it, beneath a line marking them as the checks behind it. Through the drafter where
     there is one.
   - **In `RECORD/owner.md`**, verbatim, before it is shown, headed as the session's text so that no
     later summary and no `ez-assess` run reads it as a ruling. Any reply to it is appended when it
     comes, before executing the plan seals the record (`references/shared.md` K3). A reopened plan's
     second summary follows the first.
   - **A run with nobody to answer** writes it to `plan.md` only and puts nothing in `owner.md`. A
     decision whose premise failed goes there as an open decision marked as a failed premise, above
     the summary's heading and outside it, as a plan item, and the plan is not executed past it until
     someone answers.

   Nothing lists what the summary left out.
4. **Shown.** Show the plan to the owner with the summary at the end of your message, without its
   `rests on:` lines, followed only by the prompt that executes the plan (below). Ask nothing,
   complete the choice line and the journal (`steps/2-opening.md` Z8), and **stop**: this is the veto
   for every owner, express mode included (`references/shared.md` M).
5. **The reply.** A reply objecting to it is a veto. An objection to a side effect reopens the answer
   behind it as a decision before the plan executes, put with both rulings' texts
   (`references/shared.md` Q1). Silence, or a reply that lets it pass, leaves a side effect **not ruled
   on**: nothing is marked superseded (`references/shared.md` K3), both rulings stay live, and the
   plan still executes.

## Executing in a fresh session

The message ends on the prompt that executes the plan in a fresh session, as one fenced block with
nothing else inside, `RECORD` written out as an absolute path:

```
Let's implement <RECORD>/plan.md.
```

Say to run `/clear` first. Executing in this session instead is the owner's to ask for, and no test
decides it, under express mode too.
