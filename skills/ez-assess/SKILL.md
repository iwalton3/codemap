---
name: ez-assess
description: A sign-off report on a change too large to read, written to repair the owner's mental model of work they handed off. It finds the owner's own rulings for the work (what they chose, never what they bulk-approved) and reports the residual - an intent check, after code review has converged: what departs from them, what was decided without the owner, and the major risks - in 1-2 pages of plain prose, every claim verified against the code. Under 1 KLOC of production code it says the change is small enough to read and gives only what the diff cannot show. Runs after review rounds have converged, before sign-off.
argument-hint: "<PR number or URL | branch | description of the area to assess> [scope in your own words]"
---

Human review worked as a perplexity evaluation: hold a model of the code, read the change, attend
to where it departs from what you expected (COD-18). At the volume agents produce, the model cannot
be maintained by reading. This skill reports the change against what the owner actually chose.
**It reports. It never fixes, comments on the PR or pushes.**

`SKILL_DIR/references/rules.md` holds the rules and their rulings; the steps cite them by ID. Where
a step disagrees with them, the step is the defect. `SKILL_DIR/references/form.md` is the report's
form. Read both before step 1. `SKILL_DIR` is the absolute base directory the skill loader printed.

## Steps

1. **Resolve the change** (`S1`).
   - Find base and head, and a checkout at head. Use the PR's own worktree if `git status` shows it
     clean and at the PR's head commit. Otherwise make a detached worktree in the scratchpad.
   - For a description, list the files, and show the list before going on.
   - Pick a slug. Make `RECORD` (`K1`) and a staging directory `RUN` in the scratchpad, with the
     agents' directories under it (`R0`).
2. **Find the rulings** (`B1`). Run

       python3 SKILL_DIR/scripts/find_records.py --repo <checkout> --term '#<n>' --term <branch> \
         --term <card> --dest <in-tree record dir>... --copy-to RUN/found

   with one `--dest` per in-tree destination a `CLAUDE.md` names for `triage-review` or
   `ez-plan`. Add the change's description to `RUN/found/records/`.
3. **Stage and count** (`S2`). Run

       python3 SKILL_DIR/scripts/stage.py --repo <checkout> --base <base> --head <head> \
         --out RUN/staged --records <in-tree record dir>...

4. **Ask once**, in one message, then write `RECORD/inputs.md`. The message covers:
   - the matched records and the term each matched on;
   - the size count, and what the count left out;
   - the mode: the short note under the line, the full report otherwise;
   - whether any records are missing, or wrongly matched.

   Once the owner has corrected them, delete the rejected records' files from `RUN/found`, and copy
   the inputs into each agent's directory (`R0`): `RUN/found/rulings` to every directory, and
   `RUN/found/records` and `RUN/staged/code.diff` to every directory but the filter's. For a short
   note, go to step 8.
5. **Filter** (`R1`, `B4`). Fill in `prompts/filter.md` and launch it. Read `rulings-filtered.md`
   against the change (`B5`): if the rulings are far off, ask the owner what they think the change
   does, and add their answer. Then copy `rulings-filtered.md` into `reader/in` and `verify/`.
6. **Report** (`R2`). Launch `prompts/reader.md` from `reader/in` to `reader/out`. Copy the report
   and evidence into `verify/` as `report.md` and `report-evidence.md`, the label being `report`.
7. **Verify and correct** (`R3`, `R4`). Launch `prompts/verifier.md` on `verify/`. Keep the
   uncorrected report, then apply its ratings.
   - **Revise** (`R5`) if it listed missed risks: put the corrected report and the list in
     `reader/in` as `report.md` and `missed.md`, and launch the reader again on a revision into
     `reader/out2`. Copy its report and evidence into `verify/revision/`, launch the verifier on
     the revision, and apply its ratings.
   - Go to step 9.
8. **Short note** (`N`). Launch `prompts/short-note.md` on `note/`. Copy the note and evidence into
   `verify/` as `note.md` and `note-evidence.md`, the label being `note`. Launch the verifier on
   `verify/`, `<NOTE-FILTER>` filled from `short-note.md` (`prompts/verifier.md`), and apply its
   ratings.
9. **Deliver** (`K2`). Publish the report or the note and nothing else from the run. Copy the run's
   files into `RECORD`.
