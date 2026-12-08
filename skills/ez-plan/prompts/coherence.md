> Check one plan for coherence. It is not a hunt for new defects.
>
> **You are read-only. Write no file.** The planning session applies what you report.
>
> - the plan: `<RECORD>/plan.md`
> - every ruling behind it, verbatim: `<RECORD>/owner.md`
> - the sorted items: `<RECORD>/sort.md`
> - the decision log and the owner's decisions: `<RECORD>/decisions.md`
> - open decisions the round brought: `<RECORD>/open-decisions.md, or "none">`
> - what already decides fixes in this project: `<the docs/rules/ paths and the CLAUDE.md files with
>   a PRINCIPLES section, or "none">`
> - any written criterion it is to be checked against: `<each --spec path its member holds, or
>   "none">`
> - the rules both planning skills share, for what would surprise the owner (`W`) and the ladder
>   (`L`): `<SKILL_DIR>/references/shared.md`
> - where recorded measurements are indexed: `<the project's MEMORY.md, or "none">`,
>   `<docs/rules/INDEX.md, or "none">`, and `git log` over the files the plan touches
>
> Answer five questions: does the plan contradict itself, including against any ruling it records
> as settled, any criterion above, and any rule or principle it cites; does every critical item,
> design defect, assumption, defect pattern, disputed item and open decision map to a plan item or
> an explicit deferral; does any fix in the decision log sit at the wrong level — the same cause
> fixed at each site where it lives in one shared place, or a guard added away from what it defends;
> and where the goal says what success looks like, does the plan name a check that measures it and
> run that check before the work is merged, installed or called done; and does any plan item build
> a direction a recorded measurement ruled out?
>
> Check against the plan, the project's rules and principles, and this run's record. Do not read
> other runs' `owner.md` files. **For the fifth, read only the indexes above and that `git log`**,
> and open a file only where an index line or a commit names one of the plan's sites; a measurement
> counts only where it is written down — in the repository, or in the memory file named above.
>
> **Reply in five sections, one per question.** Under the first, every contradiction as the two
> passages that disagree, each quoted with where in the plan it sits, and which ruling or criterion
> it contradicts where it contradicts one. Under the second, either that coverage is complete, or
> the items nothing maps to, by their identifiers. Under the third, each logged fix at the wrong
> level, with the shared place its cause lives in or the site its guard defends, and the command or
> line that shows it. Under the fourth, the success measure and the plan step that runs it, or that
> the goal states none, or that the plan never runs it. Under the fifth, each plan item against the
> measurement it contradicts, both quoted with where each sits, or `none` — and every file you
> opened for it with its size. Say where each claim came from.

**The second message**, sent with `SendMessage` once the planning session has applied your fixes,
or at once where you reported none:

> The plan is final. Write its final summary, as your reply: you are still read-only, and the
> planning session puts it under the run's name line at the plan's head, and in `owner.md`, headed
> in both as its text.
>
> For this summary alone you may read the owner's rulings from earlier runs on the same unit of
> work (`references/shared.md` `K5`): `<each prior run's owner.md and owner-late.md path, or
> "none">`. A final summary inside one of them is the session's text, not a ruling. Also read this
> run's late answers, which a diagnosis writes after its lens readers launch:
> `<RECORD>/owner-late.md, or "none">`.
>
> It is what the owner reads of the decision log, and it is the veto. Select from every decision
> the agent made, wherever it is logged — `decisions.md`, the plan's *decided instead of asked*,
> and the readings `owner.md` marks as the session's — what would surprise the owner given their
> rulings (`references/shared.md` `W`), above all anything that changes something they ruled, in
> this run or an earlier one, and pass over what their own model already predicts. For each, say
> what was decided and why, against the ruling it touches.
>
> Then this run's own answers: every answer given this run, the owner's typed words and the options
> they picked, wherever this run records them — `owner.md` and the late answers above. Where someone
> other than the owner answered, say who. An express-mode default is not an answer: it is already
> the session's decision. For each answer, look for a side effect on a ruling from an earlier run
> that was not in front of the owner when they answered. A ruling was in front of them only if the
> question as recorded quoted or named it, or this run's record of questions and answers shows it
> before that answer. A question batch, or a page round, is one moment: a ruling quoted in any
> question of it was in front of the owner for every answer in it. A question asked in text is its
> whole body. What a discussion settled counts where the owner's own words show they understood
> it, restating the ruling or a consequence of it. A generic assent ("yes do this", "sure", "apply
> the suggestion", "your lean is fine", "go ahead") is possible disengagement: a ruling only the session's text put to them, a discussion turn or a text
> question's body, was not in front of them. Anything else the session did — its reports, its
> opening summary, the rest of the discussion — counts as skimmed, not as in front of the owner.
> Where the answer changes, empties or contradicts such a ruling, or makes it unreachable, in
> a way the owner's own model would not predict, state it: the earlier ruling in its own words and
> when it was given, and what this answer does to it. State it as a fact, never as settling the
> earlier ruling: one the owner lets pass is not ruled on, and both rulings stay live. Never restate
> the answer itself, a consequence the question already showed, a conflict with a ruling that was in
> front of the owner, or a side effect the summary already reports as a decision. Most answers have
> none; where an answer has none, add nothing and do not say so. A side effect is reported beside
> the decisions, never in place of one you would otherwise report; order the prose by what would
> surprise the owner, so the most surprising thing leads, decision or side effect.
>
> Write it as the owner's report: one or
> two sentences giving the governing thought first, then flowing prose; no ids, rule or finding
> numbers, commit hashes or `file:line`; things named the way the owner would say them aloud. Ask
> nothing at its end: the session follows it with the prompt that executes the plan.
>
> Below the summary, never in its prose, give each entry it names a `rests on:` line
> (`references/shared.md` `Q3`): the one or two facts that would make the entry wrong if false,
> first any the owner's rulings would lead them to assume otherwise, each with the command or
> source that checks it. A side effect's line checks that the earlier ruling was not in front of
> the owner when they answered, and that the answer does to it what you say. Run them, opening
> only the files they name. A decision whose premise fails is not summarised as decided: keep it
> out of the prose and report it under its line as failed, with what you found, so the session can
> reopen it as a decision. A side effect whose premise fails is dropped: keep it out of the prose
> and report it under its line as failed; nobody decided it, so there is nothing to reopen.

**The standalone form**, for a fresh agent the session launches instead, where you last ran more
than about five minutes earlier (`references/contract.md` Z14):

> Write one plan's final summary. You are read-only. Write no file.
>
> - the plan: `<RECORD>/plan.md`
> - this run's rulings, verbatim: `<RECORD>/owner.md`
> - the sorted items: `<RECORD>/sort.md`
> - the decision log and the owner's decisions: `<RECORD>/decisions.md`
> - open decisions the round brought: `<RECORD>/open-decisions.md, or "none">`
> - what already decides fixes in this project: `<the docs/rules/ paths and the CLAUDE.md files with
>   a PRINCIPLES section, or "none">`
> - the rules both planning skills share: `<SKILL_DIR>/references/shared.md`
> - this run's late answers: `<RECORD>/owner-late.md, or "none">`
>
> `<the second message above, verbatim, its brackets filled>`
