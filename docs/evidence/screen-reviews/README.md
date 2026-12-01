# Screen reviews

This folder holds the record of each screen review: the review itself, the brief the reviewer got, the manifest of states, and the scripts that made the captures.

## Captures from before November 2026

No screenshot or screen recording added before November 2026 is in the working tree. They were removed on 2026-12-01 in two passes, 2,915 files and about 245 MiB from this folder. The rule is in [media-in-history.md](../../media-in-history.md): the repository keeps only media that the site, a test or a page in it loads, and a capture that only a review record cites lives in Git history.

The first pass kept 131 captures: the `photography-*-20261030` rounds, because this file called their concept selection open, and `analytics-launch-rules-29828aa`, because an audit links to it. The second pass removed them. The selection closed on 2026-10-30, when the approved preview shipped, and a link from a dated audit no longer keeps a capture.

The records, briefs, manifests and scripts are unchanged. A record, or a link to a review's folder, may now lead to a packet whose captures are not on disk. `analytics-launch-rules-29828aa` held nothing but captures, so the folder itself is gone; the link to it in `docs/audits/20261006-analytics-site-rethink/README.md` resolves only in history.

Nothing left the history. To look at a removed capture again, check its folder out of the last commit that had it:

    git checkout 71cc524d -- docs/evidence/screen-reviews/<folder>

That also stages the files. When you are done, put the folder back so the captures are not committed again:

    git restore --staged --worktree docs/evidence/screen-reviews/<folder>

## New captures

New reviews still write their captures here. Keep them while the review is open, and remove them in the change that closes it. `tests/photography-rethink.spec.ts` still writes PNG files into `photography-20261030-concepts`; `.gitignore` ignores them.
