"""The planning journal, `K6` (pointed at from `references/shared.md`, written in `references/journal.md`), and the superseded caveat, `S3` (run
`2026-12-08-planning-journal`, plan item 5). Each assertion names the claim it pins.
Byte-identity of the two `shared.md` copies is `test_ez_plan_contract.py`'s.
"""

import os
import re
import unittest

from _repo import ROOT

SHARED = [os.path.join(ROOT, s, "references", "shared.md") for s in ("triage-review", "ez-plan")]
JOURNAL = [os.path.join(ROOT, s, "references", "journal.md") for s in ("triage-review", "ez-plan")]
PLAN_STEP = os.path.join(ROOT, "ez-plan", "steps", "3-plan.md")
RELAY_STEP = os.path.join(ROOT, "triage-review", "steps", "diagnose-5-triage-and-relay.md")

OPEN_ITEM = ("something left undecided because of a spike or unbuilt because the plan broke "
             "somehow")


def read(path):
    with open(path, encoding="utf-8") as fh:
        return fh.read()


def joined(text):
    return re.sub(r"\s+", " ", text)


def rule(text, rid):
    """One `- **<rid>.` rule's text, up to the next top-level rule or heading."""
    m = re.search(r"^- \*\*%s\..*?(?=^- \*\*[A-Z][0-9]*\.|^## |\Z)" % re.escape(rid), text, re.S | re.M)
    return m.group(0) if m else ""


def sub_bullet(text, label):
    """One `- **<label>` bullet of the journal's rule, up to the next one or the file's end."""
    m = re.search(r"^- \*\*%s.*?(?=^- \*\*|\Z)" % re.escape(label), text, re.S | re.M)
    return m.group(0) if m else ""


def section(text, heading):
    m = re.search(r"^## %s\n.*?(?=^## |\Z)" % re.escape(heading), text, re.S | re.M)
    return m.group(0) if m else ""


class TheJournalRule(unittest.TestCase):
    def test_both_copies_define_k6(self):
        for path in SHARED:
            self.assertIn("`references/journal.md`", rule(read(path), "K6"),
                          f"{path}'s K6 does not send the reader to the journal's rules")
        for path in JOURNAL:
            self.assertIn("**K6. The journal**", read(path), f"{path} holds no K6 (the journal)")

    def test_k6_names_both_locations(self):
        k6 = joined(read(JOURNAL[0]))
        self.assertIn("project memory directory", k6,
                      "K6 does not put the journal in the project memory directory")
        self.assertIn("$(git rev-parse --git-common-dir)/plan-journal.md", k6,
                      "K6 does not name the git common directory as the journal's fallback")

    def test_k6_quotes_the_open_item_definition(self):
        self.assertIn(OPEN_ITEM, joined(read(JOURNAL[0])),
                      "K6 does not quote the owner's open-item definition verbatim")

    def test_done_outcomes(self):
        pruning = joined(sub_bullet(read(JOURNAL[0]), "Pruning"))
        self.assertIn("Done: *executed*, *stopped with nothing left*, `cancelled`;", pruning,
                      "K6's pruning does not name executed, stopped with nothing left and "
                      "cancelled as the outcomes that count as done")

    def test_done_entries_are_not_reported(self):
        # A `cancelled` or stopped entry never gets *executed*; keyed on *executed*, the closing
        # step would report it as interrupted until pruned (owner, 2026-12-08: "Agreed").
        k6 = read(JOURNAL[0])
        for label in ("Interrupted", "The closing step"):
            text = joined(sub_bullet(k6, label))
            self.assertIn("not done", text, f"K6's *{label}* does not key on an entry not done")
            self.assertNotIn("no *executed*", text,
                             f"K6's *{label}* keys on *executed*, so it reports cancelled runs")

    def test_k5_says_the_journal_is_not_a_prior_record(self):
        self.assertIn("The journal (`K6`) is not a prior record",
                      joined(rule(read(SHARED[0]), "K5")),
                      "K5 does not exclude the journal from the prior records")


class TheSitesThatWriteIt(unittest.TestCase):
    def test_every_plan_ends_on_the_closing_step(self):
        plan = joined(section(read(PLAN_STEP), "The plan"))
        self.assertIn("closing step", plan, "3-plan.md's *The plan* does not name the closing step")
        self.assertIn("`references/journal.md` K6", plan,
                      "3-plan.md's *The plan* does not cite K6 for the closing step")

    def test_the_relay_writes_the_entry_before_it_ends(self):
        text = read(RELAY_STEP)
        last = text.rindex("This is the last step.")
        before = joined(text[:last].rstrip().rsplit("\n\n", 1)[-1])
        self.assertIn("`references/journal.md` K6", before,
                      "the diagnosis relay does not write the journal entry before its last line")
        self.assertIn("*diagnosed, relayed*", before,
                      "the diagnosis relay's journal entry does not carry its outcome")


class SupersededKeepsItsCaveat(unittest.TestCase):
    def test_both_copies_define_s3(self):
        for path in SHARED:
            self.assertTrue(rule(read(path), "S3"), f"{path} defines no S3 (superseded caveat)")


if __name__ == "__main__":
    unittest.main()
