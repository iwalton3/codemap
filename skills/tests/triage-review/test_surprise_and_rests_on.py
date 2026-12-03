"""Two rules of round `2026-11-30-field-audit-fresh-eyes`, each with one home in
`references/shared.md` and cited, never restated, where it applies.

- `W`, what would surprise the owner given their rulings: the opening summary's head and close
  (ez-plan `Z3`), the final summary (ez-plan `Z14`, the coherence prompt), the `rests on:`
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

SHARED = [os.path.join(ROOT, s, "references", "shared.md") for s in ("triage-review", "ez-plan")]
EZ_CONTRACT = os.path.join(ROOT, "ez-plan", "references", "contract.md")
TR_CONTRACT = os.path.join(ROOT, "triage-review", "references", "contract.md")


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
    """`coherence.md` as (first message, second message, standalone form), `>` stripped, joined.
    The standalone form is split off so it can neither satisfy nor break a second-message check."""
    text = re.sub(r"^> ?", "", read("ez-plan", "prompts", "coherence.md"), flags=re.M)
    first, _, rest = text.partition("**The second message**")
    second, _, standalone = rest.partition("**The standalone form**")
    return joined(first), joined(second), joined(standalone)


def final_summary_paragraph():
    """Z14's bullet on the final summary, up to the next bullet of Z14 at its own depth."""
    m = re.search(r"^  - \*\*The final summary is what the owner reads.*?(?=^  - |\Z)",
                  read(EZ_CONTRACT), re.S | re.M)
    return joined(m.group(0)) if m else ""


class SurpriseHasOneHome(unittest.TestCase):
    def test_defined_in_shared(self):
        for path in SHARED:
            self.assertIn("What would surprise the owner", rule(read(path), "W"), path)

    def test_contract_sites_cite_it(self):
        ez = read(EZ_CONTRACT)
        for rid in ("Z3", "Z14"):
            self.assertIn("`W`", rule(ez, rid), "ez-plan contract %s does not cite `W`" % rid)
        self.assertIn("`W`", rule(read(SHARED[0]), "Q3"), "shared.md Q3 does not cite `W`")
        self.assertIn("`references/shared.md` W", rule(read(TR_CONTRACT), "R4"),
                      "triage-review contract R4 does not cite W")

    def test_step_sites_cite_it(self):
        self.assertIn("`references/shared.md` W", section(read("ez-plan", "steps", "2-opening.md"), "The summary"))
        self.assertIn("`references/shared.md` W", section(read("ez-plan", "steps", "3-plan.md"), "The coherence check"))
        coherence = joined(read("ez-plan", "prompts", "coherence.md"))
        self.assertIn("references/shared.md", coherence, "the coherence agent is not given shared.md")
        self.assertIn("`W`", coherence, "the coherence prompt's final summary does not cite W")
        route = joined(read("triage-review", "steps", "4-route.md"))
        self.assertRegex(route, r"\*\*In doubt between categories\*\*.*`references/contract.md` R4",
                         "the route question does not cite R4")


class RestsOnIsInQ3(unittest.TestCase):
    def test_q3_requires_the_line(self):
        for path in SHARED:
            q3 = rule(read(path), "Q3")
            self.assertIn("`rests on:`", q3, "%s's Q3 lacks the rests-on line" % path)
            self.assertIn("owner.md", q3, "%s's Q3 does not record the line" % path)

    def test_question_sites_cite_q3(self):
        sites = [
            section(read("ez-plan", "steps", "3-plan.md"), "The questions"),
            section(read("ez-plan", "steps", "3-plan.md"), "Plan with Artifact"),
            joined(read("triage-review", "steps", "4-route.md")),
            # node 4, round 2026-12-01-summaries-apply-sweep (I2)
            joined(read("triage-review", "steps", "1-blame.md")),
            # step 3 of round 2026-12-01-summaries-sweep-and-replay
            joined(read("triage-review", "steps", "diagnose-2-deposition-and-owner.md")),
            joined(read("triage-review", "steps", "diagnose-5-triage-and-relay.md")),
            # the contradicted-measurement fork only: the final-summary paragraph after it
            # also cites Q3, and would pass this before the fork is touched
            section(read("ez-plan", "steps", "3-plan.md"), "The coherence check").split(
                "**Then the final summary**")[0],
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
        s11 = relay[relay.index("**Append the exchange"):]
        self.assertIn("`rests on:`", s11[:300], "§11 does not carry the question's line")
        for rel in (("triage-review", "references", "contract.md"),
                    ("triage-review", "steps", "4-route.md")):
            text = joined(read(*rel))
            for m in re.finditer(r"node 4's[^.]*", text):
                if "answer" in m.group(0):  # a record site, not node 4 described as process
                    self.assertIn("`rests on:`", m.group(0), "%s: %s" % (rel[-1], m.group(0)))


    def test_final_summary_sites_cite_their_home(self):  # I3, I7-I11
        plan = section(read("ez-plan", "steps", "3-plan.md"), "The coherence check")
        summary = plan[plan.index("**Then the final summary**"):]
        self.assertIn("Z14 item 6", summary, "I7: the step restates Z14's placement instead")
        z14 = final_summary_paragraph()
        reads = z14[z14.index("**What it reads**"):z14.index("**What it selects from**")]
        self.assertNotIn("what the check reads", reads, "I8: Z14 overstates the summary's reading")
        form = z14[z14.index("**Its form**"):z14.index("**Where it goes.**")]
        self.assertIn("for the session", form, "I11: the rests-on lines read as shown")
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
        z3 = rule(read(EZ_CONTRACT), "Z3")
        self.assertIn("`W`", z3[z3.index("**The close**"):], "Z3's close does not cite W")

    def test_q3_scope_and_record(self):  # step 1b
        for path in SHARED:
            q3 = rule(read(path), "Q3")
            self.assertIn("wherever that question is recorded", q3, path)
            self.assertIn("artifact's terms", q3, path)

    def test_express_goal_asked_alone(self):  # step 1c
        for path in SHARED:
            self.assertEqual(rule(read(path), "M").count("Ask it alone"), 1, path)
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
        # Owner, 2026-12-03: the summary asks nothing; the paste-ready prompt follows it (Z4).
        self.assertIn("Ask nothing at its end", second, "the summary ends on a question again")
        self.assertNotIn("would refuse", second, "the refusal question is back")
        self.assertNotIn("Do not read other runs' `owner.md`", second, "D1: still blind")
        self.assertNotIn("leaves out", second, "D2: the left-out list is back")
        self.assertIn("Do not read other runs' `owner.md`", first, "D1: the check must stay blind")
        z14 = final_summary_paragraph()
        self.assertIn("`owner.md`", z14, "D2: the summary is not recorded in owner.md")
        self.assertNotIn("not in the final summary", z14, "D2: the left-out mark is back")
        plan_step = section(read("ez-plan", "steps", "3-plan.md"), "The coherence check")
        plan_step = plan_step[plan_step.index("**Then the final summary**"):]
        self.assertIn("drafter", plan_step, "I4: the summary does not go through the drafter")
        for text in (z14, plan_step, joined(read("ez-plan", "prompts", "coherence.md"))):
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


if __name__ == "__main__":
    unittest.main()
