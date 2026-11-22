#!/usr/bin/env python3
"""Find the plan and triage records that belong to a body of work, on every local branch.

    find_records.py --repo R --term T... [--dest PATH]... [--copy-to DIR]

A record is a run's directory: one level under a store or a destination. A triage round's record
often has no `owner.md` of its own, but its review results still belong to the work. Records are
searched in two places:
  - the git common directory's `triage/`, `plan/` and `assess/` stores, on the filesystem;
  - every in-tree destination a CLAUDE.md names (`--dest`), on every local branch. A unit's records
    can ride another branch's PR, so searching only the head misses them.
A record matches when any file in it contains a term (a PR number as "#473", a branch, a card key).
The same record on several branches is taken from the branch whose last commit touching it is newest.

With --copy-to, each matched record's `owner.md` / `owner-late.md` go to DIR/rulings/ and its
decision logs, sorts and review results to DIR/records/, each prefixed with the record's name.
"""
import argparse
import os
import subprocess
import sys

RULINGS = ("owner.md", "owner-late.md")
RECORDS = ("decisions.md", "sort.md")


def git(repo, *args):
    return subprocess.run(["git", "-C", repo, *args], check=True, capture_output=True,
                          text=True, encoding="utf-8", errors="replace").stdout


def wanted(name):
    if name in RULINGS:
        return "rulings"
    if name in RECORDS or "review-results" in name:
        return "records"
    return None


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--repo", required=True)
    ap.add_argument("--term", action="append", required=True)
    ap.add_argument("--dest", action="append", default=[])
    ap.add_argument("--copy-to")
    a = ap.parse_args(argv)
    repo = a.repo
    found = {}  # record name -> dict(where, files: {name: text}, matched: set)

    common = git(repo, "rev-parse", "--path-format=absolute", "--git-common-dir").strip()
    for store in ("triage", "plan", "assess"):
        root = os.path.join(common, store)
        if not os.path.isdir(root):
            continue
        for name in sorted(os.listdir(root)):
            d = os.path.join(root, name)
            if not os.path.isdir(d):
                continue
            files = {}
            for f in os.listdir(d):
                p = os.path.join(d, f)
                if os.path.isfile(p) and f.endswith(".md"):
                    with open(p, encoding="utf-8", errors="replace") as fh:
                        files[f] = fh.read()
            found[name] = {"where": d, "date": None, "files": files}

    refs = git(repo, "for-each-ref", "--format=%(refname:short)", "refs/heads").split()
    for dest in a.dest:
        dest = dest.strip("/")
        best = {}  # record name -> (commit time, ref, dir)
        for ref in refs:
            paths = git(repo, "ls-tree", "-r", "--name-only", ref, "--", dest).splitlines()
            dirs = {dest + "/" + p[len(dest) + 1:].split("/")[0]
                    for p in paths if "/" in p[len(dest) + 1:]}
            for d in dirs:
                t = int(git(repo, "log", "-1", "--format=%ct", ref, "--", d).strip() or 0)
                name = os.path.basename(d)
                if name not in best or t > best[name][0]:
                    best[name] = (t, ref, d)
        for name, (t, ref, d) in best.items():
            if name in found:
                continue
            files = {}
            for p in git(repo, "ls-tree", "--name-only", ref, "--", d + "/").splitlines():
                if p.endswith(".md"):
                    files[os.path.basename(p)] = git(repo, "show", f"{ref}:{p}")
            found[name] = {"where": f"{ref}:{d}", "date": t, "files": files}

    matched = []
    for name, rec in sorted(found.items()):
        terms = sorted({t for t in a.term for text in rec["files"].values() if t in text})
        if terms:
            matched.append((name, rec, terms))

    for name, rec, terms in matched:
        print(f"{name}  [{rec['where']}]  matched: {', '.join(terms)}")
    print(f"{len(matched)} of {len(found)} records matched")

    if a.copy_to:
        for name, rec, _ in matched:
            for f, text in rec["files"].items():
                kind = wanted(f)
                if not kind:
                    continue
                out = os.path.join(a.copy_to, kind)
                os.makedirs(out, exist_ok=True)
                with open(os.path.join(out, f"{name}.{f}"), "w", encoding="utf-8") as fh:
                    fh.write(text)
    return 0


if __name__ == "__main__":
    sys.exit(main())
