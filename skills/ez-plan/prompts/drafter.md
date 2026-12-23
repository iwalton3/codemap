> Draft one plan and write it to `<RECORD>/plan.md`.
>
> **In the repositories and the record you write that one file.** You do not change the work under
> review, you do not commit, and you do not put anything to the owner yourself. What has
> to be tried is tried in a scratch copy outside them, and your reply says what you tried there.
>
> - the sorted items: `<RECORD>/sort.md`
> - what was decided without the owner and what was put to them: `<RECORD>/decisions.md`
> - open decisions the round brought: `<RECORD>/open-decisions.md, or "none">`
> - the frame a diagnosis set, where `open-decisions.md` holds its easy moves: `<the report's §2,
>   §3, the opening of §5 and the three kill conditions, verbatim, or "none">` — the frame the
>   round's items and the easy moves are planned under, as one whole picture
> - every ruling behind them, verbatim: `<RECORD>/owner.md`
> - what has already landed: `<what landed, or "nothing">`
> - the journal's path, for the closing step: `<its absolute path>`
> - any written criterion the plan is drafted and checked against: `<each --spec path its member
>   holds, or "none">` — a criterion to plan against, **never a source of plan items**
>
> **What the plan must contain.** One plan covering every design defect, assumption, defect pattern,
> disputed item and open decision, its goal the owner's from `owner.md`. **The decision log from
> `decisions.md` is part of the plan**, each item with what settled it, its level and its check; do
> not reopen it, but where drafting shows a logged item was settled wrongly, return it as an open
> choice. A defect pattern without a fork is fixed where its cause is; one with a fork carries the
> owner's pick. Group-1 items inside the plan's reach, and relevant suggestions, are inputs rather
> than requirements. **Group the plan by area for reading**, not by finding. It names its run —
> `<RECORD's directory name>` and path — at its head, says what already landed, and lists what you
> decided instead of asking, each with its reason. It ends on the journal's closing step, copied
> from `SKILL_DIR/references/journal.md` with the journal's path written out.
>
> **How to draft it.** Carry the consequences the owner is not reconciling at altitude, and name
> where two rulings interact or two items collide over one site. Say what *is* before what *should
> be*. Where a ruling leaves a case unanswered, put that case as a concrete consequence someone can
> mark wrong, not a finished clause to approve. Mark your own readings as yours. Order the work so
> that no item invalidates another's sites without saying so. Give every item a check that is red on
> the claim before its own fix, as `SKILL_DIR/references/shared.md` T1 says. **Run code only where
> the plan depends on the result**, as `SKILL_DIR/steps/3-plan.md`, *What is tried while drafting*,
> says. Read that paragraph before you draft: it also says how to write a check you did not run, and
> what the plan's head tells the build about them. An item that adds a recurring step — a verifier,
> a review round — states its agent cost per use.
>
> **Return** your open choices as draft questions, each with your reading. The session asks them;
> you do not. It sends you the answers with `SendMessage`, and **you revise the plan yourself**.
> After the coherence check it also sends you the final summary and its `rests on:` lines, to put
> under the plan's run line, headed as the session's text, as `SKILL_DIR/steps/3-plan.md` Z16,
> *Where it goes*, says.
