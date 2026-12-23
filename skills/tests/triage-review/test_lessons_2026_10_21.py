"""Structural claims of run `2026-10-22-skills-lessons-deferred` (its plan, §1-§5): the rules it
added have a home, and the lookback sits where it cannot reach the sorters. Each failed at
`9515cb8`, before the run. What the lookback finds on a real round is measured by the plan's dry
run (§7), not here.
"""

import os
import re
import unittest

from _repo import ROOT, SKILL_DIR
from _rules import rule_text

EZ = os.path.join(ROOT, "ez-plan")
SHARED = os.path.join(SKILL_DIR, "references", "shared.md")


def read(*parts):
    with open(os.path.join(*parts), encoding="utf-8") as fh:
        return fh.read()


def joined(text):
    """Soft wraps joined, so a phrase across a line break still matches."""
    return re.sub(r"\s+", " ", text)


def rule(text, rid):
    """The body of a `- **<rid>.` rule, up to the next rule or heading."""
    m = re.search(rf"^- \*\*{re.escape(rid)}\.(.*?)(?=^- \*\*[A-Z][0-9]*\.|^#)", text, re.S | re.M)
    return joined(m.group(1)) if m else ""


class SharedRules(unittest.TestCase):
    """§1: the round section, K5's previous round and its exception, and T1."""

    def setUp(self):
        self.shared = read(SHARED)

    def test_round_section_names_the_logical_unit_and_agents(self):
        s2 = rule(self.shared, "S2")
        self.assertIn("logical unit of work", s2)
        self.assertIn("agents launched", s2)

    def test_k5_defines_the_previous_round_and_its_exception(self):
        k5 = rule(self.shared, "K5")
        self.assertIn("previous round", k5)
        self.assertIn("same logical unit", k5)
        # The exception is scoped: the previous round's findings.md, for the lookback only.
        self.assertRegex(k5, r"previous round's `findings\.md`")
        self.assertIn("implementation.md", k5)

    def test_t1_is_the_home_of_red_on_the_claim(self):
        t1 = rule(self.shared, "T1")
        self.assertIn("on the claim", t1)
        self.assertIn("breaking", t1)
        self.assertIn("e2e", t1)


class TriageLookbackAndRoute(unittest.TestCase):
    """§3: *Look back* after the sorts, the three route categories, node 7's new question."""

    def setUp(self):
        self.route = read(SKILL_DIR, "steps", "4-route.md")
        self.contract = read(SKILL_DIR, "references", "contract.md")

    def test_look_back_sits_between_reconcile_and_route(self):
        heads = re.findall(r"^## (.+)$", self.route, re.M)
        self.assertIn("Look back", heads)
        self.assertEqual(heads.index("Look back"), heads.index("Reconcile") + 1)
        self.assertEqual(heads.index("Route"), heads.index("Look back") + 1)

    def test_no_sorter_brief_is_given_the_lookback(self):
        for name in ("sorter.md",):
            self.assertNotIn("re-raise", read(SKILL_DIR, "prompts", name))
        for step in ("2-sort.md", "3-blind-sort.md"):
            self.assertNotIn("re-raise", read(SKILL_DIR, "steps", step))
        reconcile = self.route.split("## Look back")[0]
        self.assertNotIn("re-raise", reconcile)

    def test_sibling_site_counts_and_texts_stay_out_of_sort(self):
        # Owner, 2026-10-22: a sibling site is a re-raise; the side-by-side texts go to a file the
        # triager is never shown, since sort.md reaches it (diagnose.md D2).
        look = joined(self.route.split("## Look back")[1].split("## Route")[0]).replace("*", "")
        self.assertIn("sibling site", look)
        # Owner, 2026-10-22, after the second dry run over-matched: an exact issue, not related.
        self.assertIn("not for similar related issues", look)
        self.assertIn("new evidence", look)
        self.assertIn("RECORD/lookback.md", look)
        reading = joined(self.contract.split("**1. A reading, verbatim.**")[1].split("**2.")[0])
        self.assertIn("lookback.md", reading)
        self.assertIn("lookback.md", rule(read(SHARED), "K5"))

    def test_r4_names_the_three_categories(self):
        r4 = rule_text("triage-review", "R4")
        for category in ("Insufficient buildout", "Incoherent assumptions", "Over-reification"):
            self.assertIn(category, r4)

    def test_node_7_no_longer_asks_diagnose_or_not(self):
        for path in (os.path.join(SKILL_DIR, "steps", "4-route.md"),
                     os.path.join(SKILL_DIR, "references", "contract.md"),
                     os.path.join(ROOT, "README.md"),
                     os.path.join(ROOT, "dist", "README.md")):
            # The READMEs are the canonical skills repo's and are not published with the skills.
            if path.endswith("README.md") and not os.path.exists(path):
                continue
            self.assertNotIn("diagnose, or don't", joined(read(path)), path)


class EzPlanChecks(unittest.TestCase):
    """§5: the coherence check's fifth question and its bounded reading; the drafter cites T1."""

    def test_coherence_asks_five_questions_with_bounded_reading(self):
        text = joined(read(EZ, "prompts", "coherence.md"))
        self.assertIn("Answer five questions", text)
        self.assertIn("Reply in five sections", text)
        for source in ("MEMORY.md", "docs/rules/INDEX.md", "git log"):
            self.assertIn(source, text)

    def test_drafter_cites_t1(self):
        self.assertRegex(joined(read(EZ, "prompts", "drafter.md")), r"shared\.md`? T1")


if __name__ == "__main__":
    unittest.main()
