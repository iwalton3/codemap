#!/usr/bin/env python3
"""Stage an ez-assess run: the size count and the code diff.

    stage.py --repo R --base B --head H --out DIR [--records PATH]... [--tests REGEX]

Writes DIR/code.diff (base...head, records excluded) and DIR/size.txt. Prints the size summary,
including every file it did not count, so the owner sees what the count rests on.
"""
import argparse
import os
import re
import subprocess
import sys

# Paths a change touches that are not production code. A repository whose tests live elsewhere
# passes --tests; the summary lists every excluded file, so a wrong guess is visible, not silent.
DEFAULT_TESTS = (r"(^|/)(tests?|__tests__|specs?|testdata|fixtures)(/|$)"
                 r"|(^|/)[^/]*\.Tests?(/|$)"
                 r"|(^|/)(test_[^/]*|[^/]*_test\.[^/]+|[^/]*\.(test|spec)\.[^/]+|[^/]*Tests?\.cs)$")


def git(repo, *args, binary=False):
    out = subprocess.run(["git", "-C", repo, *args], check=True, capture_output=True)
    return out.stdout if binary else out.stdout.decode("utf-8", "replace")


def under(path, prefixes):
    return any(path == p or path.startswith(p.rstrip("/") + "/") for p in prefixes)


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--repo", required=True)
    ap.add_argument("--base", required=True)
    ap.add_argument("--head", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--records", action="append", default=[],
                    help="a directory of plan/triage/assess records in the tree (repeatable)")
    ap.add_argument("--tests", default=DEFAULT_TESTS, help="regex for test paths")
    a = ap.parse_args(argv)

    repo, out = a.repo, a.out
    records = [r.strip("/") for r in a.records]
    tests = re.compile(a.tests)
    merge_base = git(repo, "merge-base", a.base, a.head).strip()
    os.makedirs(out, exist_ok=True)

    counted, test_files, record_files, binary = [], [], [], []
    prod_add = prod_del = 0
    for line in git(repo, "diff", "--numstat", "-M", merge_base, a.head).splitlines():
        add, dele, path = line.split("\t", 2)
        if " => " in path:  # a rename: count it under its new name
            path = re.sub(r"\{[^}]*? => ([^}]*)\}", r"\1", path)
            path = path.split(" => ")[-1]
            path = path.replace("//", "/")
        if under(path, records):
            record_files.append(path)
        elif tests.search(path):
            test_files.append(path)
        elif add == "-":
            binary.append(path)
        else:
            counted.append(path)
            prod_add += int(add)
            prod_del += int(dele)

    pathspec = ["--", "."] + [f":(exclude){r}" for r in records]
    with open(os.path.join(out, "code.diff"), "w", encoding="utf-8") as fh:
        fh.write(git(repo, "diff", merge_base, a.head, *pathspec))

    total = prod_add + prod_del
    lines = [f"merge base: {merge_base}", f"head: {git(repo, 'rev-parse', a.head).strip()}",
             f"production lines changed: {total} ({prod_add} added, {prod_del} deleted) "
             f"in {len(counted)} files",
             f"not counted: {len(test_files)} test files, {len(record_files)} record files, "
             f"{len(binary)} binary files"]
    for label, files in (("counted", counted), ("tests", test_files),
                         ("records", record_files), ("binary", binary)):
        lines.append(f"\n[{label}]")
        lines.extend(f"  {f}" for f in files)
    text = "\n".join(lines) + "\n"
    with open(os.path.join(out, "size.txt"), "w", encoding="utf-8") as fh:
        fh.write(text)
    print("\n".join(lines[:4]))
    print(f"full list: {os.path.join(out, 'size.txt')}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
