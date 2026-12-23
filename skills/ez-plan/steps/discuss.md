## Discuss First

**Z6. Discuss First is a breakpoint.** It yields the session to the owner: hand the conversation back
and talk. **Suspended:** the drafting checks (`steps/3-plan.md` Z10), question batches, and
transcribing the conversation into `owner.md` turn by turn — the owner chose to talk, and a question
protocol run at them defeats that. **Still binding:** `references/shared.md`, the fix-all guard below
and its gate, and the ability to resume planning. They are honoured, not announced or recited. Inside
the discussion the owner may ask for any planning option.

## Where the owner asks for a bulk fix

**Z11. The fix-all guard** stops the agent silently redesigning code in response to items the owner
did not read. **On every input**, before a bulk fix inside a discussion lands, mention the key design
changes the owner has not already read; what was discussed and is known is just done. **Where agents
sorted the items** (`sort.md` says who did) — the owner did not read them — the full gate applies as
well:
- **A summary and a confirmation come first**, before anything is applied. The gate is mandatory, and
  bounds the discretion over group 2. Its message ends the turn, and the owner's reply is the
  confirmation — never a question asked under it.
- **Its grain:** every group-2 item, and everything marked "don't fix early", stated one by one in the
  session's own message, never folded into a count: the mark is a disclosure trigger here, not a
  block. Mechanical fixes may be summarised by class. "Fixing 23 findings, confirm?" satisfies
  nothing.
- **A blanket "fix everything" resolves per group.** Group 1, applied. Group 2, applied at the
  session's discretion, except a level-5 fork, which is put to the owner as its fork. Group 3, not
  applied and not silently skipped: each assumption is raised after the blanket has been applied.
  Groups 4 and 5, excluded.
- **It asks about content and never for the same ruling twice.** Where the discussion already put
  each item to the owner one by one, with the design change or requirement addition it carries, and
  they ruled on each, state what will happen as a list to veto. Nothing reaches the tree that the
  owner was not shown, and where any such item exists the gate asks about those.
- **The session may push back** on "fix everything" or on any pattern inside it — a permission, not a
  duty — and where it does not think a question is settled enough for the owner to defer, it says so
  rather than pick a side.
- **A defect pattern met here is settled here**, as `references/settling.md` Z14 settles one: without
  the owner unless it forks the design, and then put as its fork.

What is applied lands under `references/shared.md` C.

## How it ends

**Z7. How a discussion ends.** One of three ways, or with nothing left:

- **Plan here.** Everything the discussion settled goes to `RECORD/owner.md` verbatim, under a
  heading naming it a discussion and this session, when it ends, before planning goes on. Then
  `SKILL_DIR/steps/3-plan.md` from the top, with the page where the owner asks for it. Outcome:
  *planned*.
- **Plan later.** The same into `owner.md`, and into the handoff too, wherever the discussion was
  opened. Then `SKILL_DIR/steps/handoff.md`. Outcome: *handed off*.
- **Ad-hoc fixes**, on any input. They land under the guard above and `references/shared.md` C, and
  the commits hold the intent: no `plan.md` and no new record file. Outcome: `cancelled` — no plan was
  appended, not that nothing happened. The note-taking requirements are **suspended, not forbidden**:
  what is recorded is the agent's judgement and the owner's request, and the session may offer at any
  point to write something that is clearly a ruling to `owner.md`, under a heading as above. Where
  fixes land as Artifact versions, the version's label is the only carrier. Stop.
- **The discussion fixed everything there is to fix**: nothing is left for a plan. Outcome: *stopped
  with nothing left*. Stop.

The outcome goes in the choice line and the journal (`steps/2-opening.md` Z8).
