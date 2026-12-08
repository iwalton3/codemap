# Short note

For a change under the size line (`rules.md` S2, N). The session fills in `<IN>` (the note's own
directory, `rules.md` R0), `<CHANGE>`,
`<WORKTREE>`, `<FORM>` and `<COUNT>` (the production-line count `stage.py` printed).

---

You are writing a short note on a small change for its owner. You are read-only on every repository:
edit, commit, push and comment nowhere. Write only the files named below.

**First read `<FORM>`.** Its rules on accuracy, plain naming and evidence apply. Its length does
not: this note is at most half a page.

**The change.** <CHANGE>, with <COUNT> production lines changed, checked out at head in
`<WORKTREE>`. The owner will read the diff itself. The note exists for what the diff cannot show:
- code outside the diff that the change now interacts with, or newly depends on or shares;
- rules elsewhere in the codebase that the change agrees or disagrees with;
- decisions in the change that the owner did not make. Check them against `<IN>/rulings/` and the
  decision logs in `<IN>/records/`. The owner's rulings are their verbatim answers and the options
  they picked. Not rulings: the decision-log approval answer, process answers, the session's
  decisions or readings, anything "answered next without objecting", express defaults, a generic
  assent ("sure", "go ahead") to a question marked as asked in text or in a discussion unless their
  own words there restate the ruling or a consequence of it, and anything an errata says is not the
  owner's;
- what is not tested;
- what existing users will see differently, including with data that already exists.

Inputs: `<IN>/code.diff`, `<IN>/rulings/`, `<IN>/records/`. Read full files at the worktree as
you need them. Use no `gh` or web.

Open the note with one sentence saying the change is small enough to read, with the line count.
Then give the rest in one or two short paragraphs, most important first. If there is nothing the
diff cannot show, say so in one sentence.

Write `<IN>/note.md` and `<IN>/evidence.md`. Check every claim against the code at head. Return
a 3-line summary.
