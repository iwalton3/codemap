# ez-assess rules

Rulings are quoted with their date. Lines marked *(session default)* were chosen by the building
session in place of a ruling: each is reversible, and the owner may overturn it.

## Purpose

- **P1.** Owner, 2026-11-17: *"the goal of the document is to repair the mental model of someone who
  just handed off a large piece of work. Any questions or uncertainties will just be brought up with
  the model. What is important is making sure that the document is accurate and covers the major
  risks a PR presents, since the document would be a large part of how the final sign-off for a PR
  happens. The place this would sit is after review triage rounds and /codemap-review converge,
  before the user approves a change set that is too long to read themselves (see COD-18)."*
- **P2.** Human review is a perplexity evaluation (COD-18): hold a prior, read the change, attend to
  the residual. The owner's prior is their rulings and nothing else (owner, 2026-11-19, on what the
  baseline is: *"Rulings only"*). The report gives the residual against it.
- **P3. An intent check, not a correctness review.** Owner, 2026-11-19: *"This run is downstream the
  codemap review process, the assumption is the review has converged and this is the "intent check"
  -- Did we build the right thing?"* So the report covers where the change departs from what the
  owner chose, what was decided without them, what existing users will meet, and what is missing.
  A defect in code that does what was intended is review's, and stays out unless it changes what a
  user meets.

## Scope and size

- **S1. The body of work.** Owner, 2026-11-17: *"Generally it is the diff on the PR or for
  assessment scoped to a specific area, "the files an agent would read if understanding the reported
  work". If in doubt, ask as a part of the skill."* A PR gives base and head. A branch is compared
  with the default branch, unless the work is obviously a stack or a hotfix; then ask. A description
  is resolved to files, and the list is shown to the owner before anything runs.
- **S2. The size line.** Owner, 2026-11-17: *"PRs less than 1 KLOC of production code changes
  usually just get read, unless I take a glance at it and it feels beyond my modelling capacity at
  that moment."* Production lines are additions plus deletions outside tests and records, as
  `scripts/stage.py` counts them (owner, 2026-11-17, confirming that reading: *"correct"*). Under
  1,000 lines, the skill says the change is small enough to read and writes the short note (`N`). It
  always prints the count and what the count left out. The owner can ask for the full report.
  Whether a change feels beyond them is their judgement, so the skill never makes it.
## The owner's rulings: the baseline

- **B1. Where they are found.** `scripts/find_records.py` searches the triage, plan and assess
  stores under `$(git rev-parse --git-common-dir)`, plus every destination a `CLAUDE.md` names for
  `triage-review` or `ez-plan`. Destinations inside the working tree are searched on **every local
  branch**, not only at the head, because a unit's records can ride another branch's PR (Acme.API
  #473's did). A record matches when it names the PR (as `#<n>`), its branch, or its card. The card
  key pulls in the card's whole history, unrelated records included, so the owner corrects the
  list before anything runs.
- **B2. What counts as a ruling.** The owner's verbatim answers and any option they picked,
  "(Recommended)" included. Owner, 2026-11-17: *"Things which are chosen via a picker do count, but
  if a surprise is found downstream of that decision, it should still be reported."* Rulings quoted
  at the site they change (a contract, `DESIGN.md`, a `CLAUDE.md`) count too.

  A picked "(Recommended)" option is a full ruling, weighed more strictly. Owner, 2026-12-07:
  *"Let's say for now a '(Recommended)' is a full ruling although one where consequences should be
  weighed more strictly, it should count for less if the user had express mode enabled because
  that implies they are already skimming things."* So *(the session's reading of both)*:
  - every consequence downstream of it is a candidate (`C`), whether or not its question showed it;
  - where its run ran under express mode it counts for less: it is listed as a ruling marked
    "recommended, express", and a change resting on it is reported as following a pick made while
    skimming, not a confirmed intent. A run ran under express mode where its records carry the
    mark *"express mode, not asked"* (`ez-plan`'s `M`), which every express run that reached the
    planning opening carries; an express run that ended before the opening carries none, and its
    picks are read as non-express.
- **B3. What does not count**, because nobody chose it. Owner, 2026-11-17: the decision log is
  *"text which was read and if bulk approved was approved because nothing reached the threshold of
  salience for the human to bother correcting it"*. So the following are excluded:
  - the answer to "is anything in the decision log a problem?", in records before 2026-12;
  - the answer at a plan's final summary where it refuses nothing, and the summary's own text,
    which is the session's; an item the owner names there is a ruling (round
    `2026-12-01-summaries-sweep-and-replay`: the session's decision, shown to the owner);
  - express-mode defaults (*"express mode, not asked"*);
  - process answers (how to plan, where to execute);
  - anything marked as the session's decision, the session's reading of an answer, or something
    the owner "answered next without objecting" to;
  - anything an errata section says is not the owner's;
  - a generic assent — "yes do this", "sure", "apply the suggestion", "your lean is fine", "go
    ahead" — to a question the record marks as asked in text, or in a discussion the record heads
    as one. It is possible disengagement, so it is not a ruling on the text's body or on the
    discussion's. Where the owner's own words there restate the ruling or a consequence of it, it
    still counts: the owner's engagement test, *"If the user restates a ruling or a consequence of
    it, it counts as engaged."* (2026-12-07, as in `ez-plan`'s `summary.md`). Owner, 2026-12-07:
    *"Part of the record if the user references the thing, a generic "yes do this", "sure", "apply the
    suggestion" counts as possible disengagement."* and *"If they answer with a generic "yes do
    this", "sure", "apply the suggestion", it still counts as possible disengagement for analysis
    purposes."*; and, in round `2026-12-07-post-apply-sweep-2`, the picks "Candidate, not ruling
    (Recommended)" and "Discussions too";
  - a superseded ruling, which gives way to what replaced it. A ruling is superseded only where the
    record marks it so: a ruling marked superseded, an errata saying so, or the owner's words saying
    that one ruling replaces another. A later ruling that contradicts an earlier one supersedes
    nothing by itself (`C`).

  Each excluded item is a **candidate** for the report (`C`), not noise.
- **B4. One filter, shared.** A fresh agent (`prompts/filter.md`) applies `B2` and `B3` once and
  writes `rulings-filtered.md`, which holds the rulings and the items filtered out. The reader and
  the verifier both read that file, so they never disagree about what the owner chose. The short
  note filters for itself.
- **B5. When the rulings are far off.** Owner, 2026-11-19: *"if the rulings are very far off the
  skill should ask the user what they think the change does."* After the filter, the session reads
  `rulings-filtered.md` against the change's description and the counted files. If there are no
  rulings, or they speak to well under half of what the change does *(session default)*, it asks
  the owner, in one standalone question, what they think the change does. Their answer goes into
  `rulings/` as `owner-assess.md` and into `rulings-filtered.md` as a ruling, quoted and dated.

## Candidates

- **C.** These are the report's raw material:
  - what the change does that departs from the rulings;
  - what the rulings called for that is absent, because a diff cannot show an omission;
  - every item `B3` excludes that shaped the change;
  - any consequence downstream of a ruling (picked or verbatim) that the ruling's question never
    showed the owner;
  - every consequence downstream of a picked "(Recommended)" option, shown or not (`B2`), and, where
    that pick is marked "recommended, express", that a change resting on it follows a pick made
    while skimming;
  - two live rulings that contradict each other, neither marked superseded. Report it as a
    conflict, quote both, and treat neither as governing. A plan's final summary reporting a side
    effect of an answer on an earlier ruling, which the owner let pass, leaves exactly this (owner,
    2026-12-07: *""Not ruled on" is more honest."*).

## The run

- **R0. Every agent gets a directory of its own**, holding copies of exactly its inputs and nothing
  else, because an agent that can list a neighbouring directory may read it.
  - `filter/`, the filter's: `rulings/`.
  - `reader/in`, the report's: `code.diff`, `rulings/`, `records/` and `rulings-filtered.md`.
  - `verify/`, the verifier's: the same inputs as `reader/in`, plus the report and its evidence.
    On a short note no filter runs, so it holds `note/`'s inputs plus the note and its evidence,
    and the note's own list is pasted into the prompt as `<NOTE-FILTER>` (`prompts/verifier.md`).
  - `note/`, the short note's: `code.diff`, `rulings/` and `records/`.

  Each writer has its own output directory.
- **R1. Filter.** `B4`.
- **R2. Enumeration and report.** A second agent (`prompts/reader.md`) enumerates what the change
  does that matters for sign-off and the candidates (`C`) into `compare.md`. It then plans the
  report briefly in `outline.md`: what it must say and in what order, and why. Then it writes the
  report and `evidence.md` in the form (`references/form.md`). Owner, 2026-11-19, on making the form
  more structured: *"I'd be careful of making the report too templated, what makes it work well is
  it's just text. What might be a good idea would be a brief planning of what the report should say
  and how to order it."* So the outline is the reader's own plan, never a fixed template.
- **R3. Verification.** A third agent (`prompts/verifier.md`) checks every claim against the code at
  head and the records. Who decided what is checked against the list the writer filtered with —
  `rulings-filtered.md` on a full report (owner, 2026-12-07, picked "Verifier reads the filter
  (Recommended)"), and the short note's own list on a note, which the session's reading of `B4`'s
  reason adds — and what was put to the owner, and when, against every `owner.md` and decision log
  found in `B1`, not only those the writer cited. It also lists major risks the report missed,
  within `P3`.
- **R4. Correction.** The session applies the verifier's ratings to the report. A wrong claim is
  removed. A partly correct or misleading claim is narrowed to what the verifier confirmed. The
  session writes no new claim into the prose; any new sentence goes back through the verifier
  first. The uncorrected report is kept in the record next to the corrected one, so the corrections
  can be audited.
- **R5. Revision.** Owner, 2026-11-19, agreeing that missed risks go back to the writer rather than
  onto a closing line: *"Yes agreed"*. When the verifier lists missed risks, the reader is launched
  again with the corrected report and that list. It works each risk into the part of the report it
  belongs to, re-plans the order if it must, and keeps the length within the form. The verifier then
  checks the new and changed sentences only, and the session corrects them as in `R4`. One revision
  round *(session default)*. A risk still unplaced after it goes in one closing line, marked as
  found on verification.

## The short note

- **N.** Under the size line (`S2`), one agent (`prompts/short-note.md`) writes at most half a page.
  It says the change is small enough to read, then gives only what reading the diff will not show:
  - code outside the diff the change now interacts with;
  - decisions in it that the owner did not make;
  - what is untested;
  - consequences for existing users.

  It is verified and corrected like a report (`R3`, `R4`). Tested once, on Acme.API #473 on
  2026-11-17: it found one of the two things set beforehand as its pass condition, and missed
  credit verification's narrower rule.

## Record and delivery

- **K1. The record** goes in `$(git rev-parse --git-common-dir)/assess/<YYYY-MM-DD>-<slug>/`, or
  where a `CLAUDE.md` names a destination for `ez-assess`. It holds `inputs.md` (matched records,
  the size summary), `rulings-filtered.md`, `compare.md`, `outline.md`, the report at each stage,
  evidence and both verifications. It stays out of the working tree by default, because a project
  that commits its records into the PR would carry the report with it *(session default)*.
- **K2. Delivery.** The final report is published as an Artifact page where the session has the
  tool, and printed in the message where it does not *(session default)*. Nothing else from the run
  is shown to the owner.
