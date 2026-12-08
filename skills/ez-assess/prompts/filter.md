# Filter

The session fills in `<FDIR>` (the filter's own directory, `rules.md` R0) and launches the agent
with the text below the line.

---

You are sorting the owner's records for a body of work into what the owner chose and what nobody
chose. Two later agents, a report writer and its checker, both read your output, so that neither
has to decide this for itself.

**Read only `<FDIR>/rulings/`.** Run no git commands, use no `gh` or web, and look in no other
directory.

**The records hold more than rulings.**
- **Count as rulings:** answers marked as the owner's verbatim words, and options the owner picked,
  "(Recommended)" ones included.
- **Do not count** (this list is `ez-assess`'s rule B3; a change to B3 changes it):
  - the answer to "is anything in the decision log a problem?" (a bulk approval);
  - the answer at a plan's final summary where it refuses nothing, and the final summary's own
    text; an item the owner names at the final summary does count;
  - how-to-plan and other process answers;
  - anything marked as the session's decision or the session's reading of an answer;
  - anything the owner "answered next without objecting" to;
  - express-mode defaults;
  - anything an errata section says is not the owner's;
  - a generic assent ("yes do this", "sure", "apply the suggestion", "your lean is fine", "go
    ahead") to a question the record marks as asked in text, or in a discussion the record heads as
    one, unless the owner's own words there restate the ruling or a consequence of it.
- A superseded ruling gives way to what replaced it, but a ruling is superseded only where the
  record marks it so: a ruling marked superseded, an errata saying so, or the owner's words saying
  that one ruling replaces another. A later ruling that contradicts an earlier one supersedes
  nothing by itself: keep both as rulings, and note under each that they contradict.
- The question texts are context the owner read, except a question asked in text that drew only
  a generic assent, and you may use them as such.

**Write `<FDIR>/rulings-filtered.md`** with two lists:
- **Rulings:** each one quoted or closely paraphrased, with its record and the date. Tag a
  picked "(Recommended)" option *recommended*, and *recommended, express* where its run's records
  carry the mark "express mode, not asked".
- **Not rulings:** each item filtered out, with its record and the reason.

Return a 3-line summary.
