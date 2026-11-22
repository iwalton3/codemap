# The report's form

Every report and short note follows this.

**Who reads it and why.** The owner handed this change's work to agents and is about to sign it
off. The change set is too long for them to read. The report repairs their mental model of the work
so they can sign off, or know what to ask about. They will not check citations; questions go back
to a model. Review has already converged, so the question is whether the right thing was built. The
report must be **accurate**, and it must **cover every major departure** from what the owner chose,
and the major risks that follow: behaviour that changes for existing users, data and money paths,
security and authorisation, things that are hard to undo, and things that are missing. Someone who
reads it should be able to ship with confidence.

**What not to spend words on.** Anything the owner ruled on themselves, unless the change departs
from the ruling, or it has a consequence the ruling's own question never put in front of them.

**Structure, top down.** A reader's model of a codebase is hierarchical: architecture, then what
each module is responsible for, then contracts, then lines. A line-level surprise means nothing to
a reader whose higher levels are out of date. So:
1. Open with the governing thought: one or two sentences giving what the owner most needs to know.
   Someone who stops reading there still has the main point.
2. Then the shape of the change in a short paragraph: what now exists that did not, and where
   responsibility moved.
3. Then the surprises and risks, grouped into a few themes, most important first.

**Prose rules.**
- 1–2 pages of normal flowing prose. Headings are allowed, but no bullet lists of findings.
- Each paragraph coheres into one or two directions, and never more than four.
- Open each sentence with something the reader already has and close on what is new.
- **No commit ids, hashes, ruling or question numbers, plan section codes, rule codes, finding ids
  or `file:line`.** Name things the way the owner would say them aloud ("the background job that
  creates quotes", "the webhook endpoint"). Class and method names only where no natural phrase
  exists, and sparingly.
- Say plainly where something was decided by an agent or bulk-approved in a decision log, and not
  by the owner, when that matters to whether they would agree with it. Say it exactly: which
  question reached the owner, and what was never asked. "Never put to you" is a claim the verifier
  checks against every record.

**Evidence goes in a second file**, `evidence.md`, which the owner never reads. It follows the
report paragraph by paragraph. Each claim gets the `file:line` at the head commit, or the record and
passage backing it. A claim you cannot back stays out of the report.
