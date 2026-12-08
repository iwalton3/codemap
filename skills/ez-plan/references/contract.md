# The contract

What `ez-plan` does and what it writes. The rules it shares with `triage-review` — the unit, the
tree, agents, the groups, the sort, questions, records, checks and commits — are in
`references/shared.md` and cited by ID. The step files carry out both; where a step file disagrees
with either, the step file is the defect.

## What it is for

It turns sorted work into one checked plan, and puts to the owner only the decisions that are
theirs: each broken down into an approachable chunk, its consequences already analysed, put at the
altitude the owner rules at (`Q3`). **Who decides follows the ladder** (`L`): what a rule, a
principle, a sibling or a check already settles, the agent decides and logs; what nothing settles,
and every level-5 fork, goes to the owner. The plan has value unread (the skill developer: *"the human
doesn't have to read the plan for the checking and organization of the plan to have value"*): it is
the checked log of what is done and why. It never reviews its own work.

## The flow

Diamonds are the skill's decisions; hexagons are forks the owner decides. The opening's
recommendation and the planning questions are asked inside their nodes and not drawn. Discuss
First is an interrupt inside the opening, not a node.

```mermaid
flowchart TD
  I["1 Input: a triage round, a todo list or session items, or a handoff"]
  T{"2 Every tree committed?"}
  S["3 Todo list or session items only: itemize and sort, one sorter"]
  D["4a Settle, first pass: classify from the sort by level; what needs measuring waits"]
  X["4 Summary: a head (what we're building, what went wrong or is planned), a reference (what was decided, the decisions left), a close"]
  N{"5 Anything left for a plan?"}
  O{{"6 Opening: Discuss First / Plan with Questions / Plan with Artifact / Plan Later"}}
  P(["7 Plan: settle the rest by measuring, the decisions put, draft, coherence check, final summary shown, then the paste line; stop"])
  H(["8 Handoff written; path and resume command given; stop"])
  E(["9 Stop"])
  I --> T
  T -- "clean, or in-flight work committed" --> S
  T -- "clean, or in-flight work committed; not a todo list" --> D
  T -- "not clean, or git does something unexpected" --> E
  S --> D
  D --> X --> N
  N -- no --> E
  N -- yes --> O
  O -- "plan with questions or with an artifact" --> P
  O -- "plan later" --> H
  H -. "a new session, later: /ez-plan --resume RECORD/handoff.md" .-> I
```

## The rules

- **Z1. Inputs.** Exactly one of:
  1. **a handoff** (`--resume <path to handoff.md>`) written by an earlier `ez-plan` session, or by
     `triage-review` before planning moved here. A `sort.md` without the "who sorted it" field came
     from `triage-review`: two sorters and an arbitrator sorted it.
     `RECORD` is its parent directory; the unit comes from `sort.md`'s round section.
  2. **a todo list, a session's items, or diffuse context** — a file, pasted text, or what this
     session already holds. The owner reads every item.
  3. **a `triage-review` round** (`--round <RECORD>`), with any open decisions the session carried
     in `RECORD/open-decisions.md` (`triage-review`'s `--decisions`) and any easy moves a diagnosis
     wrote there, each drafted with its `rests on:` line, handed over by `triage-review` in the
     same session after it lands its settled fixes — or in a later session, where a diagnosis relay
     named it. Two sorters and an arbitrator already sorted it. **Where a diagnosis wrote moves**,
     their heading in `open-decisions.md` names the report: read its §2, §3, the opening of §5 and
     the three kill conditions, never the whole file, as the frame the round's items are planned
     under, judging nothing in them (owner, 2026-12-07, picked "Read the frame (Recommended)"). The
     easy moves are just more decisions, planned with the round's `sort.md` items as one whole
     picture under that frame (owner, 2026-12-07: *"Refuted rule first, diagnose "easy moves" are
     just more decisions for the plan for the planning agent to consider as part of the whole
     picture."*); `Z14` orders the owner's decisions and keeps a move out of the log.

  With `--resume`, the `--spec` paths are the handoff's and any other argument is a declared no-op;
  `--test` and `--since` are declared no-ops on every input. Say so rather than dropping one
  silently. `G1` runs on every input before anything else. A commit it makes on a handoff is a
  resume-time commit (`S2`).
- **Z2. The input-2 sort.** The session itemizes the input into `findings.md` and sorts it alone
  into `sort.md`, recording that one sorter sorted it and the owner reads every item (`S2`). A work
  item is wanted work, not a reviewer's proposal, so it is sorted into four categories rather than
  the five groups:
  1. **Mechanical** — one correct, obvious way to do it; isolated or a pattern, as group 1.
  2. **Requires additional design** — a decision, a requirement or an assumption stands between the
     item and the work: groups 2 and 3 together.
  3. **Suggestion** — the item may be worth doing; **the plan decides its scope**. Unlike a
     review's design suggestion, it is not set aside.
  4. **Not correct as written** — not correct or accurate as written: the sorter says why, as a
     group-5 refutation does, it is **mentioned to the owner** in the summary, and it **still needs
     their ruling** — dropped, or restated as work — with the planning questions (`Z10`).

  Elsewhere in this contract, groups 1, 2-3, 4 and 5 read as these four in order. There is no blind
  sorter and no arbitrator: that is what `triage-review` buys. Every item carries its command where
  it has sites, what settles it and its level, as `triage-review`'s sorter writes them; a claim that
  can be measured is measured. **Nothing lands before the owner rules**:
  autonomy to fix a worklist is `triage-review`'s, and only for findings two agents sorted.
- **Z3. The summary**, for someone who has not read the input, in three parts: a head, a reference
  and a close. Every line is something the owner can mark wrong. The owner reads the first and last
  lines; the middle is usually skimmed (owner, 2026-12-01: *"the salience is strongest at the
  begining and end of the summary portion"*), and the head sets the frame they answer the rest of
  the plan with.

  **The head**, in prose, as `ez-assess` writes its reports: the governing thought first; no ids,
  codes, finding numbers or `file:line`; things named the way the owner would say them aloud.
  1. **What we're building**: the unit's goal from its prior records (`K5`), a change from the
     previous round's shown as a change; on a unit's first round, the session's reading of it,
     marked as its own; on a document, what the artifact is for (`S1`).
  2. **What went wrong, or what we're planning**, opening on what would surprise the owner given
     their rulings (`W`): design defects, assumptions and defect patterns as claims, not as a plan.
     On a large round, the state of the branch — the headline findings and the shape of what is
     wrong, general enough for a manager deciding the next sprint's direction and briefing an
     architect. **An empty set says so**: no design defects and no assumptions is said in as many
     words.

  **The reference**, marked as such; ids are allowed here.
  3. What landed, one line each.
  4. **What the agent decided** (`Z14`'s first pass), as counts per level, with those still *to
     measure* counted, with every level-7 change named — an
     approved decision the plan changes — and **the decisions left for the owner**, one line each,
     level-4 ones marked for whoever holds them. A rule a finding refuted comes first of all, then,
     where `sort.md`'s route is over-reification, the frame break (`Z14`).
  5. Counts per group; group 4's count and every suggestion worth attention; group 5 by refutation.
  6. The sentence of counts about the input, verbatim.
  7. Where sorters disagreed in substance, how `Z14` settled it — **reported, never asked here**.
     Arbitrated conflicts are reported with their outcome, not re-opened.
  8. Carried sentences, verbatim.

  **On input 2 the reference lists every item**, its group and one line, because the owner reads
  every item.

  **The close**: the one thing that would most change how the owner answers, chosen by what would
  surprise them given their rulings (`W`). Then the opening, in the same message.
- **Z4. One plan.** If nothing is left for a plan — every item landed, or is group 4 or 5 on a
  triage round, or the owner declined it in a discussion — stop. Where `sort.md`'s route is
  over-reification, its frame break (`Z14`) is a decision left, so something always is. On a triage
  round, suggestions are excluded from planning by default: they are reported, and one enters a plan
  only where it applies to the plan's goal or to its other items. On input 2 a suggestion is a scope
  decision, so it is left for a plan. Otherwise one plan, its goal in the owner's words. This gates
  every ending: the opening is where the work goes, not whether there is any. The final summary's
  message ends on the prompt that executes the plan in a fresh session, one fenced block ready to
  paste, as a handoff gives its command (`Z13`); executing it in this session instead is the
  owner's to ask for, and no test decides it — under express mode too, whose `M` item 2 now covers
  a recovery only (owner, 2026-12-03: *"the copy-paste to execute the plan can be included at the
  end of the summary, I don't think we need a final approval step. (No news against the plan is good
  news.)"*, and *"If someone runs the plan in the current session, they can just say something
  along the lines of "execute the plan here""*).
- **Z5. The opening.** Four options, the name the picker's label and the line its description,
  not restated beside the picker:
  - **Discuss First** — *discuss before deciding what to do*;
  - **Plan with Questions** — *answer the decisions here, a few at a time*;
  - **Plan with Artifact** — *answer the decisions on a page, in any order, and talk while you do*
    (`Z15`);
  - **Plan Later in a New Session** — *saves a file to allow you to plan in a fresh session whenever
    you're ready*.

  **On a handoff Plan Later is dropped** — offering to hand off again at once is a loop — though
  the owner may still ask for it after a discussion.

  Recommend one, in this order — on a handoff, without the fourth test; the session recommends and
  does not decide, except under express mode (`M`):
  1. Would the owner be annoyed by planning machinery for something two turns of discussion and
     *"fix what we agreed on"* would settle → **Discuss First**.
  2. Would the design situation be hard to put as multiple choice, and devolve into a conversation
     held through the options' *"Other"* field → **Discuss First**. Do not judge by size.
  3. Are the decisions many, answered by someone other than the owner, or best read side by side,
     or does the owner want to break the frame on a question rather than pick from it → **Plan with
     Artifact**. The session suggests it; the owner opts in (the skill developer: *"The agent would
     suggest based on plan sizing and the user could opt into artifact planning"*).
  4. Is a fresh context wanted → **Plan Later**. Four reasons: this session has run long; the owner
     wants to pick the planning up later; they want the agent that talks to them to draft the plan;
     or the conversation has got strange and deserves a stronger reset. The session judges only its
     own length; the other three are the owner's to signal, so it names them and says it cannot
     tell. **On a planning-only conversation** (`Z9`) the session judges the work done during
     planning instead of its length — recommend Plan Later only where a lot of work happened during
     planning (the skill developer: *"Only if a lot of work happened during planning, e.g. a lot of
     measurements of existing systems/scenarios or research"*) — and still names picking the
     planning up later and a conversation gone strange as the owner's to signal; it does not name
     the drafter reason, which `Z9` already meets.
  5. Otherwise → **Plan with Questions**.

  Where it is close, recommend Discuss First: it keeps the others alive.
- **Z6. Discuss First is a breakpoint.** It writes the choice line (`Z8`) and yields the session to
  the owner. **Suspended:** the drafting checks (`Z10`), and transcribing the conversation into
  `owner.md` turn by turn — the owner chose to talk, and a question protocol run at them defeats
  that. **Still binding:** the shared contract, `Z11` and its gate, and the ability to resume
  planning. They are honoured, not announced. Inside the discussion the owner may ask for any
  planning option. **In any discussion this skill records** — its Discuss First, and the
  planning-only conversation it continues (`Z9`), which in `/spec` is `/spec start`'s discussion —
  **the owner may ask for a mock-up**: an HTML page of a screen, built by the session and published
  as a private Artifact, as evidence for elicitation. The mock-up is never itself a spec or something
  a build follows; what the owner rules from it is, written into the plan as an item that describes
  the screen well enough to stand alone, cites the mock-up by its link and quotes their rulings
  about it (owner, 2026-10-06, run `2026-10-06-acme-skills-spec-fit`: *"Would get specified in a
  plan with a citation to the mock-up and user rulings about it"*; *"Rule should describe it well
  enough to stand alone"*). It is offered only when asked, and showing the one asked for is not
  sending the owner to an agent's output (`Q1`): a question about it still carries what it asks. A
  mock-up is not drafting, so a discussion that drafts nothing may still have one; what the owner
  settles from it reaches `owner.md` when the discussion ends, like any other ruling (`Z7`) (owner,
  2026-10-06, run `2026-10-06-acme-skills-spec-fit`: *"I think we need to include the ability to
  create mock-ups as a part of planning, just for elicitation."*; *"the user can request one via
  ez-plan's discussion steps"*; then "Yes, there too", the session's option text).
- **Z7. How a discussion ends.**
  - **A plan, here or later.** Everything the discussion settled goes to `owner.md` verbatim, under
    a heading naming it a discussion, when it ends, before planning goes on. On a planning-only conversation (`Z9`) it continues the
    discussion the record began, so it is appended there, and a ruling of that record it overturns
    is marked superseded in the form `K3` gives. It goes to `handoff.md` too where planning is later
    — a discussion that ends in a handoff is saved into the handoff, wherever it was opened. A
    planning question it clearly and unambiguously ruled is not asked again; an ambiguous or partial
    answer does not discharge one.
  - **Ad-hoc fixes**, on any input. They land under `Z11` and `C`; the run is
    marked **cancelled** in the choice line — no plan was appended, not that nothing happened — and
    the commits hold the intent. No `plan.md` and no new record file. The note-taking requirements
    are **suspended, not forbidden**: what is recorded is the agent's judgement and the owner's
    request, and the session may offer at any point to write something that is clearly a ruling to
    `owner.md`, under a heading naming it a discussion, as above. Where fixes land as Artifact
    versions, the version's label is the only carrier.
  - **Only the planner writes `plan.md`.** The planning session may revise it — from the coherence
    check and the owner's feedback — until it is finalised (`K3`); the session executing it does
    not.
- **Z8. The choice line.** Each `ez-plan` session writes one line in `sort.md`, in two acts: the
  opening choice when it is taken, before yielding, and the outcome when the session ends — planned,
  handed off, stopped with nothing left, or `cancelled`. It stands incomplete for the length of a
  discussion. Where nothing is left for a plan, the opening is never offered and the line is written
  in one act. An earlier session's line is never overwritten.
- **Z9. Drafting.** The session drafts the plan itself when it is fresh or early — in its own
  judgement of its length — always on a handoff, and on a planning-only conversation (below). Where
  the plan comes after concrete work in the same session, a triage round's included, a drafter
  subagent writes it, because what it buys is independence from priors this session picked up; the
  owner may instead pick Plan Later. A drafter revises its own plan: answers go to it with
  `SendMessage`, and nobody edits the plan around it. Either way, one coherence check runs, and each
  `--spec` path its member holds goes to the drafter and the check as a written criterion, never a
  source of plan items.
  - **A planning-only conversation** — one solely about planning this work, with no unrelated work
    or code review before it (the skill developer: *"Yes measuring is still planning"*) — is the
    opening of a Discuss First begun before `/ez-plan` ran, and `Z7` holds for it as for any
    discussion (the skill developer). It is never "after concrete work": the session drafts
    the plan itself, whatever its length (the skill developer: *"Draft the plan in the current
    session, not a subagent"*). A `--resume` session is not one on its own account: the session that
    handed off wrote the record. When the skill starts, once this test passes (the skill developer:
    *"Once when the skill is started if the topic check passes, append to that after discuss first
    with inline discussion items before planning."*):
    1. **That discussion's record** goes to `owner.md` verbatim, before the sort: everything the
       owner said about planning the work that is still current and was not refuted by a later turn
       — not only what it settled. A later Discuss First continues it (`Z7`).
    2. **Where the conversation did not both list the work items and check them against the code's
       actual state**, the session does what is missing first, against the code as it stands, into
       `findings.md` (`Z2`), before the summary and the opening.
- **Z10. The drafting checks** govern the planning questions and nothing else. They are asked when
  planning begins, in whichever session: what counts as critical, in the owner's words, offered as
  concrete cases; acceptance, taste and missing-requirement questions; on input 2, the scope of each
  suggestion and a ruling on each item not correct as written; a sorter disagreement `Z14` could
  not settle; and the goal, verbatim, where a derived goal is marked as the session's and
  offered for correction; under express mode the goal is asked as `M` says. **Timing**, where review
  of this logical unit of work (`S2`) has run long — it has had three or more `triage-review`
  rounds, this one included where it is one, or more than a day has passed since its first round
  began (owner, 2026-11-05: *"more than 2 review rounds or more than a day wallclock spent in
  review"*), measured from that round's record: its earliest commit's time where the record is
  committed (`K2`), else its `findings.md`'s mtime (owner, 2026-11-05: *"mtime or commit time (if
  committed) of the first round is fine"*). Say how many rounds and since when, then ask whether
  time now bounds the scope and, if it does, where the line falls. It is asked once per unit (owner,
  2026-11-05: *"the question resets by unit, which is usually a branch or PR"*); a later run on the
  unit takes the answer its prior records hold (`K5`). Every question is drafted before any in its
  batch is asked, and the draft is checked against:
  1. Can a group of them be answered by one rule or principle? Ask about the rule instead.
  2. Does any have an obviously correct answer the owner is unlikely to rule against? It is not a
     question: decide it at its level and log it (`Z14`). A recommended answer the owner would pick
     is a level-7 decision, not a wall.
  3. Where is a downstream conflict or an invented requirement likely? Ask about those on their own,
     even where the answer looks obvious.
  4. Would a manager be annoyed at being asked it? Decide it, and say what was decided.
- **Z11. The fix-all guard** stops the agent silently redesigning code in response to items the
  owner did not read. **On every input**, before a bulk fix inside a discussion lands, the session
  mentions the key design changes the owner has not already read; what was discussed and is known
  is just done. **Where agents sorted the items** (`S2`) — the owner did not read them — the full
  gate below applies as well:
  - **"Don't fix early" becomes a disclosure trigger, not a block.** Anything carrying the mark must
    be named at the gate, never folded into a count.
  - **A blanket "fix everything" resolves per group.** Group 1, applied. Group 2, applied at the
    session's discretion, except a level-5 fork, which is put to the owner as its fork. Group 3, not
    applied and not silently skipped: each assumption is raised after the blanket has been applied.
    Groups 4 and 5, excluded.
  - **A summary and a confirmation come first**, before anything is applied. The gate is mandatory,
    and bounds the discretion over group 2. Its message ends the turn, and the owner's reply is the
    confirmation — never a question asked under it.
  - **Its grain:** every group-2 item, and everything marked "don't fix early", stated one by one in
    the session's own message. Mechanical fixes may be summarised by class. "Fixing 23 findings,
    confirm?" satisfies nothing.
  - **It asks about content and never for the same ruling twice.** Where the discussion already put
    each item to the owner one by one, with the design change or requirement addition it carries,
    and they ruled on each, state what will happen as a list to veto. Nothing reaches the tree that
    the owner was not shown, and where any such item exists the gate asks about those.
  - **The session may push back** on "fix everything" or on any pattern inside it — a permission,
    not a duty — and where it does not think a question is settled enough for the owner to defer,
    it says so rather than pick a side.
  - **A defect pattern met here is settled here** as `Z14` settles one: without the owner unless it
    forks the design, and then put as its fork, each fix with its cost and none the default.
- **Z12. The log form.** Where `Z14` leaves no decision for the owner, the plan is the decision log
  alone and launches no drafter.
  - **Trigger:** read from `decisions.md`, never from the session's own impression of the round.
    Where unsure, launch the drafter — on a planning-only conversation, draft the full plan
    yourself (`Z9`).
  - **Form:** the session writes `plan.md` itself: per item the sites, the command, the fix, what
    settled it, and its check (`T1`), grouped by area.
  - **The coherence check still runs**, and writes the final summary (`Z14`); the goal is still
    asked, as `M` says under express mode.
- **Z13. The handoff** carries the run's state, not the procedure: the resumed session loads this
  skill. It holds `sort.md`, `decisions.md`, `owner.md` and any `open-decisions.md` and
  `lookback.md` by path, what landed, any `--spec` paths, what a discussion settled, and the
  session's own summaries marked as its own; it says at its head how it is resumed, that it is
  deleted once the plan is implemented, and that it should be cleaned up too where the work is done
  without a plan (`K4`). A later handoff from the same run appends to it.
- **Z14. Settling.** Every item that reaches the plan is either decided by the agent and logged, or
  made a decision for the owner, by its level (`L`), in two passes (the skill developer: *"I agree
  with the split plan"*):
  1. **Before the summary, from the sort alone** — and, on a planning-only conversation, the record
     `Z9` writes when the skill starts: what settles each item, its level and any fork, as the
     sorters recorded them, and any ruling of that record as an owner ruling. An item that needs measuring to be placed is marked *to measure*.
     This is what the summary counts.
  2. **Once the owner picks a planning mode, the measuring**: each item marked *to measure* lands in
     the log or becomes a decision before anything is put to the owner. Discuss First and Plan Later
     do not wait on it.
  - **Two sorts first** (the skill developer). Where the sorters differ only in group and neither
    called the item invalid, they agree: file it under the more cautious group. Where they differ in
    evidence, in what settles it, in level or in a fork, settle it from both readings' evidence
    together, never by picking a sorter.
  - **Between two fixes that both work**, the skill developer's tie-break, verbatim: *"Pick the
    fix that avoids creating technical debt while also taking care not to do risky refactors unless
    they genuinely pay off. If uncertain, measure and ask if still uncertain. Combinatorial
    complexity, addition of guards especially away from the place they defend, and possible damage
    due to refactor blast radius all risk creating debt."*
  - **The agent decides and logs**, with what settled it: an item at level 8 or 7 that a rule, a
    principle, a sibling or its own check settles — a level-7 change named as one; an item within a
    cited principle (6); a defect pattern with no level-5 fork, at every site or where its cause is;
    an arbitrated item, where the verdict settled what the arbitrator was asked; an item `sort.md`
    marks `settled by <run>'s ruling`, citing that ruling. None of these is asked. **The verdict
    settles only its tie** — valid or not, one cause or two, isolated or pattern — and a level-5
    fork in the fix still goes to the owner (the skill developer: *"Level 5 forks go to me"*).
  - **The owner decides**: a level-5 fork, put as the fork — each option, what it costs, what
    depends on it, none the default; anything touching a level-4 rule, marked for whoever holds it
    in the project's chain of command (where the project's rules are not written by hand, what they
    rule is drafted there in their words: `references/codemap-workflow.md`, *The rules*); an item
    nothing settles after measuring; and first, a rule a finding refuted or whose falsifier it
    tripped. Where the fact that decides a fork is cheap to
    measure, measure it and state it instead of asking; where it is costly, name the gap and offer
    the spike or measurement as an option (owner, 2026-12-06: *"Where a measurement is cheap, the
    skill should just do it. Where it is costly, it should name the gap and offer a
    spike/measurement as an option."*). And an easy move a diagnosis wrote to `open-decisions.md`:
    asked, or discussed where it is open-ended (`Z15`), never logged — where a rule settles it, the
    question names the rule (owner, 2026-12-07: *"the planning skill would make sure the questions
    are asked to the user or a discussion happens if it is open ended"*); the reason (owner,
    2026-12-07): *"They should probably be always asked, because if a diagnose report raised them
    it may be because the ruling system that would dismiss the questions diagnosis emits is under
    question."*
  - **Where `sort.md`'s route is over-reification** (`triage-review`'s R4), the first decision after
    a refuted rule is **the frame break**, a level-5 fork: *why does this keep breaking?*, with the
    route's evidence and three options, each with its cost and none the default — scrap the design;
    re-rule a more global invariant; or neither, more effort at the sites (owner, 2026-10-22: *"we
    need to spend more effort or maybe break the frame here"*). It is always asked: a measurement
    is stated in it, never put in its place, and where the fact that would inform it is costly, the
    spike or measurement joins the options. An item
    carried as "may overturn
    `<run>`'s ruling" and a fixed re-raise are the owner's decisions too, never log entries, each
    put with both texts from `lookback.md` written out (`Q1`), so the owner can mark a false match.
  - **Open decisions** a round brought (`open-decisions.md`, O1..On) are settled like any item: one
    a rule, principle, sibling or check settles is logged, except a diagnosis's easy moves (above);
    the rest are the owner's.
  - A conflict with a level 1-3 rule makes the item, or the plan, wrong. It is never a question.
  - **Settling asks nothing and records no ruling.** Its log is the agent's decisions; the owner's
    words are collected only by the planning that follows — the questions, the page or the
    discussion — into `owner.md`. **The log is shown in `plan.md`**, which the owner is shown, and
    on the page collapsed below the decisions (`Z15`). It is no longer printed in the session's
    message under a question asking whether any of it is a problem: that was the form of the
    owner's 2026-09-30 ruling (*"it can probably be included in the artifact or presented along
    with a question of if there are any problems"*), which they would revisit if printed logs
    started being summarised away, and on 2026-11-30: *"1 in 3 times the decision log doesn't show
    correctly because the client auto-summarizes"*. An item the owner names at the final summary or
    on the page comes out of the log and becomes a decision; an objection to a side effect the
    summary reports reopens the answer behind it (item 7).
  - **The final summary is what the owner reads of the log** (owner, 2026-12-01: *"A genuine
    summary ala ez-assess may make more sense if we bother showing anything from the decision log
    to the user. That could be the job of the coherence check, then it would update the final
    summary of the plan to be written to the user's rulings right before execution of the
    plan."*).
    1. **When.** After the coherence check's fixes are applied, or at once on a null report, the
       session sends the same coherence agent `prompts/coherence.md`'s second message (owner,
       2026-12-01: *"The main session, after finalizing the plan (or if the coherence agent has a
       null report) could send a message back to the coherence agent that it can read all the past
       rulings and write the summary. Note if the coherence agent executed more than 5 mins ago
       (e.g. if the plan is edited more times and reaches the max number of coherence runs allowed)
       a fresh agent *might* be cheaper."*). Where that agent last ran more than about five minutes
       earlier, the session may launch a fresh one with that prompt's standalone form instead: a
       permission and the session's judgement, not a rule. A plan changed after the check does not
       rerun it (one check, `Z9`): the summary is rewritten on the revised plan, its premise checks
       rerun, and it is recorded and shown again.
    2. **What it reads**: the plan, `owner.md`, `sort.md`, `decisions.md`, `open-decisions.md`, the
       PRINCIPLES in scope and any `docs/rules/`, and `shared.md` — the check's inputs less its
       `--spec` criteria and measurement indexes, which serve only the check's own questions — this
       run's `owner-late.md` where a diagnosis wrote one, and the `owner.md` and `owner-late.md` of
       the unit's prior runs (`K5`), by path. This lifts for the summary alone the isolation the
       check keeps, and supersedes in part run
       `2026-11-30-field-audit-fresh-eyes`'s "its isolation from other runs' `owner.md` is kept".
    3. **What it selects from**: every decision the agent made, wherever it is logged —
       `decisions.md`, the plan's *decided instead of asked*, and the readings `owner.md` marks as
       the session's — chosen by what would surprise the owner given their rulings (`W`), and said
       with why, against the ruling it touches. Then this run's own answers: every answer given
       this run, the owner's typed words and the options they picked, wherever this run records
       them, `owner-late.md` included; where someone other than the owner answered, the entry says
       who, and an express default is no answer, being already the session's decision (`M`). For
       each, a side effect on an earlier run's ruling that was not in front of the owner when they
       answered. An earlier ruling was in front of them only if the question as recorded quotes or
       names it, or this run's record shows it before that answer — the record read by kind, the
       questions and answers wherever this run records them (the session's reading, run
       `2026-12-07-summary-side-effects-sweep`, of the owner's *"the skill does record the question
       list as well as my answers"*). A question batch, or a page round, is one moment: a ruling
       quoted in any question of it was in front of the owner for every answer in it. A question
       asked in text (`Q1`) is its whole body. What a discussion settled (`Z7`) is part of the
       record where the owner's own words show they understood it, restating the ruling or a
       consequence of it (owner, 2026-12-07: *"When I said "references the thing", what it means is
       demonstrates understanding of the ruling. If the user restates a ruling or a consequence of
       it, it counts as engaged."*). A generic assent — "yes do this", "sure", "apply the
       suggestion", "your lean is fine", "go ahead" — is possible disengagement: a ruling only the
       session's text put to them, a discussion turn or a text question's body, was not in front of
       them (owner, 2026-12-07: *"Part of the record if the user references the thing, a generic
       "yes do this", "sure", "apply the suggestion" counts as possible disengagement."*, and *"it
       does not assure the user was on the same page when they accepted it. They could have skimmed
       the context but not actually metabolized it."*).
       Everything else the session did — its reports, the opening summary, the rest of the
       discussion — counts as skimmed (owner, 2026-12-07: *"Things which happened during the
       session should be treated as ignored or skimmed by the planning skill's standards."*).
       Where the answer changes, empties or contradicts such a ruling, or makes it unreachable, in
       a way their own model would not predict, the summary
       gives the earlier ruling in its words, when it was given, and what the answer does to it
       (owner, 2026-12-07: *"the summary also states unexpected side effects of rulings against
       past rulings which were not in context at the time"*). Never the answer restated, a
       consequence the question showed, a conflict that was in front of the owner, or a side
       effect the summary already reports as a decision; most answers have none. A side effect is
       reported beside the decisions, never in place of one the summary would otherwise report, and
       `W` orders the prose, so the most surprising thing leads (owner, 2026-12-03: *"should lead
       with the surprising thing"*).
    4. **Premises.** Each entry it names gets a `rests on:` line (`Q3`) in the agent's reply, below
       the summary and never in its prose, and the agent runs the checks, opening only the files
       they name. A decision whose premise fails is not summarised as decided: the agent reports it,
       and the session reopens it as a decision before the summary is shown, as `Q3` drops a failed
       option. A side effect's line checks that the earlier ruling was not in front of the owner
       (item 3's test) and that the answer does to it what the entry says. A side effect whose
       premise fails is dropped: it stays only under the recorded checks, blocks nothing and is
       never reopened, since nobody decided it. The owner, 2026-12-01, *"Agreed"* to pulling this
       in, superseding run `2026-11-30-field-audit-fresh-eyes`'s deferral of it.
    5. **Its form**: `Z3`'s head form, with no question at its end, then the `rests on:` lines for
       the session, which are recorded, not shown.
       Nothing lists what it left out (owner, 2026-12-01:
       *"might make sense to log the summary instead of what the summary writing agent reports it
       having left out"*).
    6. **Where it goes.** In `plan.md`, under the run's name line (`C`), headed as the session's
       text with one line telling its reader to build and document from the plan's items, never
       from the summary's sentences — that reader opens `plan.md` from the paste line and never
       reads this contract — and its `rests on:` lines directly under it beneath a line marking them
       as the checks behind it — through the drafter where there is one (`Z9`). In `owner.md`,
       verbatim with those lines, before it is shown, headed as the session's text so that no later
       summary and no `ez-assess` run reads it as a ruling; any reply to it is appended when it
       comes, before executing the plan seals the record (`K3`). A reopened plan's second summary follows the first. A run with
       nobody to answer writes it to `plan.md` only and puts nothing in `owner.md`; a decision whose
       premise failed goes there as an open decision marked as a failed premise, above the
       summary's heading and outside it, as a plan item, and the plan is not executed past it until
       someone answers.
    7. **Shown** at the end of the session's message, followed only by the prompt that executes the
       plan in a fresh session (`Z4`), and the message ends the turn. **It is the veto, for every
       owner**, express mode included (`M`): no answer is asked for, and a reply objecting to it is
       one. An objection to a side effect reopens the answer behind it as a decision before the
       plan executes, put with both rulings' texts (`Q1`); the plan changes, so item 1's rewrite
       follows. Silence, or a reply that lets it pass, leaves it not ruled on: nothing is marked
       superseded (`K3`), both rulings stay live, and the plan still executes — the owner's
       2026-12-03 *"No news against the plan is good news"* governs the plan, not the earlier
       ruling (owner, 2026-12-07: *"It used to ask for an approval, but really an approval could
       mean the person skimmed the summary to get the command to run the plan. "Not ruled on" is
       more honest."*).
  - **On resume, `decisions.md` is kept**: only what changed since — a ruling, a commit touching an
    item's sites, a rule or principle added — is settled again (the skill developer, "Agreed").
  - On input 2 the owner reads every item anyway, so the log is listed in the opening summary's
    reference (`Z3`); nothing in it lands before the owner has seen it (`Z2`).
- **Z15. Plan with Artifact.** The decisions go on an editable page instead of into question
  batches (the skill developer: *"the questions aren't forced into batches of 4, so I can read other
  questions or answer in order if I think a frame break is needed. Discussion about the plan is also
  possible because the skill yields while the artifact is presented and being filled out"*).
  - **Order:** by ladder position, then consequence, so a level-4 decision shows above an
    over-reification round's frame break (owner, 2026-10-22: *"Probably fine"*); a decision that
    depends on another sits under it, marked. Each carries its options with their costs and an empty
    box for the owner's words. The planning questions (`Z10`) go on it as question cards, the goal
    first unless `M` leaves it unasked, any reading of the session's marked as its own (the skill developer, "Agreed"). The decision log sits below, collapsed.
  - **The skill yields** while the page is open. When the owner says it is done, read the marks; add
    the questions the answers raised, hide those another answer settled, with the reason, and
    republish to the same page — marks persist. Repeat until nothing is open.
  - **Every round goes into `owner.md` verbatim, with who answered** (the skill developer: *"It is an
    elicitation tool, everything is recorded into the record"*): each card's question and options
    beside its answer, as a chat question is (owner, 2026-12-07: *"Card questions and the question
    log should ideally contain the same thing, so past agents can look at what the user saw and
    answered."*). The page is a reading surface; the repo is the record. The page is `page.html`
    in this skill, filled from `decisions.json`, which each republish overwrites; each round's copy
    is kept in `RECORD` as `decisions-r<n>.json`.
  - Either mode: where a decision does not fit multiple choice, the answers start refining each
    other, or the owner answers a question with a question or from a level above it, write the
    answers so far to `owner.md` and move the round back into discussion (the skill developer:
    *"Some things just can't fit into multiple choice questions. The solution for this is discuss
    first"*), opening on what the owner's answer asked.

## The files

In `RECORD` (`K1`): `findings.md` and `sort.md` on input 2 (`S2`); `decisions.md` (`Z14`), the
decision log and the decisions left for the owner; `decisions-r<n>.json` (`Z15`), each page
round's data; `owner.md` (`K3`), with each
session's questions and rulings under a heading naming the session — a picked option as its label,
its text marked as not the owner's; `plan.md`; `handoff.md` (`K4`).
