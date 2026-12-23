Read `SKILL_DIR/references/codemap-workflow.md` at entry if not already read. Its capability and record-identity rules apply before publishing or consuming authority.

**Where the findings are about a versioned Artifact**, read `references/claude-artifact.md` first: the
unit is the replay alone, the tree does not apply, and the record and the blame change.

For a versioned Artifact unit, read `references/claude-artifact.md` first and skip the ordinary
unit/tree/git record resolver. Preserve the existing outside-replay RECORD placement and artifact
URL/version identity; never resolve its record under the temporary replay's git common directory.

## The unit

Establish the unit from the findings, the owner's reference and the work you hold, and **say it**:
each member's absolute path and why it belongs (`references/shared.md` U). The owner may correct
it; it is not a question. The repository you are running in is the **primary**.

Say **the logical unit of work** with it — a branch, a ticket or a feature group — the same way:
correctable, not a question (`references/shared.md` S2). `steps/4-route.md` finds the previous
round by it.

## The tree

Run `references/shared.md` G1 — nodes 2 and 3 — with `git -C <member>` on every member, and never
`git add -A`. Beyond it:

- where an earlier report is what objects, recommend committing it; the owner's answer is not recorded;
- where anything unusual aborted it, survey every member again when the owner says to resume;
- a stop under G2 names the blind sorter too, once it is launched below;
- each commit made here is that member's **in-flight commit**: on the diagnosis route the readers and
  the triager are told it is not a repair round.

## The record

Choose the slug from the review — a few words naming what it reviewed — and create `RECORD` from
the primary before anything is saved:

    python3 SKILL_DIR/scripts/run_record.py --repo REPO --skill triage-review --slug <YYYY-MM-DD>-<slug>

Use the returned absolute `record` path as `RECORD`; retain its repository identity.

**Unless a `CLAUDE.md` in scope names a destination for this skill by name**, in which case create
it there, a relative path taken from the primary's working tree root (`references/shared.md` K1).

Then settle how it is kept, once, and say which: `git check-ignore -q <RECORD>` in the primary.
Ignored, or under `.git/`, and nothing is committed. Otherwise **every step commits what it wrote to
it before that step ends** (`references/shared.md` K2). Tell the owner its path and whether it is
committed.

**Where `--decisions` was given**, copy each file verbatim into `RECORD/open-decisions.md`, under a
heading naming its path, and number its decisions O1..On in the order they appear. They are not
findings: nothing below sorts, blames or lands them, and no sorter is given them.

**Write `RECORD/findings.md` first** (`references/shared.md` S2): F1..Fn in the order received,
across every source, under a heading per source, each under its own heading `### F<n>`, with the
source's own id in brackets where it has one and **its full text, copied — never a pointer**. One
comment making two claims is still one finding; clustering decides what it covers. Every later step
names findings by F-number.

## Purpose — documents only

Where the artifact is a document, write one or two sentences: what it is for, and for whom
(`references/shared.md` S1). Where you cannot, write `not stated` and ask nobody. On code, skip
this.

## The walls

Find what already decides fixes in this unit, for both sorters to cite: `docs/rules/INDEX.md` and
the area docs it points to, and the `## PRINCIPLES` section of each `CLAUDE.md` in scope, the user's
global one included. Where the project generates `docs/rules/`, regenerate it first, every round,
whether or not it is there: `references/codemap-workflow.md`, *The rules*. Note each path, or
`none`, in `sort.md`'s round section, where `ez-plan` reads them. A project with neither is sorted
as before: what settles an item can then only be a sibling in the code or the finding's own check.
Read no earlier triage or plan records for this.

## Cluster by cause

Write `RECORD/clusters.md` yourself, before anything sorts (`references/shared.md`, *Clustering*):
C1..Cn, each with its cause in one sentence — what, fixed, would make its findings go away — and
`covers F…`. The same claim reported twice is one cluster; the same cause at several sites is one
cluster. A finding making two claims goes in two. **Order and add only**: judge nothing — no
validity, no group, no fix — and drop nothing. Then check that nothing was lost:

    comm -23 <(grep -oE '^### F[0-9]+' RECORD/findings.md | grep -oE 'F[0-9]+' | sort -u) \
             <(grep -oE '\bF[0-9]+\b' RECORD/clusters.md | sort -u)

It prints every finding no cluster covers; it must print nothing. The ids come from the headings
only: a finding's text often quotes another review's `F<n>`, which is not one of this round's.

## Launch the blind second sort

**R3. Two sorts of the clusters, one blind.** The session sorts them (`steps/2-sort.md`), and a
second sorter sorts the same clusters without seeing that sort. Launch it **always, and now, before
blame**, and **do not wait on it**: go straight on to blame. It sorts only — no blame, and no purpose
to work out. Give it nothing of your own reading beyond the clusters, which are
ordering and not a sort:

> Sort these review findings. You are read-only and propose no fixes.
>
> - the findings, numbered: `RECORD/findings.md`, and clustered by cause: `RECORD/clusters.md`
> - what already decides fixes here: `<the docs/rules/ paths and the CLAUDE.md files with a
>   PRINCIPLES section, or "none">`
> - what the artifact is for: `<the purpose sentences, "not stated", or "code">`. *Out of scope*
>   is a verdict only on a document with a stated purpose: never on code, and never where it is
>   `not stated`.
> - the sorting rules — sorting the clusters, the covers format, the two kinds, the definitions,
>   the defect-pattern rule, the group-1 exclusions, what settles an item and its level: follow
>   `SKILL_DIR/prompts/sorter.md`
> - the artifact: `<each member's absolute path and commit, or for a document, the version under
>   review>`
>
> Per item: the findings it covers (`covers F4, F30`); a group; for group 1 its kind, the sites
> you counted and the command; for group 5 its refutation; what settles it; its level, with any
> level-5 fork spelled out; and what the "why" rests on.
>
> **Write your finished sort to `RECORD/sort-b.md` yourself**, and **return nothing of it in your
> reply** — not the sort, not a summary, not what you made of any one finding. Another sorter is
> reading the same findings while you work, and your reading must not reach it. Reply only that the
> file is written.

`steps/3-blind-sort.md` collects it.

## Blame every finding

**R1. Fixes on fixes** is a relation with two ends — this round's findings landing in an earlier
round's fixes — and both are checked.

- **The findings' end, first.** Findings are a review of the work only where they came from one. Where
  what you were handed is **new work against existing code** — a bug tracker's issues, a feature
  list, a report from outside the project — no finding is fixes on fixes whatever blame reaches, and
  blame only records where each lands. Say which it was in one sentence, for the round section of
  `sort.md`.
- **The fixes' end.** For each finding, blame the lines it names in the member that holds them — `git
  log -L`, or **blame with `-M -C -w`**, so a moved line is attributed to the commit that wrote it. It
  is fixes on fixes where that reaches a commit with a `Review-round:` trailer or a message saying it
  applied review findings, **and that commit wrote those lines** rather than only moving them.
  Confirm with `git show <sha> -- <path>`: deleting a line at one place and adding it at another is a
  relocation. A `Work-plan:` commit is not a review fix.
- **The owner's rulings are not fixes.** A commit that only records the owner's words — `owner.md`,
  `owner-late.md`, anything under a run's `RECORD`, a file of rulings — is never fixes on fixes,
  whatever its trailer or message says. A commit mixing a ruling with a fix counts only where blame
  reaches the fix.

Write down, per finding: fixes on fixes or not, the member and the commit. Nobody is asked anything
here, except on a versioned Artifact (`references/claude-artifact.md`).

Next: `SKILL_DIR/steps/2-sort.md`.
