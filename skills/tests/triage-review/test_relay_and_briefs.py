"""2026-12-14, from an outside review of both skills (Astra) checked against the text: places
where one instruction could not be carried out as another was written."""

import os
import re
import unittest

from _repo import ROOT


def read(*parts):
    with open(os.path.join(ROOT, *parts), encoding="utf-8") as fh:
        return re.sub(r"\s+", " ", re.sub(r"^> ?", "", fh.read(), flags=re.M))


def between(text, start, end):
    i = text.index(start)
    return text[i:text.index(end, i)]


class DiagnosisRelay(unittest.TestCase):
    def setUp(self):
        self.step = read("triage-review", "steps", "diagnose-5-triage-and-relay.md")

    def test_reads_every_section_it_draws_on(self):
        reading = between(self.step, "Read the report's", "Give the user")
        for section in ("§2", "§3", "§5", "kill conditions", "§6", "§10"):
            self.assertIn(section, reading)

    def test_an_open_ended_question_is_written_without_options(self):
        moves = between(self.step, "**Then write the easy moves", "**Nothing is asked or applied")
        self.assertIn("open-ended", moves)
        self.assertNotIn("question with a small set of concrete answers where", moves)

    def test_every_command_that_plans_a_round_passes_the_spec_paths(self):
        end = between(self.step, "**End the relay on the record**", "**Write this run's journal")
        self.assertIn("every `--spec`", end)
        stop = between(read("triage-review", "SKILL.md"), "**`/ez-plan` is not installed**",
                       "**The owner wants a recovery")
        self.assertIn("every `--spec`", stop)


class Briefs(unittest.TestCase):
    def test_the_lens_launch_does_not_forbid_what_the_prompt_says(self):
        self.assertIn("one of two blind readers", read("triage-review", "prompts", "lens.md"))
        self.assertNotIn("told the other exists",
                         read("triage-review", "steps", "diagnose-4-lens-readers.md"))

    def test_the_drafter_may_run_checks_in_a_scratch_copy(self):
        brief = read("ez-plan", "prompts", "drafter.md")
        self.assertIn("Run code only where", brief)
        self.assertIn("*What is tried while drafting*", brief)
        self.assertIn("scratch copy", brief)
        self.assertNotIn("You write that one file and nothing else.", brief)


class ReferencesAreOpenedWhole(unittest.TestCase):
    """Shell output is cut near 30 KB and replaced by a 2 KB preview; both big references are past
    it, and 12 of 48 sessions since 2026-12-01 hit it."""

    def test_both_skills_say_how_to_open_their_files(self):
        for skill in ("triage-review", "ez-plan"):
            self.assertIn("with the Read tool", read(skill, "SKILL.md"), skill)


if __name__ == "__main__":
    unittest.main()
