"""Express mode is one entry, `M` in `references/shared.md`, and every site that asks one of its
rows points to it instead of restating it (run `2026-10-26-express-mode`, plan steps 1-2). A site
that stops citing it is where a copy of the rows starts to drift. Byte-identity of the two copies
is `test_ez_plan_contract.py`'s.
"""

import os
import re
import unittest

from _repo import ROOT

SETTING = "For ez-plan/triage-review, the user has opted into express mode."
CITE = "`references/shared.md` M"

SHARED = [os.path.join(ROOT, s, "references", "shared.md") for s in ("triage-review", "ez-plan")]
CONTRACT = os.path.join(ROOT, "ez-plan", "references", "contract.md")
# Sites outside the contracts, each citing the entry by path and ID.
STEP_SITES = [
    "ez-plan/steps/2-opening.md",
    "ez-plan/steps/3-plan.md",
    "ez-plan/SKILL.md",
    "triage-review/SKILL.md",
]


def read(path):
    with open(path, encoding="utf-8") as fh:
        return fh.read()


def rule(text, rid):
    """One `- **<rid>.` rule's text, up to the next top-level rule or heading."""
    m = re.search(r"^- \*\*%s\..*?(?=^- \*\*[A-Z][0-9]*\.|^## |\Z)" % re.escape(rid), text, re.S | re.M)
    return m.group(0) if m else ""


def joined(text):
    return re.sub(r"\s+", " ", text)


class ExpressEntry(unittest.TestCase):
    def test_entry_holds_the_setting_line(self):
        for path in SHARED:
            entry = joined(rule(read(path), "M"))
            self.assertTrue(entry, "%s has no `M` entry" % path)
            self.assertIn(SETTING, entry, "%s's `M` lacks the setting line verbatim" % path)

    def test_k3_points_to_it(self):
        for path in SHARED:
            self.assertIn("`M`", rule(read(path), "K3"), "%s's K3 does not point to `M`" % path)


class AskingSitesCiteIt(unittest.TestCase):
    def test_contract_rules(self):
        text = read(CONTRACT)
        for rid in ("Z4", "Z5", "Z10", "Z14"):
            self.assertIn("`M`", rule(text, rid), "ez-plan contract %s does not cite `M`" % rid)

    def test_step_sites(self):
        for rel in STEP_SITES:
            self.assertIn(CITE, joined(read(os.path.join(ROOT, rel))), "%s does not cite %s" % (rel, CITE))


if __name__ == "__main__":
    unittest.main()
