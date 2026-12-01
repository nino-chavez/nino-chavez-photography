# Screen reviews

This folder holds the record of each screen review: the review itself, the brief the reviewer got, the manifest of states, and the scripts that made the captures.

## Captures from before November 2026

The screenshots and screen recordings added before November 2026 are no longer in the working tree. They were removed on 2026-12-01 to keep the clone small: 2,908 files, 243 MiB. The records, briefs, manifests and scripts are unchanged, so a record may still link to a capture that is not on disk. The seven captures that a file outside this folder names were kept.

Nothing left the history. To look at an old capture again, check its folder out of the last commit that had it:

    git checkout 71cc524d -- docs/evidence/screen-reviews/<folder>

That also stages the files. When you are done, put the folder back so the captures are not committed again:

    git restore --staged --worktree docs/evidence/screen-reviews/<folder>

## New captures

New reviews still write their captures here. Captures older than 30 days can be removed the same way, as long as no file outside this folder links to them.
