# The journal

Rule `K6`, and the closing step every plan ends on. Read it before writing the journal.

**K6. The journal** holds recent `ez-plan` and `triage-review` runs and what became of them, so that
the owner can ask about recent plans and the session can find what was dropped. It is **per user**: a
coworker's plans are found through git. It points at records, adding only what they do not hold: a
run's status and the links between runs.
- **Where.** `plan-journal.md` in the project memory directory the harness names, with memory
  frontmatter (`type: project`) and one line in that directory's `MEMORY.md` naming it as the
  place to read for recent plans and what is still open. Where the harness names none — under
  Codex, or Claude Code with auto-memory off — `$(git rev-parse --git-common-dir)/plan-journal.md`
  in the primary, never committed.
- **The entry.** One per `RECORD`, keyed by its path, verbatim words and pointers only: the date,
  the skill, `RECORD`, the logical unit of work (`S2`), the goal in the owner's words, *raised out
  of* (an entry's `RECORD`) where there is one, and events appended as they happen.
- **The events**, each written when it happens, the owner's words verbatim:
  - the run's outcome: `ez-plan`'s choice-line outcome (its `Z8`), or *diagnosed, relayed* where
    `triage-review` ends on a diagnosis relay;
  - *spiked out to*: the owner's words that sent work out as a spike, any condition they carry
    kept verbatim (for example: *"Spike becomes 1.3 if it passes reviews …"*);
  - *parked to*: the card or version the owner deferred work to;
  - *executed*: written by the plan's closing step;
  - the open items the closing step reported, by pointer, each later marked *closed* with the
    commit or the owner's words.
- **Open items**: *"something left undecided because of a spike or unbuilt because the plan broke
  somehow"*. One closes when its step has landed, or the owner rules on it or drops it.
- **Interrupted is never written.** An entry that is not done (*Pruning*, below), followed by a
  later entry on the same logical unit, is the signal.
- **Pruning**, on every write: an entry that is done and holds no open item is dropped once it is
  older than two weeks. Done: *executed*, *stopped with nothing left*, `cancelled`; the closing step
  does not report the last two. *Diagnosed, relayed* is not done: the `ez-plan` session that takes the
  round writes into the same entry. *Handed off* is not done until the resumed session ends.
- **The closing step.** Every `plan.md` ends on it, after its goal check (`ez-plan`'s *The plan*),
  written for an implementer who has loaded no skill, with the journal's path written out as the
  plan writes `RECORD`:

  > **Last: the journal** (`references/journal.md` K6), at `<the journal's path>`. If that path
  > does not exist here, say so and do nothing else: the journal is per user. Append *executed*
  > to this run's entry in the journal. Read the entry this run was raised out of, if any, and
  > every earlier entry on the same logical unit that is not done: its outcome is not *executed*,
  > *stopped with nothing left* or `cancelled`. For each, compare its `plan.md` with what landed
  > (git), and tell the owner what is still held on a spike or unbuilt because the plan broke,
  > to pick up or discuss. An entry with no `plan.md` (handed off, or diagnosed and not yet
  > planned) is named as such. Mark *closed* any earlier open item
  > whose step has landed or that the owner ruled on or dropped, with the commit or their words.
  > Record what you told them in the entry, as open items by pointer. Decide nothing.
