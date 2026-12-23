"""Two rules of round `2026-11-30-field-audit-fresh-eyes`, each with one home in
`references/shared.md` and cited, never restated, where it applies.

- `W`, what would surprise the owner given their rulings: the opening summary's head and close
  (ez-plan `Z3`), the final summary (ez-plan `Z16`, `prompts/summary.md`), the `rests on:`
  selection (`Q3`) and triage-review's route question (`R4`).
- `Q3`'s `rests on:` line: a question whose recommendation or options rest on facts names them,
  checked before it is shown. The step sites checked below cite `Q3` for it; the opening, a process
  picker, does not carry it.

A site that stops citing is where a restated copy starts to drift (memory "A fix sweeps its own
descriptions").
"""

import os
import re
import unittest

from _repo import ROOT
from _rules import ez_rule, rule_text

SHARED = [os.path.join(ROOT, s, "references", "shared.md") for s in ("triage-review", "ez-plan")]
EZ_CONTRACT = os.path.join(ROOT, "ez-plan", "references", "contract.md")


def read(*parts):
    with open(os.path.join(ROOT, *parts), encoding="utf-8") as fh:
        return fh.read()


# DESIGN.md is the canonical skills repo's and is not published with the skills.
HAS_DESIGN = os.path.exists(os.path.join(ROOT, "DESIGN.md"))


def joined(text):
    return re.sub(r"\s+", " ", text)


def rule(text, rid):
    """One `- **<rid>.` rule's text, up to the next top-level rule or heading."""
    m = re.search(r"^- \*\*%s\..*?(?=^- \*\*[A-Z][0-9]*\.|^## |\Z)" % re.escape(rid), text, re.S | re.M)
    return joined(m.group(0)) if m else ""


def section(text, heading):
    """A `## heading` section of a step file, up to the next `## `."""
    m = re.search(r"^## %s\n.*?(?=^## |\Z)" % re.escape(heading), text, re.S | re.M)
    return joined(m.group(0)) if m else ""


def coherence_parts():
    """(the check's brief, the summary's rules, the message that launches the summary), `>`
    stripped, joined. The rules have had one home, `prompts/summary.md`, since 2026-12-14."""
    strip = lambda text: joined(re.sub(r"^> ?", "", text, flags=re.M))
    step = read("ez-plan", "steps", "3-plan.md")
    launch = step[step.index("**Z16. The final summary**"):step.index("2. **Failed premises.**")]
    return (strip(read("ez-plan", "prompts", "coherence.md")),
            strip(read("ez-plan", "prompts", "summary.md")), strip(launch))


def final_summary_paragraph():
    """Z16, a rule of its own since 2026-12-21 and part of Z14 before."""
    return ez_rule("Z16")


class SurpriseHasOneHome(unittest.TestCase):
    def test_defined_in_shared(self):
        for path in SHARED:
            self.assertIn("What would surprise the owner", rule(read(path), "W"), path)

    def test_contract_sites_cite_it(self):
        self.assertIn("`references/shared.md` W", ez_rule("Z3"), "ez-plan Z3 does not cite `W`")
        self.assertIn("`W`", rule(read(SHARED[0]), "Q3"), "shared.md Q3 does not cite `W`")
        self.assertIn("`references/shared.md` W", rule_text("triage-review", "R4"),
                      "triage-review R4 does not cite W")

    def test_step_sites_cite_it(self):
        self.assertIn("`references/shared.md` W", section(read("ez-plan", "steps", "2-opening.md"), "The summary"))
        coherence, rules, launch = coherence_parts()
        self.assertIn("references/shared.md", coherence, "the coherence agent is not given shared.md")
        self.assertIn("references/shared.md", launch, "the summary agent is not given shared.md")
        self.assertIn("`W`", rules, "the final summary's rules do not cite W")


class RestsOnIsInQ3(unittest.TestCase):
    def test_q3_requires_the_line(self):
        for path in SHARED:
            q3 = rule(read(path), "Q3")
            self.assertIn("`rests on:`", q3, "%s's Q3 lacks the rests-on line" % path)
            self.assertIn("owner.md", q3, "%s's Q3 does not record the line" % path)

    def test_question_sites_cite_q3(self):
        sites = [
            section(read("ez-plan", "steps", "3-plan.md"), "The questions"),
            joined(read("ez-plan", "steps", "page.md")),
            joined(read("triage-review", "steps", "4-route.md")),
            # node 4, round 2026-12-01-summaries-apply-sweep (I2)
            joined(read("triage-review", "references", "claude-artifact.md")),
            # step 3 of round 2026-12-01-summaries-sweep-and-replay
            joined(read("triage-review", "steps", "diagnose-2-deposition-and-owner.md")),
            joined(read("triage-review", "steps", "diagnose-5-triage-and-relay.md")),
            section(read("ez-plan", "steps", "3-plan.md"), "The coherence check"),
        ]
        for text in sites:
            self.assertIn("`rests on:`", text, text[:80])
            self.assertIn("`references/shared.md` Q3", text, text[:80])
        self.assertIn("`rests on:`", section(read("triage-review", "steps", "4-route.md"),
                                             "Write `RECORD/sort.md`"),
                      "4-route.md does not record the route question's line in sort.md")


class SummariesApplySweep(unittest.TestCase):
    """Round `2026-12-01-summaries-apply-sweep`, one assertion per fix."""

    def test_prior_rulings_at_the_final_summary_only(self):  # I1 (O-1), I14
        for path in SHARED:
            w = rule(read(path), "W")
            self.assertIn("contamination", w, path)
            self.assertIn("`Z10`", w, "%s: W cites the goal by the express rule alone" % path)
        if not HAS_DESIGN:
            return
        design = joined(read("DESIGN.md"))
        self.assertIn("contamination", design[design.index("**One test, one home**"):])

    def test_q3_record_follows_the_question(self):  # O-2: I2, I6
        for path in SHARED:
            self.assertIn("blind reader", rule(read(path), "Q3"), path)
        relay = joined(read("triage-review", "steps", "diagnose-5-triage-and-relay.md"))
        # The easy moves go to open-decisions.md since 2026-12-07 (round
        # 2026-12-07-post-apply-sweep-2, area A); §11 is gone.
        i = relay.find("**Then write the easy moves")
        moves = relay[i:i + 1500] if i >= 0 else ""
        self.assertIn("`rests on:`", moves, "the easy moves do not carry their line")
        self.assertIn("open-decisions.md", moves, "the easy moves are not written to the record")
        for rel in (("triage-review", "references", "contract.md"),
                    ("triage-review", "steps", "4-route.md")):
            text = joined(read(*rel))
            for m in re.finditer(r"node 4's[^.]*", text):
                if "answer" in m.group(0):  # a record site, not node 4 described as process
                    self.assertIn("`rests on:`", m.group(0), "%s: %s" % (rel[-1], m.group(0)))


    def test_final_summary_sites_cite_their_home(self):  # I3, I7-I11
        z14 = final_summary_paragraph()
        self.assertIn("recorded, not shown", z14, "I11: the rests-on lines read as shown")
        if HAS_DESIGN:
            self.assertIn("owner-late", joined(read("DESIGN.md")), "I9")
        self.assertIn("final summary", joined(read("ez-plan", "prompts", "drafter.md")), "I10")
        questions = section(read("ez-plan", "steps", "3-plan.md"), "The questions")
        self.assertIn("rest on facts", questions, "I3: every question gets a line")

    def test_second_message_keeps_q3s_ordering(self):  # step-10 replay, Fable's D
        _, second, _ = coherence_parts()
        self.assertIn("assume otherwise", second, "the prompt dropped Q3's ordering clause")


class SummariesSweepAndReplay(unittest.TestCase):
    """Round `2026-12-01-summaries-sweep-and-replay`, one assertion per plan step."""

    def test_k5_defines_the_units_prior_runs(self):  # step 1d
        for path in SHARED:
            self.assertIn("the unit's prior runs", rule(read(path), "K5").lower(), path)

    def test_w_names_the_close_and_reads_prior_runs(self):  # step 1a
        for path in SHARED:
            w = rule(read(path), "W")
            self.assertIn("the close", w, path)
            self.assertIn("prior runs", w, path)
        z3 = ez_rule("Z3")
        self.assertIn("`references/shared.md` W", z3[z3.index("**The close**"):], "Z3's close does not cite W")

    def test_q3_scope_and_record(self):  # step 1b
        for path in SHARED:
            q3 = rule(read(path), "Q3")
            self.assertIn("wherever that question is recorded", q3, path)
            self.assertIn("artifact's terms", q3, path)

    def test_express_goal_asked_alone(self):  # step 1c
        for skill in ("ez-plan", "triage-review"):
            self.assertEqual(read(skill, "references", "express.md").count("Ask it alone"), 1, skill)
        if not HAS_DESIGN:
            return
        design = joined(read("DESIGN.md"))
        bullet = design[design.index("**The goal is asked once per unit"):]
        bullet = bullet[:bullet.index("**The decision log is still asked**")]
        self.assertIn("Amended 2026-12-01", bullet)

    def test_final_summary_end_state(self):  # step 2
        first, second, _ = coherence_parts()
        self.assertIn("`rests on:`", second, "I16: the summary's entries carry no rests-on line")
        self.assertIn("reopen", second, "I16: a failed premise is not reopened")
        # Owner, 2026-12-03: the summary asks nothing; the paste-ready prompt follows it (Z16).
        self.assertIn("Ask nothing at its end", second, "the summary ends on a question again")
        self.assertNotIn("would refuse", second, "the refusal question is back")
        self.assertNotIn("Do not read other runs' `owner.md`", second, "D1: still blind")
        self.assertNotIn("leaves out", second, "D2: the left-out list is back")
        self.assertIn("Do not read other runs' `owner.md`", first, "D1: the check must stay blind")
        z14 = final_summary_paragraph()
        self.assertIn("`owner.md`", z14, "D2: the summary is not recorded in owner.md")
        self.assertNotIn("not in the final summary", z14, "D2: the left-out mark is back")
        self.assertIn("drafter", z14, "I4: the summary does not go through the drafter")
        for text in (z14, second):
            self.assertIn("under the run", text, "I5: the summary is not under the run line")

    def test_overviews_name_the_final_summary(self):  # step 4, I2
        self.assertIn("final summary", joined(read("ez-plan", "SKILL.md")))
        flow = read(EZ_CONTRACT)
        self.assertIn("final summary", re.search(r'^  P\(\["7.*$', flow, re.M).group(0))
        self.assertIn("head", re.search(r'^  X\["4.*$', flow, re.M).group(0))

    def test_ez_assess_excludes_the_final_summarys_answer(self):  # step 5, O1/Q-E
        b3 = joined(read("ez-assess", "references", "rules.md"))
        b3 = b3[b3.index("**B3."):b3.index("**B4.")]
        self.assertIn("final summary", b3)
        flt = joined(read("ez-assess", "prompts", "filter.md"))
        self.assertIn("final summary", flt)
        self.assertIn("B3", flt, "filter.md's list does not name B3 as its source")


class SideEffectsOfRulings(unittest.TestCase):
    """2026-12-07: the final summary also states side effects of this run's answers on earlier
    rulings that were not in front of the owner (owner: "the summary also states unexpected side
    effects of rulings against past rulings which were not in context at the time")."""

    def test_the_selection_rules_have_one_home(self):  # 2026-12-14
        z14 = final_summary_paragraph()
        self.assertIn("`prompts/summary.md`", z14)
        self.assertIn("side effect", z14)
        _, rules, launch = coherence_parts()
        self.assertIn("prompts/summary.md", launch)
        for phrase in ("one moment", "possible disengagement", "counts as skimmed"):
            self.assertIn(phrase, rules)
            for where, text in (("Z14", z14), ("step 3", plan_step_summary()),
                                ("coherence.md", coherence_parts()[0])):
                self.assertNotIn(phrase, text, "%s restates a rule of summary.md" % where)

    def test_second_message_carries_the_side_effect_paragraph(self):
        _, second, _ = coherence_parts()
        self.assertIn("Then this run's own answers", second)
        self.assertIn("in front of the owner", second)
        self.assertIn("never in place of", second)
        self.assertIn("already reports", second, "a side effect the summary reports twice")

    def test_plan_step_names_the_side_effects(self):
        self.assertIn("side effect", plan_step_summary())


def z14_item(start, end=None):
    """A numbered item of Z16, from its bold head to the next one's."""
    z14 = final_summary_paragraph()
    i = z14.index(start)
    return z14[i:z14.index(end, i)] if end else z14[i:]


def plan_step_summary():
    return ez_rule("Z16")


class SummarySideEffectsSweep(unittest.TestCase):
    """Round `2026-12-07-summary-side-effects-sweep`. Owner, 2026-12-07: *"Things which happened
    during the session should be treated as ignored or skimmed by the planning skill's
    standards."* and *""Not ruled on" is more honest."*"""

    def test_d1_lookback_is_not_read(self):
        self.assertNotIn("lookback", coherence_parts()[1], "summary.md")
        self.assertNotIn("lookback", plan_step_summary(), "3-plan's final-summary paragraph")

    def test_d1_changelog_drops_the_look_back(self):
        if not os.path.exists(os.path.join(ROOT, "CHANGELOG.md")):
            self.skipTest("CHANGELOG.md is not in this copy")
        log = read("CHANGELOG.md")
        entry = log[log.index("## 2026-12-07"):log.index("## 2026-12-03")]
        self.assertNotIn("look-back", entry)

    def test_da_shown_reports_are_skimmed(self):
        self.assertNotIn("session showed", coherence_parts()[1], "summary.md")
        self.assertNotIn("you showed", plan_step_summary(), "3-plan")

    def test_d2_one_moment(self):
        self.assertIn("one moment", coherence_parts()[1], "summary.md")

    def test_d9_answers_by_kind_with_this_runs_late_answers(self):
        _, second, standalone = coherence_parts()
        self.assertNotIn("every answer `owner.md` records", second)
        self.assertIn("<RECORD>/owner-late.md", standalone, "the launch message's input list")

    def test_a5_page_cards_and_data_are_recorded(self):
        page = ez_rule("Z15")
        self.assertIn("each card's question", page)
        self.assertIn("decisions-r", page)
        contract = read(EZ_CONTRACT)
        files = joined(contract[contract.index("In `RECORD` (`K1`)"):])
        self.assertIn("decisions-r", files)

    def test_d8_every_entry_has_a_premise_and_a_failed_side_effect_drops(self):
        second = coherence_parts()[1]
        self.assertIn("each entry it names a `rests on:`", second)
        self.assertNotIn("each decision it names a", second)
        dropped = "side effect whose premise fails is dropped"
        self.assertIn(dropped, second, "summary.md")
        self.assertIn("side effect reported failed is dropped",
                      z14_item("**Failed premises.**", "**Where it goes**"), "Z16")

    def test_db_silence_is_not_ruled_on(self):
        self.assertIn("**not ruled on**", z14_item("**The reply.**"), "Z16, *The reply*")
        self.assertIn("not ruled on", coherence_parts()[1], "summary.md")

    def test_d3_side_effects_may_lead_but_never_displace(self):
        second = coherence_parts()[1]
        self.assertNotIn("come after the decisions", second)
        self.assertIn("never in place of", second)

    def test_ez_assess_supersession_needs_a_mark(self):
        rules = joined(read("ez-assess", "references", "rules.md"))
        b3 = rules[rules.index("**B3."):rules.index("**B4.")]
        c = rules[rules.index("**C.**"):rules.index("## The run")]
        self.assertIn("supersedes nothing", b3)
        self.assertIn("contradict", c)
        self.assertIn("supersedes nothing", joined(read("ez-assess", "prompts", "filter.md")))

    def test_w_reads_this_runs_late_answers_at_the_summary(self):  # post-apply sweep F3
        for path in SHARED:
            self.assertIn("this run's `owner-late.md`", rule(read(path), "W"), path)

    def test_generic_assent_is_possible_disengagement(self):  # owner 2026-12-07, sweep A1
        self.assertIn("possible disengagement", coherence_parts()[1])

    def test_large_context_questions_go_on_the_page(self):  # owner 2026-12-14, 2026-12-21: where many
        self.assertIn("one set of many questions whose context won't fit a picker", ez_rule("Z15"))
        questions = section(read("ez-plan", "steps", "3-plan.md"), "The questions")
        self.assertIn("a set of many questions goes on the page", questions)
        self.assertIn("a few are asked as plain text", questions)

    def test_ez_assess_accepts_the_planning_skills_own_mark(self):  # post-apply sweep A2
        rules = joined(read("ez-assess", "references", "rules.md"))
        self.assertIn("marked superseded", rules[rules.index("**B3."):rules.index("**B4.")])
        self.assertIn("marked superseded", joined(read("ez-assess", "prompts", "filter.md")))


if __name__ == "__main__":
    unittest.main()
