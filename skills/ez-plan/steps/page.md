## Plan with Artifact

**Z15. The page.** The decisions and the planning questions (`steps/3-plan.md` Z10) go on an editable
page instead of into question batches. Two ways here:
- **the owner picked Plan with Artifact**: the page carries them all;
- **one set of many questions whose context won't fit a picker** (`references/shared.md` Q1), under
  Plan with Questions: the page carries that set alone, with `log` empty, without asking the owner
  to opt in, and with one line saying so and why. The choice line still says Plan with Questions.
  When the set is answered, go back to *The questions* in `steps/3-plan.md`, not on to the plan;
  later questions, those its answers raise included, go back to the picker where they fit. A later
  such set republishes to the same page with `round` raised and new card ids, since the page keeps
  each mark by its card's id and would show an old answer on a reused one.

**Build it.** `SKILL_DIR/page.html` is the page: copy it, and change it only where a run shows it
wrong. Write `decisions.json` in the shape its header comment gives:
- the rules to raise first, and the decisions left, each with its options, their costs and an empty
  box for the owner's words, `dependsOn` where one waits on another. The page orders them by ladder
  position, then consequence — so a level-4 decision shows above an over-reification round's frame
  break — and nests a dependent under what it depends on, marked;
- the planning questions as `questions` cards, the goal first unless `references/shared.md` M leaves
  it unasked, any reading of yours marked as yours;
- the decision log by area, which the page keeps collapsed below with a *Problem* button per item.

**Draft every card before any is shown**, and check them as `steps/3-plan.md` Z10 says: whether one
rule would answer several is asked of the design decisions too.

**Before it is published**, each card and question card whose options or recommendation rest on facts
has its `rests on:` line written to `RECORD/owner.md` and its checks run (`references/shared.md` Q3),
and the JSON is copied to `RECORD/decisions-r<n>.json`, `<n>` its `round`: the page fetches it as
`decisions.json`, which each republish overwrites, so the copy is what keeps each round's page
recoverable. Publish the page with the JSON as a supporting file and
`capabilities: {db: {}, user: {}}`.

**Yield while it is open**, and talk about it when asked. Marks land in the page's `marks/<id>`
documents. When the owner says the pass is done:
1. Read the marks with `ArtifactData`, and resolve each `by`: the id `data/users/me` resolves to is
   the owner, whom `profiles` does not list; any other id by its `profiles` action.
2. Write the round to `RECORD/owner.md` verbatim, as chat questions are — each card's question and
   options, the option picked by its label, the owner's words, and who answered (the *Answering for*
   box where it is filled). The page is a reading surface; the repo is the record.
3. A logged item marked a problem becomes a decision. Add what the answers raised, hide what another
   answer settled with the reason in `hidden`, raise `round`, and republish to the same page; marks
   persist. Repeat until nothing is open, then go on to *The plan* in `steps/3-plan.md`.
