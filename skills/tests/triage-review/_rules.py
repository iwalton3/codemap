"""Finds a skill's rule through the index in its `references/contract.md`, so a check names a rule
and not the file it happens to be in (one home per rule, 2026-12-21)."""

import os
import re

from _repo import ROOT, SKILL_DIR

SKILLS = {"ez-plan": os.path.join(ROOT, "ez-plan"), "triage-review": SKILL_DIR}
INDEX_ROW = re.compile(r"^\| `([A-Z]\d*)` \| .*? \| `([\w./-]+)` \|$", re.M)
START = r"^(?:\d+\. )?\*\*%s\."  # `**Z3.`, or the first item of a list: `1. **R5.`
WHOLE_FILE = ("Z14", "Z15")  # the rule is its file, subheadings included


def text_of(skill, path):
    with open(os.path.join(SKILLS[skill], *path.split("/")), encoding="utf-8") as fh:
        return fh.read()


def index(skill="ez-plan"):
    """[(rule ID, file)] in the order the contract lists them."""
    return INDEX_ROW.findall(text_of(skill, "references/contract.md"))


def rule_text(skill, rid):
    """The rule's text on one line, from its bold ID to the next rule or `## ` heading."""
    text = text_of(skill, dict(index(skill))[rid])
    start = re.search(START % rid, text, re.M)
    if not start:
        return ""
    text = text[start.start():]
    if rid not in WHOLE_FILE:
        end = re.search(r"^\*\*[A-Z]\d*\.|^## ", text[2:], re.M)
        text = text[:end.start() + 2] if end else text
    return " ".join(text.split())


def ez(*parts):
    return text_of("ez-plan", "/".join(parts))


def ez_rule(rid):
    return rule_text("ez-plan", rid)
