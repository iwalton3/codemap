## Reconcile

1. **Three conflicts go to one arbitrator** (`references/contract.md` R3), launched once for every
   tie in the round — never one per tie — and nothing else applies to those items until it returns.
   They are not the owner's question, and not yours to break the tie on:
   - **valid or not** — one sorter calls it invalid and the other calls it real;
   - **one cause or two** — the sorters split a cluster differently, so their covers sets differ;
   - **isolated or pattern** — both put it in group 1, with different kinds.

   Substitute every bracket:

   > Break the ties between two sorters of review findings. You are read-only.
   >
   > - the ties, each with its kind: `<per tie: valid or not / one cause or two / isolated defect
   >   or defect pattern>`
   > - the findings behind each tie, as the reviewer wrote them: `<each from RECORD/findings.md,
   >   with its number, under its tie>`
   > - how each sorter read them, and nothing else of either reading: `<per tie, every entry in
   >   RECORD/sort-a.md and RECORD/sort-b.md that covers any of that tie's findings. You are given
   >   the union of these across your ties and no more of either sort>`
   > - what the artifact is for: `<the purpose sentences, "not stated", or "code">`, and which
   >   parts of each member are inside it. *Out of scope* is a verdict only on a document with a
   >   stated purpose, decided against these and nothing else: never on code, and never where the
   >   purpose is `not stated`.
   > - the artifact: `<each member's absolute path and commit, or for a document, the version under
   >   review>`
   > - the round: `<which review>`
   > - the definitions: `SKILL_DIR/prompts/sorter.md`
   >
   > **Settle validity for every tied item first, then the action axis** — the covers split, and
   > isolated versus pattern. **Skip the action question on anything you invalidated:** it is moot.
   >
   > Read the artifact at those commits and the history under them. Do not go looking for any
   > earlier sort, plan, triage record or ruling on these items: finding the previous answer makes
   > you an echo, not a third reading. If you come across one anyway, name it and do not decide on
   > it.
   >
   > **Rule each tie on evidence from the artifact, never on the other sorter's record across
   > ties.** Finding one sorter wrong on one tie tells you nothing about that sorter on the next.
   >
   > Answer each tie under its own heading — valid or invalid and which refutation; one cause or two
   > and which findings each covers; isolated or pattern and the sites you counted with the command
   > — **what you rested on, per tie**, and anything you needed and were not given.
   >
   > **You may launch your own reader for a tie that needs a lot of code or docs read** — for depth,
   > never for count; you alone are the default and the common case. If you do, its brief carries
   > these, or they are dropped where nobody is watching: it uses the Delegate Model with **no inherited history**; it carries the anti-echo paragraph above
   > verbatim; it is given only what *that* tie was given, never the union across your ties; and its
   > reply comes back inside your answer — and so into `RECORD/arbitration.md` — **verbatim and
   > attributed**, never folded into your own prose.

   **Save the reply verbatim to `RECORD/arbitration.md`**, keeping its heading per tie. Where it
   reports a gap instead of a verdict, carry that item as an open question. **Every item that went
   to the arbitrator is marked "don't fix early"**, whatever was ruled (`references/contract.md`
   P1).

2. **Every other disagreement is carried, never settled here** — a different group, a different site
   count, a different answer to what settles it or at what level, a level-5 fork one sorter saw and
   the other did not. A carried disagreement keeps the item from landing early. Keep both readings,
   who gave them, and each command where the sorter gave one. The higher count is not automatically
   right, and neither is yours.

## Look back

Both sorts and the arbitrator are done, so nothing read here can reach them. Do it yourself: no
agent, and nothing from it goes to a sorter or the arbitrator. Find the previous round
(`references/shared.md` K5) by the logical unit of work. **None found → write "no previous round
for this unit"** in the round section and go on to *Route*; never guess one from branch names.

With it, read its `findings.md`, `sort.md`, `plan.md` and `owner.md`, and its `implementation.md`
where one exists — nothing else of it, and no round before it. Then:

- **Per sorted item**, where it repeats a previous finding — the same claim at the same site, or a
  sibling site, in the owner's words (2026-10-22): *"A sibling-site re-raise is when a previous
  finding applied at multiple places, and the fix round failed to completely fix it. It is* not *for
  similar related issues, it is for an exact issue which was not properly resolved in all locations
  the original finding applied to."* — mark it `re-raise of <run>/F<n>`. Quote both texts side by
  side in `RECORD/lookback.md`, so the owner can mark a false match; there is no similarity
  threshold. Give that run's disposition of it: **fixed** (landed, or planned and implemented),
  **declined** (ruled against or deferred, and where its argument is), or **never planned**.
- **A ruled-against or deferred finding** — the owner (2026-10-22): *"is not a re-raise unless there
  is new evidence for it that cuts against the past ruling."* With such evidence, tag it as above,
  name the evidence, and carry it to `ez-plan` as "may overturn `<run>`'s ruling", for the owner.
  Without it, it is not a re-raise: mark it `settled by <run>'s ruling` under the item, naming the
  ruling, so that `ez-plan` logs it as settled and does not adjudicate it again.
- **A fixed re-raise**: carry it to the plan as *why isn't this closing — more effort, or break the
  frame?*
- **Residue**: the previous round's never-planned findings that this round did not re-raise, listed
  once in the hand-over and not carried again.

A re-raise, declined or fixed, and an item settled by a previous ruling are marked **"don't fix
early"** (`references/contract.md` P1). Write the tag and disposition under each item in `sort.md`,
and a *Look back* paragraph in its round section; the quoted texts stay in `lookback.md`, because
the triager reads `sort.md` and never the findings.

## Route

Using the blame from `steps/1-blame.md` and *Look back* (`references/contract.md` R4). **No finding
is fixes on fixes and nothing re-raises the previous round** → land, then hand over to `ez-plan`.
Otherwise the round is one of three — a round that follows a design change is classified like any
other:

1. **Insufficient buildout** — we knew what we were trying to do and missed something now known:
   work not completely applied, a rule already stated in a plan and forgotten → land, then hand
   over; no diagnosis, and nothing asked. A prior run that ended in ad-hoc fixes wrote no `plan.md`;
   its `sort.md` choice line marked `cancelled` and its commits' trailer and message — on a Claude
   Artifact, the published version's label alone — are its explanation, written down.
2. **Incoherent assumptions** — conflicting assumptions baked in that nobody decided: an
   assumption, an invented requirement, something nobody wrote down → the diagnosis route.
3. **Over-reification** — a good idea that keeps breaking into exceptions and narrower rules that
   conflict → land what is settled, then hand over to `ez-plan` with the route recorded as
   over-reification and its evidence. The signals, each stated with its evidence and never against
   a threshold: fixed re-raises from the previous round; findings in the previous round's fixes
   where those fixes added a narrower rule, exception or guard; clusters piling on one question.

**In doubt between categories**, tell the owner the disposition and ask: *which of these is it?*
State each candidate and why in one or two sentences in the question's own text, opening on what
would surprise the owner and never arguing from their having settled it
(`references/contract.md` R4), in the artifact's
terms: no quoted finding text, no finding ids, site lists, group names or counts. Write its
`rests on:` line and run its checks before it is shown (`references/shared.md` Q3). Route by the
answer.

## Write `RECORD/sort.md`

In the order `references/shared.md` S2 gives, in plain prose. What this skill puts in it:

- **Who sorted it**: two sorters, one blind, and the arbitrator.
- **The items**, clustered, each with what settles it and its level — both sorters' readings
  wherever they differed — any level-5 fork with each fix and what depends on it, any arbitration
  with its outcome and the path of its reply, any `re-raise of <run>/F<n>` with its disposition, and
  **"don't fix early"** where it went to the arbitrator, re-raises a declined or fixed finding, or
  is settled by a previous ruling.
- **Rules to raise first**: any rule a finding refuted or whose falsifier it tripped, one line
  each, or `none`.
- **The round**: the unit and the logical unit of work, the walls found at step 1 (each path, or
  `none`), the *Look back* paragraph — the previous round, or "no previous round for this unit" —
  the agents launched and why, and per member the range the review covered — through the in-flight
  commit for a review this session ran; otherwise the pull request's or the branch's range unless
  the owner said otherwise. Then which review, at which commit, and which findings were fixes on
  fixes — or one sentence saying the findings are new work against existing code
  (`references/contract.md` R1). For a versioned Artifact, per version: fixes on fixes or not and what
  the call rested on, any version not held, and node 4's question, its `rests on:` line and the
  answer verbatim.
- **The route and why** — the category and its evidence — with, if the owner was asked, the
  question's `rests on:` line (`references/shared.md` Q3) and their answer verbatim.
- **One sentence of counts about the review itself** — *eleven of twenty were out of scope.*
- **The carried sentences**, and last, **`Uncovered:`**.

*What landed* and `ez-plan`'s choice lines are appended later.

**Apply none of the round here.** Then read the first file of the route:

- no diagnosis: `SKILL_DIR/steps/5-land-and-hand-over.md`
- diagnosis: `SKILL_DIR/steps/diagnose-1-checkpoint.md`
