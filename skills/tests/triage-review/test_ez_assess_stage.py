"""ez-assess's stage.py: the size count the owner's 1 KLOC line is read against, and the diff the
report is written from. A record leaking into the count inflates the size."""

import os
import subprocess
import sys
import tempfile
import unittest

from _repo import ROOT, Repo

STAGE = os.path.join(os.environ.get("EZ_ASSESS_DIR_UNDER_TEST") or os.path.join(ROOT, "ez-assess"),
                     "scripts", "stage.py")


class StageTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.repo = Repo(os.path.join(self.tmp, "r"))
        self.base = self.repo.commit("base", {
            "src/app.py": "a\nb\n",
            "docs/plans/old/plan.md": "the old plan\n",
        })
        self.head = self.repo.commit("work", {
            "src/app.py": "a\nB\nc\n",                      # 2 added, 1 deleted
            "src/new.py": "x\n" * 10,                        # 10 added
            "tests/test_app.py": "t\n" * 50,                 # a test: not counted
            "Proj.Tests/FooTests.cs": "t\n" * 40,            # a .NET test project: not counted
            "docs/plans/new/owner.md": "ruling\n" * 30,      # a record: not counted
        })
        self.out = os.path.join(self.tmp, "out")

    def stage(self, out=None, check=True):
        return subprocess.run(
            [sys.executable, STAGE, "--repo", self.repo.path, "--base", self.base,
             "--head", self.head, "--out", out or self.out,
             "--records", "docs/plans"],
            check=check, capture_output=True, text=True)

    def test_counts_production_lines_only(self):
        printed = self.stage().stdout
        self.assertIn("production lines changed: 13 (12 added, 1 deleted) in 2 files", printed)
        self.assertIn("2 test files, 1 record files", printed)

    def test_diff_excludes_records_and_keeps_tests(self):
        self.stage()
        with open(os.path.join(self.out, "code.diff")) as fh:
            diff = fh.read()
        self.assertNotIn("docs/plans", diff)
        self.assertIn("src/new.py", diff)
        self.assertIn("tests/test_app.py", diff)


if __name__ == "__main__":
    unittest.main()
