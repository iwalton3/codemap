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
  - anything an errata section says is not the owner's.
- A superseded ruling gives way to what replaced it.
- The question texts are context the owner read, and you may use them as such.

**Write `<FDIR>/rulings-filtered.md`** with two lists:
- **Rulings:** each one quoted or closely paraphrased, with its record and the date.
- **Not rulings:** each item filtered out, with its record and the reason.

Return a 3-line summary.
