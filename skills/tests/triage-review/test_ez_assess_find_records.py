"""ez-assess's find_records.py: the owner's rulings for a change can ride another branch's PR
(Acme.API #473's records were on #472's branch), so a search of the head alone misses them."""

import os
import subprocess
import sys
import tempfile
import unittest

from _repo import ROOT, Repo

FIND = os.path.join(os.environ.get("EZ_ASSESS_DIR_UNDER_TEST") or os.path.join(ROOT, "ez-assess"),
                    "scripts", "find_records.py")


class FindRecordsTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        r = self.repo = Repo(os.path.join(self.tmp, "r"))
        r.commit("base", {"src/a.py": "a\n"})
        r.git("branch", "-M", "main")
        r.git("checkout", "-q", "-b", "other")
        r.commit("records ride this branch", {
            "docs/plans/run-x/owner.md": "Q about #473. A: yes\n",
            "docs/plans/run-x/decisions.md": "log\n",
            "docs/plans/run-x/plan.md": "the plan\n",
            "docs/triage/round-y/sort.md": "review of #473\n",
            "docs/plans/run-z/owner.md": "unrelated\n",
        })
        r.git("checkout", "-q", "main")
        r.git("checkout", "-q", "-b", "feature")
        r.commit("the change", {"src/a.py": "b\n"})

    def find(self, *extra):
        return subprocess.run(
            [sys.executable, FIND, "--repo", self.repo.path, "--term", "#473",
             "--dest", "docs/plans", "--dest", "docs/triage", *extra],
            check=True, capture_output=True, text=True).stdout

    def test_finds_records_on_another_branch(self):
        out = self.find()
        self.assertIn("run-x  [other:docs/plans/run-x]", out)
        self.assertIn("round-y", out)     # a triage record with no owner.md still counts
        self.assertNotIn("run-z", out)
        self.assertIn("2 of 3 records matched", out)

    def test_copies_rulings_and_records_apart_and_never_the_plan(self):
        dest = os.path.join(self.tmp, "run")
        self.find("--copy-to", dest)
        self.assertEqual(os.listdir(os.path.join(dest, "rulings")), ["run-x.owner.md"])
        self.assertEqual(sorted(os.listdir(os.path.join(dest, "records"))),
                         ["round-y.sort.md", "run-x.decisions.md"])


if __name__ == "__main__":
    unittest.main()
