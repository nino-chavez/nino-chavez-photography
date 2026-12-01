# Screen reviews

This folder holds the record of each screen review: the review itself, the brief the reviewer got, the manifest of states, and the scripts that made the captures.

## Captures from before November 2026

Most screenshots and screen recordings added before November 2026 are no longer in the working tree. They were removed on 2026-12-01 to keep the clone small: 2,784 files, 170 MiB. The records, briefs, manifests and scripts are unchanged. A record, or a link to a review's folder, may now lead to a packet whose captures are not on disk.

131 older captures were kept:

- Every capture in the `photography-*-20261030` folders (117). The concept selection they support is still open, and the concept review names several of them.
- The 14 captures in `analytics-launch-rules-29828aa`. An audit links to that folder for its screens, and the folder holds nothing else.

Nothing left the history. To look at a removed capture again, check its folder out of the last commit that had it:

    git checkout 71cc524d -- docs/evidence/screen-reviews/<folder>

That also stages the files. When you are done, put the folder back so the captures are not committed again:

    git restore --staged --worktree docs/evidence/screen-reviews/<folder>

## New captures

New reviews still write their captures here. Before removing captures older than 30 days the same way, check three things outside this folder: no file names the capture, no link points at a folder the removal would empty, and no open decision rests on the round.
