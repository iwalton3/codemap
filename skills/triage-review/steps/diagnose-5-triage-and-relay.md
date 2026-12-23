## Phase 3b — Triage (one agent, the Delegate Model; never a fork)

Launch one `general-purpose` agent and **end the turn**. A finished agent re-invokes you; a
shell loop or repeated `echo` while it runs is a busy-wait that buys nothing.

> Follow `SKILL_DIR/prompts/triager.md` verbatim. It is your whole procedure; this message
> adds only paths.
>
> `<Where the unit has more than one member, give repository, window, in-flight commit, where the
> tests live, evidence pack and checkpoint once per member, under its label and absolute path.>`
>
> - repository: `REPO`
> - window: `<base sha>..<head sha>` (`<what the base is and how it was found: the ref the user
>   named / the merge-base with origin/HEAD (<its target>) / the merge-base with <name>, the
>   integration branch <the CLAUDE.md or the adapter> names / the merge-base with <name>, git's
>   configured default (init.defaultBranch or built-in) / an empty window, no finding's lines in
>   this repository / the replay's v1 / the date resolved / the description confirmed>`)
> - in-flight commit: `<its sha, or "none">` — the stuck session's work in flight, committed before
>   the checkpoint. The evidence pack counts it; it is not a repair round.
> - where the tests live: `<the paths from the checkpoint step or the owner, "there are none", or "none found">`
> - lens readings: `RECORD/lens-a.md` and `RECORD/lens-b.md`
> - deposition: `RECORD/deposition.md`
> - sort of the round that stopped the loop: `RECORD/sort.md`
> - the owner's own words: `RECORD/owner.md` (`<or "the owner was not asked, and why">`)
> - answers that arrived after the readers launched: `RECORD/owner-late.md` (`<or "none">`)
> - evidence pack: `RECORD/evidence/` (`<or RECORD/<label>/evidence/ per member>`)
> - checkpoint: `<tag name>`
> - report template: `SKILL_DIR/references/report.md`
> - what counts as a noticing: `SKILL_DIR/references/noticings.md`
> - `<if the work is a document:>` `SKILL_DIR/references/artifacts.md`, and what the document
>   draws on: `<the paths of the files in the repository it draws on — rulings, handoffs — or "a
>   conversation only: pairwise within the document, population skipped">`
> - write the report to: `<report path>`
>
> Write the report yourself, at that path. Reply with the path, the two halves of the
> diagnosis and the decision you recommend, one line each, and nothing else.

Two readers is the whole of the parallelism. **One triager, still.** If it asks a question
instead of returning a decision, answer it once with `SendMessage` to the same agent. Do not
restart with a fresh one and do not run a second triager: two readings of the evidence are
what you want, two frames arbitrating the recovery are the failure this skill exists to end.

## Phase 4 — Relay the void, then write the easy moves to the record

Everything you put in front of them should be something they can mark wrong or dismiss in a
sentence, not a reading to approve: an incomplete statement that looks whole gets approved as
fitting, and the approval settles nothing.

Read the report's executive summary, §2, §3 (the decision), §5's opening and the three kill
conditions that end it, §6 (believed versus actual) and §10 (the open questions). Give the user:

- **what doesn't add up (§2), in the report's own words and not summarised.** Lead with this.
  It is the part they can act on, and the part most likely to meet what they know of what the
  thing is for: a discrepancy they recognise in one line is worth more than any conclusion in
  the file. Say
  which lenses turned up nothing, too;
- **the domain-model sentences that open §5, verbatim.** They are what the report believes the
  thing means, and the one part of the diagnosis they can mark wrong without opening the file;
  name the mechanism in a clause, no more;
- the delta entries that change a decision, which are the ones about your own beliefs;
- the three kill conditions from §5, in the report's own words. They are what the next person
  scores this diagnosis against, and nobody will if you do not repeat them;
- the report path, said plainly enough that they can send the file to somebody else. It is
  written to be forwarded, and forwarding it is often the right next move.

**The report is produced every time.** It is the output of this skill and it does not depend
on anything below.

**Then write the easy moves to the record**, where there are any, for `/ez-plan --round
<RECORD>` to put to the owner in a later session (`references/diagnose.md`, *Diagnosis
questions*). They go into `RECORD/open-decisions.md`, appended under a heading `## The
diagnosis's easy moves (<report path>)`, numbered on from the last O-number `--decisions` wrote
there (`steps/1-blame.md`), or from O1 where there is none. An easy move is a question
whose answer unblocks the work: the decision in §3 when it has genuinely forked, and the questions
in §10 that the owner alone can settle. Up to four. One with a small set of concrete answers gets
the options and their costs; an open-ended one is written as the question it is, with what its
answer unblocks and no options made up for it, and `/ez-plan` discusses it
(`references/diagnose.md`). Each whose options or recommendation rest on facts gets its `rests on:`
line, written with the move, in the artifact's terms, and its checks are run now
(`references/shared.md` Q3); an open-ended one has neither, so no line. The check commands go to
`RECORD/sort.md` under the round. Each is written out in full — the fork or the §10 question
itself, not its section number, and never as the triager's — so that answering never needs the
report open (`references/shared.md` Q1). Where the fork is genuine, give your recommendation,
marked as your reading and not an option label, with its downsides and what choosing it covers up.
A move from a §10 question that is also a disagreement in `sort.md` names the sort item it comes
from, so `ez-plan` settles the two as one decision.

**Nothing is asked or applied in this session: the moves wait for `/ez-plan`.** Whether the
triage is right is the owner's call; the evidence is in the file so they can check it, and the
commands are there to re-run. A fork put as a choice is answered in one exchange; the same fork in
prose gets deferred, and the option that happens by default is always the one that resumes the
loop. That is why a move that has options is drafted as a choice, and the relay's closing line
(below) is the only guard against the moves' deferral.

**Where there is no easy move, say so and do not manufacture one.** That is not a failure of
the run. The hard case is precisely the one where the move is unavailable to you for want of
context or domain knowledge, and unavailable to them because they cannot see it from inside a
large diff after several rounds — or unavailable to both of you so far. In that case the report
**is** the deliverable: its job is to put enough of the shape in front of them that, between
you, it can be named, or that you can say what would find it out.
Three invented options are worse than one honest sentence, because they imply the analysis got
further than it did and they spend the attention that was going to go on §2.

Two things to say plainly in the relay, both of which are easy to get wrong in your own
favour:

- **Say what noticed the loop — the mechanical trigger, a review or a person.** Crediting one
  with what another caught puts the next process decision on a false premise: "I noticed"
  over work that was prompted inflates the tooling, and crediting a person with what the
  trigger caught hides that it works. In the runs so far the frame-break has nearly always come
  from outside the session.
- **If you quote the numbers from §9, quote them as the triager stated them**, with their units
  and the floor caveat.
  Never collapse them into one rate. Three instruments over the same window answer in three
  units and are distorted in different directions; a single percentage quoted to a lead gets
  quoted back forever.

**End the relay on the record** whenever a move or a `--decisions` item exists: name
`RECORD/open-decisions.md` and the command `/ez-plan --round <RECORD>`, with every `--spec` this run
was given written into it, to run after `/clear`: the fresh session has no other way to know them.
The moves and the open decisions this run was given wait there, and that session plans them with the
round (the skill developer, agreeing to exactly this for the open decisions, and later for the
moves).

**Write this run's journal entry** (`references/journal.md` K6), with the outcome *diagnosed,
relayed* and, where the relay names `RECORD/open-decisions.md`, that path as its open item.

This is the last step.
