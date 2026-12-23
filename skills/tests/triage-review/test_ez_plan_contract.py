"""`ez-plan` shares its groups with `triage-review` through `references/shared.md`, and cites both of
its contracts by rule ID (ideas/plan-skill-split/README.md). Two checks:

- the `pin-defs` regions in `ez-plan/references/shared.md` match `triage-review`'s sorter prompt, so
  both skills sort into the same categories;
- every rule ID either skill cites with a file is defined in that file, so a renamed or removed
  rule fails here rather than leaving a citation pointing at nothing.
"""

import os
import re
import unittest

from _repo import ROOT, SKILL_DIR
from _rules import ez_rule, index

EZ = os.path.join(ROOT, "ez-plan")
SHARED = os.path.join(EZ, "references", "shared.md")
CONTRACT = os.path.join(EZ, "references", "contract.md")
SORTER = os.path.join(SKILL_DIR, "prompts", "sorter.md")

REGION = re.compile(r"<!--pin-defs-->(.*?)<!--/pin-defs-->", re.S)
DEFINED = re.compile(r"^\s*(?:- |[0-9]+\. )?\*\*([A-Z][0-9]*(?:\.[0-9]+)?)\.", re.M)
# `references/shared.md` K1, `steps/3-plan.md` Z9-Z10. A bare `Z11` in prose is not checked.
CITED = re.compile(r"`((?:references|steps)/[\w-]+)\.md`,? ((?:[A-Z][0-9]*(?:-[A-Z]?[0-9]+)?(?:, )?)+)")


def read(path):
    with open(path, encoding="utf-8") as fh:
        return fh.read()


def defined(path):
    return set(DEFINED.findall(read(path)))


def expand(ids):
    out = []
    for part in re.findall(r"[A-Z][0-9]*(?:-[A-Z]?[0-9]+)?", ids):
        m = re.fullmatch(r"([A-Z])([0-9]+)-[A-Z]?([0-9]+)", part)
        if m:
            out += [f"{m.group(1)}{n}" for n in range(int(m.group(2)), int(m.group(3)) + 1)]
        elif part:
            out.append(part)
    return out


class SharedGroupsPinned(unittest.TestCase):
    def test_shared_matches_the_sorter(self):
        self.assertEqual(
            REGION.findall(read(SHARED)), REGION.findall(read(SORTER)),
            "ez-plan/references/shared.md's pin-defs have drifted from triage-review's sorter.md")


class SharedContractIsOneFile(unittest.TestCase):
    def test_both_copies_are_byte_identical(self):
        for name in ("shared.md", "express.md", "codex.md", "journal.md"):
            self.assertEqual(
                read(os.path.join(EZ, "references", name)),
                read(os.path.join(SKILL_DIR, "references", name)),
                f"references/{name} differs between ez-plan and triage-review; it is one file kept "
                "in both skills, so change it in both or neither")


class CitationsResolve(unittest.TestCase):
    def test_every_cited_id_is_defined(self):
        missing = []
        for skill in (EZ, SKILL_DIR):
            targets = {f"{d}/{name[:-3]}": defined(os.path.join(skill, d, name))
                       for d in ("references", "steps") for name in os.listdir(os.path.join(skill, d))
                       if name.endswith(".md")}
            for base, _, names in os.walk(skill):
                for name in names:
                    if not name.endswith(".md"):
                        continue
                    path = os.path.join(base, name)
                    for which, ids in CITED.findall(read(path)):
                        for rid in expand(ids.strip()):
                            if rid not in targets.get(which, ()):
                                missing.append(f"{os.path.relpath(path, ROOT)}: {which}.md {rid}")
        self.assertEqual(missing, [], "cited rule IDs that are not defined:\n  " + "\n  ".join(missing))

    def test_the_check_finds_definitions(self):
        # A regex that matched nothing would pass the check above vacuously.
        self.assertTrue({"U", "G1", "G2", "A", "S1", "S2", "Q1", "K5", "C"} <= defined(SHARED))
        self.assertEqual({"Z1", "Z2"}, defined(os.path.join(EZ, "steps", "1-input.md")))
        self.assertIn("K6", defined(os.path.join(EZ, "references", "journal.md")))
        self.assertEqual({"X1", "X2"}, defined(os.path.join(EZ, "references", "codex.md")))



class PlanningOnlyConversation(unittest.TestCase):
    """Owner, 2026-10-02 (DESIGN.md, `Z9`): a conversation only about planning the work is the
    opening of a Discuss First begun before `/ez-plan` ran. Its record is written once, when the
    skill starts; a later discussion appends to it; it is drafted in the session; the work items
    are listed and checked against the code first where they were not; and a handoff is
    recommended on the work done during planning, not on length. Round
    `2026-10-02-planning-only-rule`."""

    def flat(self, *parts):
        with open(os.path.join(EZ, *parts), encoding="utf-8") as fh:
            return " ".join(fh.read().replace("**", "").split())

    def section(self, text, start, end):
        return text.split(start, 1)[1].split(end, 1)[0]

    def test_contract(self):
        po = self.flat("references", "planning-only.md")
        inp = self.flat("steps", "1-input.md")
        self.assertIn("If it is, read `references/planning-only.md` now", inp)
        self.assertIn("solely about planning this work", inp)
        for needle in ("You draft the plan, whatever the session's length",
                       "still current and was not refuted by a later turn", "When the skill starts",
                       "the opening of a Discuss First begun before `/ez-plan` ran",
                       "did not both list the work items", "a lot of work happened during planning",
                       "not the session's length", "--resume",
                       "Settling reads that record as well as the sort", "marked superseded", "K3"):
            self.assertIn(needle, po)
        c = " ".join(self.flat(*path.split("/")) for path in sorted({p for _, p in index()})) + po
        for gone in ("launch the drafter — except on a planning-only conversation",
                     "does the enumeration first, against the code as it stands",
                     "before drafting or handing off", "neither enumerated",
                     "nothing before planning this work",
                     "on a planning-only conversation, everything still current"):
            self.assertNotIn(gone, c)
        self.assertIn("the record in `RECORD/owner.md`", ez_rule("Z14"))

    def test_input_writes_the_record_before_the_sort(self):
        inp = self.flat("steps", "1-input.md")
        self.assertLess(inp.index("Is this a planning-only conversation"), inp.index("Z2. The todo list's sort"))
        self.assertIn("what to write before the sort", inp)
        self.assertIn("before the sort", self.flat("references", "planning-only.md"))

    def test_plan_step_writes_nothing_and_reads_the_record(self):
        plan = self.flat("steps", "3-plan.md")
        self.assertIn("on a planning-only conversation, whatever its length", plan)
        self.assertNotIn("first write to `RECORD/owner.md`", plan)
        self.assertNotIn("Skip a question only where a discussion clearly", plan)
        self.assertIn("the one before `/ez-plan` ran", plan)

    def test_opening_cites_z7_and_settles_from_the_record(self):
        op = self.flat("steps", "2-opening.md")
        self.assertNotIn("on a planning-only conversation, everything still current", op)
        first = ez_rule("Z14").split("## Second pass", 1)[0]
        self.assertIn("on a planning-only conversation", first)

    # DESIGN.md is the canonical skills repo's and is not published with the skills.
    @unittest.skipUnless(os.path.exists(os.path.join(ROOT, "DESIGN.md")), "no DESIGN.md here")
    def test_design_quotes_the_rulings(self):
        with open(os.path.join(ROOT, "DESIGN.md"), encoding="utf-8") as fh:
            d = " ".join(fh.read().replace("**", "").split())
        for needle in ("Once when the skill is started", "a lot of measurements of existing",
                       "contact the idea with reality", "Yes measuring is still planning"):
            self.assertIn(needle, d)
        for gone in ("one write made just before drafting", "still offers Plan Later on length"):
            self.assertNotIn(gone, d)

    def test_shared_k3_untouched(self):
        # Supersession of the start-time record is ez-plan's (references/planning-only.md), scoped to direct invocations;
        # it must not reach /triage-review through the shared contract.
        self.assertNotIn("before the seal", self.flat("references", "shared.md"))

if __name__ == "__main__":
    unittest.main()
