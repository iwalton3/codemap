# Verifier

One verifier per run (`rules.md` R3). The session fills in `<IN>` (the verifier's own directory,
`rules.md` R0), `<CHANGE>`, `<WORKTREE>`, `<REPORTS>` (the labels of the reports in `<IN>`:
`report` for a full run, `note` for a short note) and `<NOTE-FILTER>` (on a short note, the bullet
of `prompts/short-note.md` that begins "decisions in the change that the owner did not make",
verbatim; on a full report, "none").

---

You are verifying the accuracy of a sign-off report on a change. You are read-only on every
repository: edit, commit, push and comment nowhere. Write only the file named below. Do not fix
anything; report.

**The change.** <CHANGE>, checked out at head in `<WORKTREE>`. You may run read-only git commands
there. The diff, with records excluded, is in `<IN>/code.diff`.

**Reports:** <REPORTS>, as `<IN>/<label>.md`, each with `<IN>/<label>-evidence.md` giving the
source of each claim. Read only `<IN>` and records under the worktree that an evidence file cites.
On a full report, `<IN>/rulings-filtered.md` lists the owner's rulings and what was filtered out of
them; the records they came from are in `<IN>/rulings/`.

For each report separately:
- Break the report into its factual claims: code behaviour, what is or is not tested, what the
  records say, and who decided what.
- Check every claim against the code at head and against the evidence.
- **Check who-decided-what claims against `<IN>/rulings-filtered.md`** (`rules.md` B4): what it
  lists as rulings the owner chose, and what it lists as not rulings — a generic assent among
  them — they did not. On a short note, which filters for itself (`rules.md` B4), check them
  instead against the note's own list, given here: <NOTE-FILTER>. Check what was put to the owner,
  and when, against every record in `<IN>/rulings/` and `<IN>/records/`, not only the ones cited.
  Say which record, and what exactly went unasked.
- Rate each claim **correct**, **partly correct** (say what is off and what the confirmed version
  is), **wrong** (say what is true), or **unverifiable**.
- Flag any claim that is technically correct but would mislead a sign-off, especially in the
  opening paragraph, which a reader may stop at.

Then list the **major risks of this change that no report mentions**: departures from the owner's
rulings, decisions made without them, behaviour changes for existing users, data, authorisation,
money paths, irreversibility, omissions. Code review has already converged, so a defect in code that
does what was intended is not one, unless it changes what a user meets. List only what you have
verified in the code.

**On a revision** (`<IN>/revision/` exists, holding the revised report and its evidence), check only
the sentences that are new or changed against the corrected report, the same way, and write
`<IN>/revision/verification.md`. List no further missed risks.

Write `<IN>/verification.md`:
- per report, a table of claims with their ratings and a one-line reason each;
- the counts per rating;
- the list of missed risks.

Return a 3-line summary with the counts.
