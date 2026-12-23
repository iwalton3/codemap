"""Owner ruling (2026-09-18): when a wording is deliberately retired, a test fails if it
comes back.

The dumbest way a prose artifact rots is literal resurrection — a rule changes at one site
and a stale copy of the old wording survives at another, or gets pasted forward from it.
The sweep reviewer agent finds these, but it costs a round trip and it only runs when
someone remembers to run it; four of the seven misses in the round that prompted this were
exact strings that had already been struck somewhere else.

This catches only that: a phrase that was removed on purpose reappearing anywhere in the
shipped artifact. It says nothing about semantic drift — a rule restated correctly in new
words passes here and is still the reviewer agent's job. Retiring a *concept* without
adding its wording here leaves this test silent, which is the expected division of labour
and not a gap to be closed by making the patterns cleverer.

**Adding to the list.** When a round retires a wording, add it with the round that did it
and one line on what replaced it. Never add a phrase that merely *should not* be written:
this list is for wordings that existed, were removed, and would be wrong to see again.
Removing an entry needs the same care as adding one — it is how a retired rule gets
un-retired by accident.

**Markdown files are matched after soft wraps are joined** (owner ruling, 2026-09-18:
"we should probably update the test to use markdown-style line normalization rules").
Before that, an entry's behaviour depended on where a line happened to break: a phrase
spanning a wrap was invisible, and — worse — an over-broad entry could sit one reflow away
from failing the suite on correct prose without anyone knowing. That was live. The entry
`"the session says so rather than"` did not match `contract.md`'s legitimate "there the
session says so rather than picking a side on the owner's behalf" **only** because the
wrap fell between "the" and "session".

Joining is per block, not per file: a run of soft-wrapped lines becomes one logical line,
but a heading, list item, table row, blockquote, fence or rule starts a new one. Without
that, two adjacent list items join and a phrase matches across a boundary that does not
exist in the rendered document. Non-Markdown files are matched as-is.
"""

import os
import re
import unittest

from _repo import SKILL_DIR

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

# The swept surface: the shipped skill, plus the files CLAUDE.md's sweep rule names.
# `ideas/` is the historical record and `breakfix-review/` is a different skill; a retired
# phrase is expected to survive in both, and in `.git/`'s round records.
EXTRA_FILES = ["dist/README.md", "DESIGN.md", "README.md", "CLAUDE.md", "AGENTS.md"]
# ez-plan shares the contract (references/shared.md) and is swept with triage-review.
EXTRA_DIRS = ["ez-plan"]

# phrase -> (round that retired it, what replaced it)
RETIRED = {
    "ask them in text": (
        "2026-12-14-questions-on-page",
        "shared.md Q1: context that won't fit a picker goes on ez-plan's page where there are many questions, and in plain text otherwise (owner, 2026-12-21)",
    ),
    "must not be told the other exists": (
        "2026-12-14-skill-cleanup",
        "diagnose-4: the lens readers must not see each other's work; their prompt names the pair",
    ),
    "You write that one file and nothing else": (
        "2026-12-14-skill-cleanup",
        "drafter.md: one file in the repositories and the record; trials go in a scratch copy",
    ),
    "Z14 item 6": (
        "2026-12-14-skill-cleanup",
        "ez-plan Z16, *Where it goes*: its items are cited by name",
    ),
    "small set of concrete answers where naming": (
        "2026-12-14-skill-cleanup",
        "diagnose-5: an easy move may be open-ended; it is written without options and discussed",
    ),
    "Write one plan's final summary": (
        "2026-12-14-skill-cleanup",
        "ez-plan step 3: one launch message for the reused and the fresh agent, naming prompts/summary.md",
    ),
    "A plan holds the owner's intent": (
        "2026-12-07-question-rules-sweep",
        "K5: a plan's items hold the owner's intent; its final summary, headed as the session's text, does not",
    ),
    "before drafting or handing off": (
        "2026-10-02-planning-only-rule",
        "ez-plan references/planning-only.md: the record is written when the skill starts, once the topic check passes (W2)",
    ),
    "one write made just before drafting": (
        "2026-10-02-planning-only-rule",
        "DESIGN.md quotes the owner's D1 ruling: once when the skill is started (W8)",
    ),
    "launch the drafter — except on a planning-only conversation": (
        "2026-10-02-planning-only-rule",
        "references/planning-only.md: on a planning-only conversation, draft the full plan yourself (W7)",
    ),
    "on a planning-only conversation, everything still current": (
        "2026-10-02-planning-only-rule",
        "references/planning-only.md: a later discussion appends to the start-time record (W4)",
    ),
    "neither enumerated the work items nor checked": (
        "2026-10-02-planning-only-rule",
        "ez-plan references/planning-only.md: \"did not both list the work items and check them\" (E1)",
    ),
    "nothing before planning this work": (
        "2026-10-02-planning-only-rule",
        "steps/1-input.md only: \"solely about planning this work, with no unrelated work or code review before "
        "it\" (N1)",
    ),
    "still offers Plan Later on length": (
        "2026-10-02-planning-only-rule",
        "DESIGN.md quotes D2: Plan Later on a lot of work during planning (H2)",
    ),
    "read both entries in `sort-a.md` and `sort-b.md`": (
        "2026-10-02-release-stack-and-auth-sweep, I9",
        "ez-plan settling.md's first pass reads both readings where `sort.md` keeps them; the raw sorts go "
        "to nothing downstream of the arbitrator",
    ),
    "both entries' evidence": (
        "2026-10-02-release-stack-and-auth-sweep, I9 sweep",
        "settling.md Z14: \"both readings' evidence\"",
    ),
    "<records repo>/.git/": (
        "2026-10-02-release-stack-and-auth-sweep, I6",
        "the run record under `$(git rev-parse --git-common-dir)`, or a CLAUDE.md destination",
    ),
    "run record in `.git/reconsolidate/`": (
        "2026-10-02-release-stack-and-auth-sweep, I6",
        "reconsolidate's *Where records live*: `reconsolidate/<date>/` under the common directory",
    ),
    "Done with this pass": (
        "2026-10-01 ez-plan page, owner: drop the button",
        "the page's Done button; it wrote passes/<round> but nothing woke the yielding session, "
        "so the owner tells the session instead",
    ),
    "press Done": (
        "2026-10-01 ez-plan page, owner: drop the button",
        "the page's lede: \"Tell the session when you're done with a pass.\"",
    ),
    "Start Planning Now": (
        "2026-09-30 ladder redesign of ez-plan",
        "the opening's planning options are Plan with Questions and Plan with Artifact (Z5); "
        "\"Start Planning Here\" and \"list form\" are not listed because DESIGN.md's history "
        "quotes them under superseded notes",
    ),
    "walk through decisions, a subagent drafts": (
        "2026-09-30 ladder redesign of ez-plan",
        "the Start Planning Here line; replaced by the two planning modes' lines (Z5)",
    ),
    "pattern fixed at every site": (
        "2026-09-30 triage-review redesign, after the page-sweep trial",
        "only isolated defects land early; a pattern is settled in the plan, through the coherence "
        "check",
    ),
    "and no option the default": (
        "2026-12-23 review of the first Opus 5.6 runs",
        "a level-5 fork may carry a recommendation, and is still always asked (settling.md Z14)",
    ),
    "what depends on it, none the default": (
        "2026-12-23 review of the first Opus 5.6 runs",
        "a level-5 fork may carry a recommendation, and is still always asked (settling.md Z14)",
    ),
    "one cause or two, isolated or pattern": (
        "2026-12-23 review of the first Opus 5.6 runs",
        "the arbitrator's third question is which sites, a search and not a verdict (4-route.md R5)",
    ),
    "keep fixing is the default": (
        "2026-09-30 triage-review redesign (session 3f902e76)",
        "a pattern reaching the plan is put as its level-5 fork, each fix with its cost; "
        "fixing every site is one option",
    ),
    'os.path.basename(records) == "triage"': (
        "2026-09-21-rule-sweep",
        "the declaration is the discriminator, not the directory's name: the caller passes "
        "--records-undeclared for the one case nobody named. A name could carry this only "
        "while the skill chose the name",
    ),
    "Which one depends on --records' name": (
        "2026-09-21-rule-sweep",
        "the same retirement, in the comment that documented it",
    ),
    "untracked: the findings, both sorts": (
        "2026-09-21-rule-sweep",
        "dist/README.md's record entry: a record in the working tree is committed as it is "
        "written, so 'untracked' is true only of the default location",
    ),
    "`RECORD` is in its\n  common dir and the report in its working tree, as for code": (
        "2026-09-21-rule-sweep",
        "references/artifacts.md asserted the pre-override path where it meant to defer; it "
        "now points at contract.md's The files, which carries the override",
    ),
    "`.git/` is outside that, `.git/triage/` included": (
        "2026-09-21-record-destination",
        "the lens reader's boundary is stated by what the record holds, not by where it "
        "sits: a CLAUDE.md can now put it in the working tree, where this phrasing would "
        "let the reader open the stuck session's own account",
    ),
    "where its `HEAD` is no longer the tagged sha, stop the same way": (
        "2026-09-21-record-destination",
        "the tag also stands where it is an ancestor of HEAD and every changed path is "
        "under RECORD; the bare form stops every resumed diagnosis whose record is "
        "committed in the working tree",
    ),
    "and a `HEAD` that has moved is a tree that changed under the run": (
        "2026-09-21-record-destination",
        "D6's half of the same rule -- 'Any other HEAD that has moved', after the "
        "ancestry case above",
    ),
    "`references/contract.md` P2)": (
        "2026-09-21-p2-split",
        "P2 was split into P2.1-P2.11 with an index at its head; a citation names the "
        "sub-rule it means, because a bare P2 resolves to 230 lines and 11 subjects",
    ),
    "(`P2`)": (
        "2026-09-21-p2-split",
        "the same retirement, the contract's own internal citation form",
    ),
    "both carriers": (
        "2026-09-18-conformance-implementation-review",
        "P4 names the trailer and the message; 'both' read as trailer-vs-Artifact-label "
        "and both sorters took it that way",
    ),
    "both of `P4`'s carriers": (
        "2026-09-18-conformance-implementation-review",
        "same retirement, the fully qualified spelling",
    ),
    "Two rules survive it": (
        "2026-09-18-conformance-implementation-review",
        "the breakpoint states one exclusion and an explicitly non-exhaustive reminder",
    ),
    "and no others": (
        "2026-09-18-conformance-implementation-review",
        "the survivor list is a reminder, not a closed set",
    ),
    "what survives at node 9, and nothing else": (
        "2026-09-18-conformance-implementation-review",
        "node 20's mirror of the same closed list",
    ),
    "verbatim, always": (
        "2026-09-18-conformance-implementation-review",
        "the record is triggered by a planner needing it, not by the discussion happening",
    ),
    "only the owner overrides it": (
        "2026-09-18-conformance-implementation-review",
        "'don't fix early' stops blocking inside the interrupt and becomes a disclosure "
        "trigger at the gate",
    ),
    "19 nodes": (
        "2026-09-18-conformance-implementation-review",
        "node 20 was appended",
    ),
    "Size, read bimodally": (
        "2026-09-18-conformance-implementation-review",
        "replaced by whether multiple choice would devolve into the 'Other' field",
    ),
    "exempt from `P5`": (
        "2026-09-18-post-rulings-review",
        "the opening choices come before the phase P5 governs and need no exemption",
    ),
    "write the handoff at the end of this file": (
        "2026-09-18-post-rulings-review",
        "the handoff is written in steps/plan-2-plan.md, under node 13",
    ),
    "the handoff is written at the end of this": (
        "2026-09-18-post-rulings-review",
        "the handoff is written in steps/plan-2-plan.md, under node 13",
    ),
    "runs only the tree survey": (
        "2026-09-18-post-rulings-sweep",
        "the resumed entry re-runs node 2's tree survey and node 3 with it; "
        "'the tree survey' is the contract's name for node 2 alone",
    ),
    # The option lines are the picker's own verbiage; they are not restated beside it.
    "The three lines are printed in the message": (
        "2026-09-18-post-rulings-sweep",
        "the three lines are the options' labels and descriptions in the picker",
    ),
    "Print these three lines in the message": (
        "2026-09-18-post-rulings-sweep",
        "the table is the picker's verbiage, not a table restated beside it",
    ),
    "Print both lines in the message": (
        "2026-09-18-post-rulings-sweep",
        "node 20's two lines are the picker's verbiage, not a table beside it",
    ),
    # The breakpoint's guardrails are honoured, not recited to the owner.
    "skill read as no rules left": (
        "2026-09-18-post-rulings-sweep",
        "the rules still bind; the session does not announce them at the breakpoint. "
        "Re-cut from 'say so rather than letting a', which named nothing retired",
    ),
    "leaving the owner to assume a stopped skill has no rules left": (
        "2026-09-18-post-rulings-sweep",
        "same retirement, the contract's spelling. Re-cut from 'the session says so "
        "rather than', which matched correct prose in P6 once wraps are joined",
    ),
    "the same reminder is owed": (
        "2026-09-18-post-rulings-sweep",
        "no reminder is owed; node 20 mirrors node 9 in not reciting them",
    ),
    # The breakpoint's boundary is ceremony-off/protections-on, never named as `P5` whole.
    "`P5` stops here": (
        "2026-09-18-post-rulings-sweep",
        "the breakpoint suspends the ceremony and not the protections",
    ),
    "`P5` stops at it": (
        "2026-09-18-post-rulings-sweep",
        "same retirement, node 20's spelling",
    ),
    "`P5` does not survive the breakpoint": (
        "2026-09-18-post-rulings-sweep",
        "only the four drafting checks stop; the claim check and self-containment do not",
    ),
    "does not lapse when `P5` does": (
        "2026-09-18-post-rulings-sweep",
        "same retirement, the standing duty's spelling in plan-1",
    ),
    "Inside the Discuss First interrupt, none of this applies": (
        "2026-09-18-post-rulings-sweep",
        "it reads over self-containment and the claim check, which do not stop there",
    ),
    "that is the one exclusion": (
        "2026-09-18-post-rulings-sweep",
        "there is not one exclusion; the split is ceremony against protection",
    ),
    "`P5` begins after the choice": (
        "2026-09-18-post-rulings-sweep",
        "P5's four checks begin after the choice; the rest of P5 is not phase-bounded",
    ),
    # Node 9 holds only the choice.
    "node 9, like the other rulings": (
        "2026-09-18-post-rulings-sweep",
        "node 9 is the discuss split; the choice is the only thing ruled there. Re-cut "
        "from 'like the other rulings there', which named neither node 9 nor the choice",
    ),
    # A cancelled run's owner.md is suspended, not barred.
    "rulings are not transcribed either": (
        "2026-09-18-post-rulings-sweep",
        "the requirement is suspended, and owner.md may still be updated",
    ),
    # The trailer's value is stated in P4 and in plan-1; P4 never claimed otherwise truthfully.
    "directory name \u2014 said once": (
        "2026-09-18-post-rulings-sweep",
        "P4 states the value; plan-1 states it too, so 'said once' was never true",
    ),
    # Descriptions render; previews do not.
    "only in an option's description": (
        "2026-09-18-post-rulings-sweep",
        "only previews fail to render, and only on mobile. Re-cut from 'description or "
        "preview', which missed plan-1's backticked spelling -- the site being fixed",
    ),
    "for what a description does not render": (
        "2026-09-18-post-rulings-sweep",
        "descriptions render; the opening choices no longer print separately at all",
    ),
    "`references/contract.md` P2.": (
        "2026-09-22-plan-skill-split",
        "planning moved to ez-plan; P2.1-P2.12 are ez-plan's Z rules (DESIGN.md's ID map)",
    ),
    "`references/contract.md` P3": (
        "2026-09-22-plan-skill-split",
        "the summary and planning questions are ez-plan's Z3 and Z10",
    ),
    "`references/contract.md` P4": (
        "2026-09-22-plan-skill-split",
        "the trailer rule is references/shared.md C",
    ),
    "`references/contract.md` P5": (
        "2026-09-22-plan-skill-split",
        "the drafting checks are ez-plan's Z10; the question protections are shared.md Q1-Q3",
    ),
    "`references/contract.md` P6": (
        "2026-09-22-plan-skill-split",
        "the fix-all guard is ez-plan's Z11",
    ),
    "`references/contract.md` P7": (
        "2026-09-22-plan-skill-split",
        "question altitude is shared.md Q3; supersession is K3",
    ),
    "`references/contract.md` E2": (
        "2026-09-22-plan-skill-split",
        "the tree survey is references/shared.md G1",
    ),
    "`references/contract.md` E3": (
        "2026-09-22-plan-skill-split",
        "git stops are references/shared.md G2",
    ),
    "`references/contract.md` R2": (
        "2026-09-22-plan-skill-split",
        "purpose is references/shared.md S1",
    ),
    "--resume-planning": (
        "2026-09-22-plan-skill-split",
        "resuming a plan is /ez-plan --resume <handoff.md>",
    ),
    "one line and commit": (
        "2026-09-22-decision-rounds",
        "what landed also carries each fix's check: the command, what it did without the fix "
        "and with it, or `no check: <why>` (references/shared.md S2)",
    ),
    "printed in the message one numbered item per line": (
        "2026-09-23-bulk-approval-multiselect",
        "bulk items are numbered in the question's own text, never the message above it "
        "(ez-plan Z10, then in references/contract.md); since 2026-09-30 such items are decided and "
        "logged instead (Z14)",
    ),
    "obviously correct answer the owner is unlikely to rule against": (
        "one-home-per-rule, 2026-12-21",
        "ez-plan Z10: \"Is there one clear and unambiguous answer to this question?\", asked of the "
        "planning questions only",
    ),
    "`Z5`'s fourth test": (
        "one-home-per-rule, 2026-12-21",
        "ez-plan Z5: four lines, the first that fits; the numbered tests are gone",
    ),
    "Where it is close, recommend Discuss First": (
        "one-home-per-rule, 2026-12-21",
        "ez-plan Z5: no tie-break; recommend the first line that fits",
    ),
    "Would a manager be annoyed": (
        "one-home-per-rule, 2026-12-21",
        "ez-plan Z10: \"Would a different answer change what gets built or checked?\"",
    ),
    "`references/contract.md` D5": (
        "2026-09-25-diagnose-split",
        "D5 moved to references/diagnose.md",
    ),
    "`references/contract.md` D6": (
        "2026-09-25-diagnose-split",
        "D6 moved to references/diagnose.md",
    ),
    "`references/contract.md` D7": (
        "2026-09-25-diagnose-split",
        "D7 moved to references/diagnose.md",
    ),
    "`references/contract.md` , *Diagnosis questions*": (
        "2026-09-25-diagnose-split",
        "the diagnosis questions moved to references/diagnose.md",
    ),
    "never a spec, a plan item or something a build follows": (
        "2026-10-06-skills-spec-fit",
        "ez-plan references/mock-up.md: the mock-up itself is never followed; what the owner rules from it is a plan item citing it",
    ),
    "the frame is what wants handing over, which is": (
        "2026-10-06-skills-spec-fit",
        "triager.md: /fable-bailout is deprecated pending a rewrite (owner, 2026-10-06: \"nothing should recommend it\")",
    ),
    "is any of it a problem?": (
        "2026-11-30-field-audit-fresh-eyes",
        "the log goes in plan.md; the owner reads the coherence agent's final summary, which asks "
        "nothing since 2026-12-03 (ez-plan Z16)",
    ),
    "printed in the session's own message": (
        "2026-12-01-summaries-sweep-and-replay",
        "the log is shown in plan.md and on the page; the owner reads the final summary (ez-plan Z16)",
    ),
    "the decision-log question included": (
        "2026-12-01-summaries-sweep-and-replay",
        "shared.md M item 3: the goal rides with the run's first question; the log question is gone",
    ),
    "still ask whether anything in the decision log is a problem": (
        "2026-12-01-summaries-sweep-and-replay",
        "dist/README.md: express ends the plan on the same final summary as anyone",
    ),
    "Answer four questions": (
        "2026-10-22-skills-lessons-deferred",
        "the coherence check asks five: the fifth reads recorded measurements",
    ),
    "Reply in four sections": (
        "2026-10-22-skills-lessons-deferred",
        "five sections, one per question",
    ),
    "Fixes on fixes, and the explanation is written down": (
        "2026-10-22-skills-lessons-deferred",
        "R4's category 1, insufficient buildout: lands, nothing asked",
    ),
    "or this round follows a design change": (
        "2026-10-22-skills-lessons-deferred",
        "a round after a design change is classified like any other",
    ),
    "fail on the claim": (
        "2026-10-22-skills-lessons-deferred",
        "red on the claim, shared.md T1",
    ),
    "A base from 2 or 3": (
        "2026-10-26-express-mode",
        "diagnose.md D7: \"2, 3 or 4\", after the project-named integration branch became step 3",
    ),
    "Every base from 2 or 3": (
        "2026-10-26-express-mode",
        "diagnose.md D7: \"Every base from 2, 3 or 4\"",
    ),
    "its base is `--since`, else the merge-base with `origin/HEAD`": (
        "2026-10-26-express-mode",
        "diagnose-1-checkpoint.md points to D7, the one statement of the base order",
    ),
    "theirs to say. There is no default.**": (
        "2026-10-26-express-mode",
        "triage-review SKILL.md: \"There is no default**, except under express mode\" (shared.md M)",
    ),
    "recorded with the question in `owner.md`": (
        "2026-12-01-summaries-sweep-and-replay",
        "shared.md Q3: recorded with the question wherever that question is recorded — owner.md, "
        "or sort.md for the route and node-4 questions (I6)",
    ),
    "agent decided, not in the final summary": (
        "2026-12-01-summaries-sweep-and-replay",
        "ez-plan Z16: no left-out mark; the final summary itself is logged in owner.md (D2)",
    ),
    "entries the summary leaves out": (
        "2026-12-01-summaries-sweep-and-replay",
        "ez-plan prompts/summary.md: no left-out list; rests-on lines under the summary (D2, I16)",
    ),
    "here or on the page": (
        "2026-12-01-summaries-sweep-and-replay",
        "ez-plan Z14: \"at the final summary or on the page\" (I14)",
    ),
    "so the log is in the summary": (
        "2026-12-01-summaries-sweep-and-replay",
        "ez-plan Z14: on input 2 the log is listed in the opening summary's reference (I15)",
    ),
    "ends on a short summary": (
        "2026-12-01-summaries-sweep-and-replay",
        "dist/README.md: the plan is headed by the summary, which ends the session's message (I1)",
    ),
    "end the plan on the same final summary": (
        "2026-12-01-summaries-sweep-and-replay",
        "dist/README.md: express mode shows the same final summary as anyone (I1)",
    ),
    "covers premises of questions only": (
        "2026-12-01-summaries-sweep-and-replay",
        "DESIGN.md: the final summary's entries carry rests-on lines too (I16)",
    ),
    "`owner.md` is still not read": (
        "2026-12-01-summaries-sweep-and-replay",
        "DESIGN.md: blind for the coherence check, lifted for the final summary (D1)",
    ),
    "at every one of these sites": (
        "2026-12-01-summaries-apply-sweep",
        "shared.md W: earlier runs' rulings at the final summary only (owner, O-1: contamination)",
    ),
    "There the owner's rulings include the unit's earlier runs": (
        "2026-12-01-summaries-apply-sweep",
        "DESIGN.md W bullet: earlier rulings reach the final summary only (O-1)",
    ),
    "are the earlier rulings `W` reads": (
        "2026-12-01-summaries-apply-sweep",
        "shared.md K5: the earlier rulings the final summary reads (O-1)",
    ),
    "`sort.md` for the route question and `triage-review`'s node-4 question": (
        "2026-12-01-summaries-apply-sweep",
        "shared.md Q3: the line goes wherever its question is recorded, no per-question list (O-2)",
    ),
    "premise checks test the code as it stands": (
        "2026-12-01-summaries-sweep-and-replay",
        "DESIGN.md: premise lines confirm what an entry cites, not what it infers (Fable, step 10)",
    ),
    "especially is unlikely to read the decision log": (
        "2026-12-01-summaries-sweep-and-replay",
        "shared.md M item 4 quotes only the first sentence; the owner dropped this one before "
        "publishing to a repository its subject reads",
    ),
    "whether anything in it is something the owner would refuse": (
        "owner 2026-12-03 (summary close)",
        "ez-plan prompts/summary.md: no question at its end; the paste-ready prompt follows it (Z16)",
    ),
    "whether anything in it is one they would refuse": (
        "owner 2026-12-03 (summary close)",
        "ez-plan step 3: the summary, then the prompt that executes the plan; ask nothing",
    ),
    "a separate ask, after the plan is shown": (
        "owner 2026-12-03 (summary close)",
        "ez-plan SKILL.md: the summary's message ends on the paste-ready prompt; here on request",
    ),
    "the reports or pages the session showed": (
        "2026-12-07-summary-side-effects-sweep",
        "ez-plan Z16's message: the summary reads the check's inputs and the owner's records; session text is skimmed (D-A)",
    ),
    "or in a report or page the session showed them": (
        "2026-12-07-summary-side-effects-sweep",
        "ez-plan prompts/summary.md: in front only if the question as recorded or this run's record shows it (D-A)",
    ),
    "the reports or pages you showed the owner": (
        "2026-12-07-summary-side-effects-sweep",
        "ez-plan step 3: the brackets name prior runs' records and this run's owner-late.md (D1, D9)",
    ),
    "These come after the decisions above": (
        "2026-12-07-summary-side-effects-sweep",
        "ez-plan prompts/summary.md: never in place of a decision; W orders the prose (D3)",
    ),
    "every answer `owner.md` records": (
        "2026-12-07-summary-side-effects-sweep",
        "ez-plan prompts/summary.md: this run's answers wherever this run records them (D9)",
    ),
    "give each decision it names a": (
        "2026-12-07-summary-side-effects-sweep",
        "ez-plan prompts/summary.md: each entry it names gets a rests-on line; a failed side effect drops (D8)",
    ),
    "no report or page the session showed them named": (
        "2026-12-07-summary-side-effects-sweep",
        "ez-plan prompts/summary.md: session text counts as skimmed (D-A)",
    ),
    "a report the session showed counts": (
        "2026-12-07-summary-side-effects-sweep",
        "DESIGN.md: the replay's report-shown entry duplicated a reported decision (D-A)",
    ),
    "earlier ruling you were not shown": (
        "2026-12-07-summary-side-effects-sweep (post-apply sweep F1)",
        "dist/README.md: a ruling no question of the run had put to you (D-A)",
    ),
    "detailed where nothing above it needs reading": (
        "2026-12-07-post-apply-sweep-2 (item 3)",
        "shared.md Q1: context goes inside the question; there are no cases since 2026-12-21",
    ),
    "other questions keep their detail": (
        "2026-12-07-post-apply-sweep-2 (item 3)",
        "README Channel: the owner's 2026-12-21 protocol, context inside the question",
    ),
    "the opening summary, Discuss First turns": (
        "2026-12-07-summary-side-effects-sweep (owner, on sweep A1)",
        "ez-plan prompts/summary.md: a discussion's outcome is record where the owner references the thing",
    ),
    "You are its only reader": (
        "2026-12-07-post-apply-sweep-2",
        "triager.md: among the diagnosis's readers you are its only one; the final summary reads it later",
    ),
    "opening summary and discussion count as skimmed": (
        "2026-12-07-post-apply-sweep-2",
        "DESIGN.md: the rest of the discussion counts as skimmed; what it settled is record (A1)",
    ),
    "Append the exchange to the report as §11": (
        "2026-12-07-post-apply-sweep-2 (area A)",
        "diagnose-5: nothing is asked or applied in this session; the moves wait for /ez-plan",
    ),
    "Do not apply the answer in this session": (
        "2026-12-07-post-apply-sweep-2 (area A)",
        "diagnose-5: nothing is asked or applied in this session; the moves wait for /ez-plan",
    ),
    "then put the easy moves to the user": (
        "2026-12-07-post-apply-sweep-2 (area A)",
        "diagnose-5 Phase 4: relay the void, then write the easy moves to the record",
    ),
    "appends a §11": (
        "2026-12-07-post-apply-sweep-2 (area A)",
        "report.md: no §11; the easy moves go to open-decisions.md",
    ),
    "appended to the report as §11": (
        "2026-12-07-post-apply-sweep-2 (area A)",
        "contract.md record section: 18's moves go to open-decisions.md",
    ),
    "Easy moves put to the owner": (
        "2026-12-07-post-apply-sweep-2 (area A)",
        "contract.md flowchart: 18 Easy moves written to the record",
    ),
    "questions about the artifact are 15 and 18": (
        "2026-12-07-post-apply-sweep-2 (area A)",
        "contract.md: the only question about the artifact is 15",
    ),
    "easy moves put to them as choices": (
        "2026-12-07-post-apply-sweep-2 (area A)",
        "diagnose-1: the easy moves written to the record, for /ez-plan to put to them",
    ),
    "Nodes 15 and 18 ask": (
        "2026-12-07-post-apply-sweep-2 (area A)",
        "diagnose.md: node 15 asks; node 18 writes the moves to the record",
    ),
    "a round's `sort.md`, a report": (
        "2026-12-07-post-apply-sweep-2 (area A)",
        "shared.md Q3: owner.md, a round's sort.md, open-decisions.md",
    ),
    "or what it governs": (
        "2026-12-07-post-apply-sweep-2 (area N)",
        "ez-plan prompts/summary.md: the owner's engagement test, restating the ruling or a consequence of it",
    ),
    "which the triager alone reads": (
        "2026-12-07-summary-side-effects-sweep (post-apply sweep F2)",
        "diagnose-2: the triager and the run's final summary read owner-late.md (D9)",
    ),
    "easy moves are settled first": (
        "2026-12-07-post-apply-sweep-3 (area A)",
        "ez-plan Z1, 1-input: the moves are open decisions planned with the sort.md items as one whole picture; Z14 orders the owner's decisions",
    ),
    "settles the moves first": (
        "2026-12-07-post-apply-sweep-3 (area A)",
        "DESIGN: the moves are planned with the round's other items as one whole picture, a refuted rule still first",
    ),
    "planned under, after the easy moves": (
        "2026-12-07-post-apply-sweep-3 (area A)",
        "drafter.md: the frame the round's items and the easy moves are planned under, as one whole picture",
    ),
    "same logical unit with no *executed*": (
        "2026-12-08-planning-journal (ordering sweep, 7bb5118)",
        "K6: the closing step reads earlier entries that are not done, the done outcomes spelled out",
    ),
    "An entry with no *executed*, followed by": (
        "2026-12-08-planning-journal (ordering sweep, 7bb5118)",
        "K6 Interrupted: an entry that is not done, followed by a later entry on the same unit",
    ),
    "*interrupted* is the absence of *executed*": (
        "2026-12-08-planning-journal (second ordering sweep)",
        "DESIGN: interrupted is an entry that is not done, as K6 keys it",
    ),
}


# A line that starts one of these begins a new block, so it is never joined onto the
# previous line: heading, list item, numbered item, blockquote, table row, fence, rule.
BLOCK_START = re.compile(r"(#{1,6}\s|[-*+]\s|\d+[.)]\s|>|\||```|~~~|---+\s*$|===+\s*$)")


def logical_lines(text):
    """Markdown soft wraps are spaces. Yield (first source line number, joined text)."""
    out, buf, start = [], None, None
    for lineno, raw in enumerate(text.split("\n"), 1):
        line = raw.strip()
        if not line or buf is None or BLOCK_START.match(line):
            if buf is not None:
                out.append((start, " ".join(buf.split())))
            buf, start = (None, None) if not line else (line, lineno)
        else:
            buf += " " + line
    if buf is not None:
        out.append((start, " ".join(buf.split())))
    return out


def line_of(path, text, phrase):
    """The source line a retired phrase reappears on, or None. Markdown is joined first."""
    if path.endswith(".md"):
        for lineno, line in logical_lines(text):
            if phrase in line:
                return lineno
        return None
    return text[: text.index(phrase)].count("\n") + 1 if phrase in text else None


def label_for(path):
    """Repo-relative where that is shorter — SKILL_DIR_UNDER_TEST points outside the repo."""
    rel = os.path.relpath(path, ROOT)
    return path if rel.startswith(os.pardir) else rel


def shipped_files():
    """Every file the sweep rule covers, as (repo-relative label, absolute path)."""
    for base, dirs, names in os.walk(SKILL_DIR):
        dirs[:] = [d for d in dirs if d != "__pycache__"]
        for name in sorted(names):
            path = os.path.join(base, name)
            yield label_for(path), path
    for rel_dir in EXTRA_DIRS:
        for base, dirs, names in os.walk(os.path.join(ROOT, rel_dir)):
            dirs[:] = [d for d in dirs if d != "__pycache__"]
            for name in sorted(names):
                path = os.path.join(base, name)
                yield label_for(path), path
    for rel in EXTRA_FILES:
        path = os.path.join(ROOT, rel)
        if os.path.exists(path):
            yield rel, path


class RetiredPhrases(unittest.TestCase):
    def test_no_retired_phrase_is_back(self):
        found = []
        for label, path in shipped_files():
            try:
                with open(path, encoding="utf-8") as fh:
                    text = fh.read()
            except (UnicodeDecodeError, OSError):
                continue  # a binary or unreadable file carries no prose to check
            for phrase, (round_slug, replacement) in RETIRED.items():
                line = line_of(path, text, phrase)
                if line is not None:
                    found.append(
                        f"{label}:{line}: {phrase!r}\n"
                        f"    retired by {round_slug}\n"
                        f"    replaced by: {replacement}"
                    )
        self.assertEqual(
            found, [],
            "retired wording is back in the shipped artifact:\n\n" + "\n".join(found),
        )

    def test_the_list_itself_is_usable(self):
        """A phrase with no round or no replacement cannot be acted on when it fires."""
        for phrase, entry in RETIRED.items():
            self.assertEqual(len(entry), 2, f"{phrase!r} needs (round, replacement)")
            round_slug, replacement = entry
            self.assertTrue(round_slug.strip(), f"{phrase!r} names no round")
            self.assertTrue(replacement.strip(), f"{phrase!r} names no replacement")
            self.assertTrue(phrase.strip(), "an empty phrase matches everything")


if __name__ == "__main__":
    unittest.main()
