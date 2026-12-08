"""Round `2026-12-07-post-apply-sweep-2`: the owner's 2026-12-07 rulings built out to every site.

One class per area of the plan (`.git/triage/2026-12-07-post-apply-sweep-2/plan.md`), each check
the plan's `chk-…` of the same name. The checks on files outside this tree (README, process page) are not here.
"""

import os
import re
import unittest

from _repo import ROOT

SHARED = [os.path.join(ROOT, s, "references", "shared.md") for s in ("triage-review", "ez-plan")]


# This copy ships the skills without canonical's repo-level docs; their checks skip here.
REPO_DOCS = {"DESIGN.md", "CHANGELOG.md", "README.md", "dist"}


def read(*parts):
    path = os.path.join(ROOT, *parts)
    if parts[0] in REPO_DOCS and not os.path.exists(path):
        raise unittest.SkipTest(f"{os.path.join(*parts)} is not in this copy")
    with open(path, encoding="utf-8") as fh:
        return fh.read()


def joined(text):
    return " ".join(text.split())


def between(text, start, end=None):
    """`text` from `start` up to `end` (or its end); "" where `start` is missing, so a check
    fails on its claim, not on a lookup."""
    i = text.find(start)
    if i < 0:
        return ""
    k = text.find(end, i + len(start)) if end else -1
    return text[i:k] if k >= 0 else text[i:]


def q1(path):
    t = joined(read(path))
    return between(t, "**Q1. Self-containment.**", "**Q2. The claim check**")


class B_Q1Cases(unittest.TestCase):
    """Area B: Q1's third case restored (item 3), the second separated from discussion (item 7)."""

    def test_other_question_case_restored(self):  # chk-Q1-other
        for path in SHARED:
            other = between(q1(path), "**Any other question**")
            self.assertIn("a question with context above it that the owner may want to read is "
                          "short", other, path)
            self.assertIn("No change to standalone questions.", other, path)

    def test_text_set_keeps_its_options(self):  # chk-Q1-options
        for path in SHARED:
            case2 = between(q1(path), "**A set of questions whose context", "**Any other question**")
            self.assertIn("keep their options", case2, path)

    def test_readme_channel(self):  # chk-readme-channel
        ch = between(joined(read("README.md")), "**Channel.**", "**Direction.**")
        self.assertNotIn("other questions keep their detail", ch)
        self.assertIn("short where", ch)

    def test_changelog_pickers(self):  # chk-changelog-pickers
        ch = joined(read("CHANGELOG.md"))
        pickers = between(between(ch, "## 2026-12-07", "## 2026-12-03"), "- Pickers:")[:600]
        self.assertNotIn("other questions stay detailed", pickers)
        self.assertIn("short where", pickers)


class A_DiagnosisEndsOnTheRecord(unittest.TestCase):
    """Area A: node 18 asks nothing; the easy moves go to `open-decisions.md` for `/ez-plan`
    (owner, 2026-12-07)."""

    def phase4(self):
        return between(joined(read("triage-review", "steps", "diagnose-5-triage-and-relay.md")),
                       "## Phase 4")

    def test_the_rule_at_its_home(self):  # chk-diagnose-rule
        self.assertIn("open-decisions.md makes sense",
                      joined(read("triage-review", "references", "diagnose.md")))

    def test_the_freeze_ends_with_the_diagnosis(self):  # chk-freeze-end
        dq = between(joined(read("triage-review", "references", "diagnose.md")),
                     "**Diagnosis questions.**")
        d2 = joined(read("triage-review", "steps", "diagnose-2-deposition-and-owner.md"))
        tc = between(joined(read("triage-review", "references", "contract.md")),
                     "**3. The owner's words")
        for name, text in (("diagnose.md", dq), ("diagnose-2", d2), ("contract.md", tc)):
            self.assertIn("until the diagnosis ends", text, name)

    def test_the_relay_asks_nothing(self):  # chk-relay-noask
        self.assertNotIn("AskUserQuestion", self.phase4())

    def test_the_moves_go_to_the_record(self):  # chk-relay-record, chk-relay-command
        para = between(self.phase4(), "**Then write the easy moves")[:1500]
        for s in ("open-decisions.md", "`rests on:`", "/ez-plan --round"):
            self.assertIn(s, para)

    def test_the_moves_shape(self):  # chk-relay-sortitem, chk-relay-label, chk-relay-onumber
        ph4 = self.phase4()
        for s in ("sort item", "not an option label", "the last O-number"):
            self.assertIn(s, ph4)

    def test_skill_names_the_moves(self):  # chk-skill-moves
        sk = between(joined(read("triage-review", "SKILL.md")), "**The arguments.**",
                     "Resuming a plan")
        self.assertIn("easy moves", sk)

    def test_q3_record_list(self):  # chk-Q3-report
        for path in SHARED:
            q3 = between(joined(read(path)), "**Q3. Altitude.**", "**Q4.")
            self.assertNotIn("a round's `sort.md`, a report", q3, path)
            self.assertIn("open-decisions.md", q3, path)

    def test_ez_plan_takes_the_moves(self):  # chk-z1, chk-1input, *-report
        c = joined(read("ez-plan", "references", "contract.md"))
        z1 = between(c, "**Z1. Inputs.**", "**Z2.")
        i1 = joined(read("ez-plan", "steps", "1-input.md"))
        for name, text in (("Z1", z1), ("1-input", i1)):
            self.assertIn("easy moves", text, name)
            self.assertIn("kill conditions", text, name)
        self.assertIn("kill conditions", joined(read("ez-plan", "prompts", "drafter.md")))

    def test_a_move_is_always_put(self):  # chk-z14-moves
        c = joined(read("ez-plan", "references", "contract.md"))
        z14 = between(c, "**Z14. Settling.**", "**Z15.")
        od = between(z14, "- **The owner decides**", "- **Where `sort.md`'s route")
        self.assertIn("easy move", od)

    def test_design(self):  # chk-design-diag, chk-design-1147, chk-design-relay
        des = joined(read("DESIGN.md"))
        self.assertIn("open-decisions.md makes sense", des)
        s = between(des, "So `triage-review`'s easy moves")
        self.assertIn("no longer", s[:s.find(". ")])
        i = des.find("`triage-review`'s relay")
        self.assertGreaterEqual(i, 0)
        self.assertIn("no longer precedes", des[des.rfind(". ", 0, i):des.find(". ", i)])

    def test_user_facing(self):  # chk-changelog-diag, chk-dist-diag
        ch7 = between(joined(read("CHANGELOG.md")), "## 2026-12-07", "## 2026-12-03")
        self.assertIn("--round", ch7)
        dg = between(joined(read("dist", "README.md")), "**Diagnose.**", "Before routing")
        self.assertIn("ez-plan", dg)


class N_EngagementTest(unittest.TestCase):
    """Area N: engaged means the owner's words restate the ruling or a consequence of it (owner,
    2026-12-07, reply to the final summary); the ladder goes into DESIGN."""

    def test_z14_item_3(self):  # chk-z14-engaged
        c = joined(read("ez-plan", "references", "contract.md"))
        i3 = between(between(c, "**Z14. Settling.**", "**Z15."), "**What it selects from**",
                     "**Premises.**")
        self.assertIn("demonstrates understanding", i3)

    def test_coherence_second_message(self):  # chk-coherence-engaged
        coh = joined(read("ez-plan", "prompts", "coherence.md"))
        second = between(coh, "**The second message**")
        self.assertIn("a consequence of it", second)
        self.assertNotIn("or what it governs", second)

    def test_design(self):  # chk-design-engaged, chk-design-ladder
        des = joined(read("DESIGN.md"))
        self.assertIn("demonstrates understanding", des)
        self.assertIn("synthesis of a rule/principle which covers several cases", des)

    def test_changelog(self):  # chk-changelog-engaged
        ch7 = between(joined(read("CHANGELOG.md")), "## 2026-12-07", "## 2026-12-03")
        self.assertIn("restate the ruling or a consequence", ch7)


class C_GenericAssentAndRecommended(unittest.TestCase):
    """Area C: in ez-assess a generic assent to a text question or in a discussion is a candidate,
    not a ruling (owner picked "Candidate, not ruling (Recommended)" and "Discussions too"); a
    "(Recommended)" pick is a ruling weighed more strictly, counting for less under express mode
    (owner, 2026-12-07, *Q (the ladder's home)*)."""

    def rules(self):
        return joined(read("ez-assess", "references", "rules.md"))

    def filt(self):
        return joined(read("ez-assess", "prompts", "filter.md"))

    def test_q1_marks_a_text_question(self):  # chk-Q1-mark
        for path in SHARED:
            case2 = between(q1(path), "**A set of questions whose context", "**Any other question**")
            self.assertIn("marked as asked in text", case2, path)

    def test_z7_heads_a_discussion(self):  # chk-z7-mark
        z7 = between(joined(read("ez-plan", "references", "contract.md")), "**Z7.", "**Z8.")
        self.assertIn("heading naming it a discussion", z7)

    def test_b3(self):  # chk-b3, chk-b3-discussion
        b3 = between(self.rules(), "**B3.", "**B4.")
        for s in ("generic", "in text", "discussion", "restate"):
            self.assertIn(s, b3)

    def test_filter_list(self):  # chk-filter-list, chk-filter-discussion
        lst = between(self.filt(), "**Do not count**", "**Write")
        for s in ("generic", "in text", "discussion"):
            self.assertIn(s, lst)

    def test_filter_question_texts(self):  # chk-filter-ctx
        m = re.search(r"The question texts are context the owner read[^.]*\.", self.filt())
        self.assertIn("in text", m.group(0) if m else "")

    def test_b2_and_c(self):  # chk-b2-recommended, chk-b2-express, chk-c-recommended
        r = self.rules()
        b2 = between(r, "**B2.", "**B3.")
        self.assertIn("weighed more strictly", b2)
        self.assertIn("express mode, not asked", b2)
        self.assertIn("(Recommended)", between(r, "- **C.**", "## The run"))

    def test_filter_and_reader_tag_recommended(self):  # chk-filter-recommended, -reader-
        self.assertIn("express", between(self.filt(), "**Write `<FDIR>/rulings-filtered.md`**")[:600])
        self.assertIn("(Recommended)", joined(read("ez-assess", "prompts", "reader.md")))

    def test_changelog(self):  # chk-changelog-assess, chk-changelog-assess-rec
        ch7 = between(joined(read("CHANGELOG.md")), "## 2026-12-07", "## 2026-12-03")
        ea = between(ch7, "/ez-assess")
        self.assertIn("generic", ea)
        self.assertIn("(Recommended)", ea)


class D_ReadmeDiscussionCase(unittest.TestCase):
    """Area D (item 5, F4): the README's side-effects sentence carries the discussion case, by the
    owner's engagement test."""

    def test_dist_readme(self):  # chk-dist-discussion
        p5 = between(joined(read("dist", "README.md")), "**It tries not to waste your questions.**",
                     "**Choose to discuss")
        self.assertIn("your own words restate", p5)


class LandedRound3(unittest.TestCase):
    """Round `2026-12-07-post-apply-sweep-3`, landed before planning."""

    def test_skill_md_round_in_a_later_session(self):  # I1 (F1)
        sk = joined(read("ez-plan", "SKILL.md"))
        self.assertIn("named in a diagnosis relay for a later one", sk)
        skip = between(sk, "a second time.**", "**The input**")
        self.assertIn("in this session", between(sk, "**On a `--round`", "a second time.**"))
        self.assertIn("read it", skip)


class Round3_A_Import(unittest.TestCase):
    """Round 3, area A: the easy moves have no order of their own, and a move is never logged."""

    def test_z1(self):  # chk-z1-no-first
        c = joined(read("ez-plan", "references", "contract.md"))
        z1 = between(c, "**Z1. Inputs.**", "**Z2.")
        self.assertIn("kill conditions", z1)
        self.assertNotIn("settled first", z1)
        self.assertIn("whole picture", z1)

    def test_1_input(self):  # chk-1input-no-first
        i1 = joined(read("ez-plan", "steps", "1-input.md"))
        self.assertIn("kill conditions", i1)
        self.assertNotIn("settled first", i1)
        self.assertNotIn("reruns", i1)
        self.assertIn("whole picture", i1)

    def test_drafter(self):  # chk-drafter-no-after
        d = joined(read("ez-plan", "prompts", "drafter.md"))
        self.assertIn("kill conditions", d)
        self.assertNotIn("after the easy moves", d)
        self.assertIn("whole picture", d)

    def test_z14_reason(self):  # chk-z14-reason
        c = joined(read("ez-plan", "references", "contract.md"))
        z14 = between(c, "**The owner decides**", "**Where `sort.md`'s route is over-reification**")
        self.assertIn("never logged", z14)
        self.assertIn("ruling system", z14)

    def test_opening_steps(self):  # chk-step2-move, chk-step3-move
        o = joined(read("ez-plan", "steps", "2-opening.md"))
        step2 = between(o, "2. **Decide and log**", "3. **Make a decision")
        step3 = between(o, "3. **Make a decision for the owner**", "Write the result to")
        first = between(step3, "A rule a finding refuted goes first", "puts it.")
        self.assertIn("easy move", step2)
        self.assertIn("easy move", step3)
        self.assertIn("frame break", first)  # the slice is the sentence, not ""
        self.assertNotIn("easy move", first)

    def test_design(self):  # chk-design-order
        p = between(joined(read("DESIGN.md")), "**The diagnosis ends on the record**",
                    "## The question-rule changes")
        self.assertIn("Read the frame", p)
        self.assertNotIn("settles the moves first", p)
        self.assertIn("whole picture", p)
        self.assertIn("ruling system that would dismiss", p)


class Round3_B_AdHocHeading(unittest.TestCase):
    """Round 3, area B: an ad-hoc ending's ruling goes under a heading naming a discussion."""

    def test_z7_adhoc(self):  # chk-z7-adhoc
        c = joined(read("ez-plan", "references", "contract.md"))
        adhoc = between(c, "**Ad-hoc fixes**", "**Only the planner")
        self.assertIn("clearly a ruling", adhoc)
        self.assertIn("heading naming it a discussion", adhoc)

    def test_opening_row(self):  # chk-adhoc-row
        row = [l for l in read("ez-plan", "steps", "2-opening.md").splitlines()
               if l.startswith("| **Ad-hoc fixes**")]
        self.assertEqual(len(row), 1)
        self.assertIn("heading naming", row[0])


class Round3_C_Verifier(unittest.TestCase):
    """Round 3, area C: the ez-assess verifier takes who-decided-what from the writer's filter."""

    def setUp(self):
        v = joined(read("ez-assess", "prompts", "verifier.md"))
        self.v = v
        self.bullet = between(v, "**Check who-decided-what", "- Rate each claim")
        self.head = between(v, "The session fills in", "---")

    def test_filter(self):  # chk-verifier-filter
        self.assertNotIn("any question touched it", self.v)
        self.assertIn("rulings-filtered.md", self.bullet)

    def test_note(self):  # chk-verifier-note
        self.assertIn("short note", self.bullet)
        self.assertIn("<NOTE-FILTER>", self.bullet)
        self.assertIn("<NOTE-FILTER>", self.head)
        sk = joined(read("ez-assess", "SKILL.md"))
        self.assertIn("<NOTE-FILTER>", between(sk, "8. **Short note**", "9. **Deliver**"))

    def test_rules_r3(self):  # sweep F3: R3 holds the verifier's rule, and must agree with it
        r = joined(read("ez-assess", "references", "rules.md"))
        r3 = between(r, "**R3. Verification.**", "**R4.")
        self.assertIn("rulings-filtered.md", r3)
        self.assertIn("short note", r3)
        self.assertNotIn("Who-decided-what claims are checked against every", r3)

    def test_rules_r0(self):  # sweep F4: on a note, verify/ holds no rulings-filtered.md
        r = joined(read("ez-assess", "references", "rules.md"))
        verify = between(r, "`verify/`, the verifier's:", "`note/`, the short note's:")
        self.assertIn("short note", verify)
        self.assertIn("<NOTE-FILTER>", verify)

    def test_note_reaches_verify(self):  # second sweep 1: step 8 copies what R0 says verify/ holds
        sk = joined(read("ez-assess", "SKILL.md"))
        step8 = between(sk, "8. **Short note**", "9. **Deliver**")
        self.assertIn("`verify/`", step8)
        self.assertIn("note-evidence.md", step8)

    def test_r3_note_half_is_the_sessions(self):  # second sweep 2: O-1 was not the owner's
        r3 = between(joined(read("ez-assess", "references", "rules.md")), "**R3. Verification.**",
                     "**R4.")
        self.assertIn("Verifier reads the filter", r3)
        self.assertNotIn("on a note (`B4`; owner", r3)
        self.assertIn("the session's", r3)


if __name__ == "__main__":
    unittest.main()
