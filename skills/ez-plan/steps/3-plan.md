## Settle, second pass

Measure every item `RECORD/decisions.md` marks *to measure* — count the sites, read the code, run
the check — and move it into the log or the decisions left (`references/contract.md` Z14). Ask
nothing yet. This runs for Plan with Questions and Plan with Artifact alike.

## The questions

Ask the decisions `RECORD/decisions.md` left for the owner, and the planning questions
(`references/contract.md` Z10): what counts as critical, acceptance, taste and missing requirements,
the goal, and timing where review of the unit has run long. Nothing in the decision log is asked
or printed here: the log goes in the plan, and the owner reads it as the final summary after the
coherence check (`references/contract.md` Z14). Under express mode, the goal is asked as
`references/shared.md` M says. Skip a question only where a discussion — on a planning-only
conversation, the one before `/ez-plan` ran included (`references/contract.md` Z9) — clearly and
unambiguously ruled it.

A fork's deciding fact that is cheap to measure is measured and stated, not asked; a costly one is
named, with the spike or measurement offered as an option (`references/contract.md` Z14). The frame
break is always asked, with any measurement stated in it.

Draft the batch, check it against Z10's four checks and `references/shared.md` Q1-Q4, write the
`rests on:` line of each question whose recommendation or options rest on facts and run its checks
(`references/shared.md` Q3), then ask with `AskUserQuestion` (in shared mode, `references/codemap-workflow.md` *Asking* says
how the answer is recorded), at most four per call, the ones that shape the plan first — or, where
their context is too large for a picker, ask them in text, and the whole text is the question,
recorded marked as asked in text (`references/shared.md` Q1). Each option carries its consequences and
what choosing it covers up. Write every question, its line and its answer verbatim to
`RECORD/owner.md`, and say what you decided instead of asking.

## Plan with Artifact

The same decisions and planning questions, on a page (`references/contract.md` Z15).
**`page.html` at this skill's root (`SKILL_DIR/page.html`) is that page**: copy it, write
`decisions.json` in the shape its header comment gives — the decisions left with their options and
costs, `dependsOn` where one waits on another, the rules to raise first, the planning questions as
`questions` (the goal, unless `references/shared.md` M leaves it unasked; what counts as critical, a
suggestion's scope, an item not correct as written, timing where review has run long — any reading
of yours marked as yours), and the decision log by area — and publish the page with
the JSON as a supporting file and `capabilities: {db: {}, user: {}}`. The page orders decisions by
ladder position, then consequence, nests dependents under what they depend on, and keeps the log
collapsed below with a *Problem* button per item. Change the page only where a run shows it wrong.
Before it is published, each card and question card has its `rests on:` line written to
`RECORD/owner.md` and its checks run (`references/shared.md` Q3), and the JSON is copied to
`RECORD/decisions-r<n>.json`, `<n>` its `round`: the page fetches it as `decisions.json`, which
each republish overwrites, so the copy is what keeps each round's page recoverable.

**Yield while it is open**, and talk about it when asked. Marks land in the page's `marks/<id>`
documents. When the owner says the pass is done: read the
marks with `ArtifactData`, resolve each `by` (the id `data/users/me` resolves to is the owner, whom
`profiles` does not list; any other id by its `profiles` action), and write the round to
`RECORD/owner.md` verbatim, as chat questions are — each card's question and options, the option
picked by its label, the owner's words, and who answered (the *Answering for* box where it is
filled). A logged item marked a problem becomes a decision.
Then add what the answers raised, hide what another answer settled with the reason in `hidden`,
raise `round`, and republish to the same page; marks persist. When nothing is open, go on to the
plan.

## The plan

**One plan** (`references/contract.md` Z4), written to `RECORD/plan.md`. It covers every design
defect, assumption, defect pattern, disputed item and open decision (`open-decisions.md`), and its
goal is the owner's:

- the decision log from `RECORD/decisions.md`, each item with what settled it and its check, and
  the owner's decisions with their answers — grouped by area for reading, not by finding;
- a defect pattern without a fork is fixed where its cause is; one with a fork carries the owner's
  pick;
- group-1 items inside the plan's reach, and relevant suggestions, are inputs, not requirements;
- it names its run at its head (`references/shared.md` C), says what already landed, and lists what
  was decided instead of asked, each with its reason;
- every check an item adds is red on the claim (`references/shared.md` T1), and an item adding a
  recurring step — a verifier, a review round — states its agent cost per use; a one-off launch
  carries none;
- where its goal says what success looks like — a cost, a count, how a real case behaves — it names
  the check that measures it, on a real case where one exists, and makes running that check the last
  step before the work is merged, installed or called done. Work that has not run it reports the goal
  as unmeasured, never as met. (A plan whose stated success was "one verifier run per round" merged
  without the check, and its first real round took seven.)

**First, the log form** (`references/contract.md` Z12): where settling left the owner no decision,
write the plan yourself as the decision log and launch no drafter.

**Otherwise, who drafts** (`references/contract.md` Z9):

- **You draft it** where this session is fresh or early, started on a handoff, or is a
  planning-only conversation, whatever its length (`references/contract.md` Z9). Incorporate the
  owner's answers yourself.
- **A drafter drafts it** where the plan comes after concrete work in this session. Launch it with
  `SKILL_DIR/prompts/drafter.md`. Its open choices come back as draft questions: check them like
  your own, ask what survives in your own words, write the answers to `RECORD/owner.md`, and send
  them to the drafter with `SendMessage`. It revises its own plan; do not edit `plan.md` around it.

## The coherence check

Launch one agent with `SKILL_DIR/prompts/coherence.md`. Fix in the plan what can be fixed — through
the drafter where there is one — and append, with a summary, anything it cannot address. **A plan
item that contradicts a recorded measurement is never fixed in the plan**: put it to the owner as a
level-5 fork before the plan is shown — build it anyway, or drop the direction — each with its cost,
its `rests on:` line written and its checks run first (`references/shared.md` Q3).

**Then the final summary** (`references/contract.md` Z14). Once its fixes are applied, or at once
on a null report, `SendMessage` the same coherence agent the second message in
`SKILL_DIR/prompts/coherence.md`, its brackets filled with the `owner.md` and `owner-late.md` paths
of the unit's prior runs (`references/shared.md` K5) and this run's `RECORD/owner-late.md`, where a
diagnosis wrote one — or, where it last ran more than about five
minutes ago and you judge a fresh agent cheaper, launch one (the Delegate Model) with the prompt's standalone
form. It writes the final summary — what would surprise the owner given their rulings
(`references/shared.md` W), and any side effect of this run's answers on an earlier ruling that
was not in front of the owner (`references/contract.md` Z14 item 3) — with a `rests on:` line for
each entry it names, checks it has run
(`references/shared.md` Q3). Reopen as a decision any decision it reports failed before anything
is shown; a side effect it reports failed is dropped (`references/contract.md` Z14 item 4). Place
and record it as `references/contract.md` Z14 item 6 says: in `plan.md` under the
run's name line, headed as your text with the line telling its reader to build from the plan's
items, through the drafter where there is one, and verbatim in `RECORD/owner.md`, headed as your
text. Show the plan to the owner with the final summary at the end of your message, then
the prompt that executes it (*Executing in a fresh session*, below); ask nothing, complete the
choice line (`references/contract.md` Z8), and **stop**: this is the veto for every owner, express
mode included (`references/shared.md` M). Write any reply to `RECORD/owner.md` when it comes. If the plan changes
after this, the coherence check does not rerun: rewrite the summary on the revised plan, rerun its
checks and show it again. A run nobody is there to answer, and a reopened plan's second summary,
go where Z14 item 6 says.

## Executing in a fresh session

The final summary's message ends on the prompt that executes the plan in a fresh session
(`references/contract.md` Z4), as one fenced block with nothing else inside, `RECORD` written out as
an absolute path:

```
Let's implement <RECORD>/plan.md.
```

Say to run `/clear` first. Executing in this session instead is the owner's to ask for.

## The handoff

Write `RECORD/handoff.md` (`references/contract.md` Z13, `references/shared.md` K4), or append to it
where this run already has one. At its head: that it is resumed with
`/ez-plan --resume RECORD/handoff.md`; that it is deleted once the plan is implemented; and that it
should be cleaned up too where the work is done without a plan ever being written. Do not
write the procedure into it; the resumed session loads this skill.

Tell the owner its path and that command, complete the choice line, and **stop**.
