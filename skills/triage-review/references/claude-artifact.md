# A versioned Artifact as the unit

The one document outside git this skill runs on. Anything else outside git — a session transcript
included — stops: "not a git repository". Read before step 1 where the findings are about one.

- **A unit of one**, the replay; skip *The unit* and *The tree* of `steps/1-blame.md` (node 2 does
  not apply), but say the logical unit of work as *The unit* does. `RECORD` is placed as
  `references/shared.md` K1 says, never in the replay.
- **Build the replay**: a fresh git repository in a temporary directory (`mktemp -d`), one commit
  per version, message its label or `unlabelled`. Date each by its publish time where you hold one,
  otherwise by the nearest later time you hold, keeping the order, and say `publish time not held`
  in that commit's message. Take the versions from what this session holds — files it published, its
  conversation, a handoff file — plus the live version from the Artifact tool's `read`; assume no
  way to fetch past versions. Using the session's own context as the source of the versions is not
  the transcript route. A version not held is named in `sort.md` as not held, noted in the next
  replayed commit's message, and treated as unlabelled. The replay is `REPO` for blame, the evidence
  pack and the readers' window. Its window base, where `--since` does not give one, is its first
  commit, v1, stated and not asked.
- **Fixes on fixes, per version**, from its label, this session's record or a handoff file; failing
  those, inferred from the versions and the context held. `sort.md` says per version which it rested
  on, inferred ones marked. Where an inferred call alone decides whether the round is fixes on
  fixes, ask the owner now (node 4, a process question), in the Artifact's terms — *was this version
  published to apply review findings?* — with its `rests on:` line written and its checks run first
  (`references/shared.md` Q3), and write the question, its line and the answer verbatim into
  `sort.md` under the round.
- **A settled fix** lands as a new published version of the same Artifact — read first, then
  published to its URL — its label saying it applies findings from the run (`references/shared.md`
  C).
