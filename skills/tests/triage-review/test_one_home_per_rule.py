"""Each rule is written once, in the file its skill's `references/contract.md` index names (owner,
2026-12-21, on the contract as the one source of truth: "I think your read of the narrowing makes
sense and it cleans up duplication"). A rule with two homes is where copies start to drift."""

import os
import re
import unittest

from _rules import SKILLS, index, rule_text, text_of

# Rules with homes the index names as a group, or that both skills share: the diagnosis route's,
# Codex's and the journal's. `shared.md` is not indexed.
ELSEWHERE = re.compile(r"D\d|X\d|K\d")


def files(skill):
    for base, _, names in os.walk(SKILLS[skill]):
        for name in names:
            if name.endswith(".md"):
                yield os.path.relpath(os.path.join(base, name), SKILLS[skill]).replace(os.sep, "/")


def definitions(skill):
    """{rule ID: [files with a line that opens `**Zn.`]}"""
    found = {}
    for rel in files(skill):
        if rel == "references/shared.md":
            continue
        for rid in re.findall(r"^\s*(?:- |\d+\. )?\*\*([A-Z]\d*)\.", text_of(skill, rel), re.M):
            if not ELSEWHERE.fullmatch(rid):
                found.setdefault(rid, []).append(rel)
    return found


class OneHome(unittest.TestCase):
    def test_the_index_and_the_files_agree(self):
        for skill in SKILLS:
            self.assertEqual({rid: [path] for rid, path in index(skill)}, definitions(skill), skill)

    def test_no_rule_is_listed_twice(self):
        for skill in SKILLS:
            ids = [rid for rid, _ in index(skill)]
            self.assertEqual(len(ids), len(set(ids)), skill)
        self.assertEqual([f"Z{n}" for n in range(1, 17)], [rid for rid, _ in index("ez-plan")])

    def test_every_rule_has_text(self):
        for skill in SKILLS:
            for rid, path in index(skill):
                self.assertGreater(len(rule_text(skill, rid).split()), 25, f"{skill} {rid} in {path}")


if __name__ == "__main__":
    unittest.main()
