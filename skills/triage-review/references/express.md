# Express mode

What express mode changes (`references/shared.md` `M`, which says when it is on). Read only where it
is on.

It changes only what the main session asks the owner; every agent and every check
runs as it does without it. Under it:
1. **How to plan** (`ez-plan`'s `Z5`): take the recommendation, say so in one line, and ask
   nothing; where it is Discuss First, open the discussion.
2. **Where to execute** a recovery: always recommend, a fresh session where this one has run long by
   its own judgement of its length (as `Z5` recommends planning later) and this one otherwise;
   follow the recommendation and say so in one line. A plan's final summary ends on the prompt that
   executes it in a fresh session, as for every owner (`ez-plan`'s `Z16`).
3. **The goal** (`Z10`): asked once per logical unit of work (`S2`), in the same batch as
   the first question the run puts anyway, or alone where it puts none (owner, 2026-12-01, picking
   *"Ask it alone"*, which amends 2026-10-26's *"Ask once, folded in"* for such a run). A later
   run on the same unit takes the goal its prior records hold (`K5`) and does not ask it.
4. **The final summary** (`Z16`) is shown and ends the turn, as for every owner: it is the veto.
   The owner, 2026-12-01, picking *"Summary is the veto"*: *"Express mode is just deferring some
   questions to the agent to make the process faster, otherwise it should not be materially
   different from the standard flow."* It supersedes the 2026-10-26 ruling that kept the log
   question as the veto (*"This is the veto list"*, `DESIGN.md`).

Nothing else changes: `Z14`'s decisions for the owner, the other planning questions (`Z10`), a
round that does not fit multiple choice going back to discussion (`Z10`), the walls, and `E1`.
Each default taken goes into `owner.md` marked *"express mode, not asked"*, as the session's
choice and never an owner ruling (`K3`).
