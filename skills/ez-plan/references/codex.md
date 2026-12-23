# Under Codex

Where the session is a Codex agent rather than Claude Code, everything in this skill and in
`references/shared.md` binds except:

- **X1. Models.** Every launch uses the Delegate Model as `SKILL.md` defines it for Codex. `A`'s
  outage rule applies: never downgrade.
- **X2. Questions.** Codex has no `AskUserQuestion`, and its own question feature drops a question
  when the turn ends, so it is no substitute. **A fork question** — the opening's choice of route, or
  any question whose answer decides which step runs next — ends the turn: write it out with its
  options and take the owner's free-form reply. **Every other question** goes through codemap where
  it is open (`references/codemap-workflow.md`, *Asking*), and otherwise into
  `RECORD/questions-<n>.md`: each question in the step's order, its options as `[ ]` boxes carrying
  what the step says an option carries (the recommendation first and marked), and a blank line for
  the owner's own words. End the turn saying the file is ready, and read it when the owner says they
  have marked it with `[X]` or filled it in. Never skip a question or continue past one unanswered:
  a later batch waits for the earlier one's answers, written to `owner.md` as `K3` says.
