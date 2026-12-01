# Review media lives in Git history

The repository keeps only media that the site, a test or a page in the repository loads. Review
captures, audit screenshots and screen recordings are evidence of past work. They stay in Git
history and leave the current tree. The owner set this rule on 2026-12-01. It replaces the rule
applied that morning, which kept any capture a document cited and every capture behind an open
decision.

## What left the tree on 2026-12-01

The last commit that holds every file below is `71cc524d`.

| Folder | Files | MiB |
|---|---|---|
| `docs/evidence/screen-reviews` (that morning, pull request 269) | 2,784 | 170 |
| `docs/evidence/screen-reviews` (the eight photography folders dated 20261030 and `analytics-launch-rules-29828aa`) | 131 | 74.7 |
| `docs/reader-audits/photo-strip-2026-10-26` | 25 | 16.8 |
| `.agent-os/audits/automated` | 18 | 8.5 |
| `docs/implementation` (four folders) | 76 | 8.2 |
| `docs/design/concepts/2026-10-06-launch/captures` | 30 | 7.0 |
| `docs/audits` (`analytics-20260928`, `20260929-analytics-deep-review`) | 47 | 5.8 |
| Total of the second pass (every row but the first) | 327 | 121.0 |

The second pass removed 321 PNG images and 6 screen recordings. Every review, brief, manifest,
JSON receipt, script and page in those folders is still here.

The 117 captures in the photography folders dated 20261030 stayed that morning because the folder
README called the concept selection open. It is not: the newest entry of
`docs/design/concepts/photography-20261030/REVIEW.md` records that Nino authorized shipping the
approved preview on 2026-10-30, and pull request 241 shipped it. The other 14, in
`analytics-launch-rules-29828aa`, stayed because an audit links to that folder. A link from a dated
audit no longer keeps a capture.

## What stayed

- The 8 captures in `docs/evidence/approved-colors-20261102`, added on 2026-11-02. They are under
  30 days old.
- `docs/audits/analytics-20260928/representative-photo.webp`. The concept page beside it,
  `concepts.html`, loads it.
- The 3 images in `blueprint/portal/assets`. Portal pages load them.
- `static/`, and the snapshots in `tests/visual-regression.spec.ts-snapshots`. The site and the
  visual regression test read those.

## Records that point at removed files

These records name captures that are no longer in the tree. Their text is unchanged, and each
capture resolves at `71cc524d`.

- Every review, cold brief and manifest in `docs/evidence/screen-reviews`, and
  `docs/design/concepts/photography-20261030/REVIEW.md`, which links to those packets.
- `docs/reader-audits/photo-strip-2026-10-26/review.md` and `random-visits.json`.
- `docs/design/analytics-intelligence-experience.md`, which links four reviewed captures.
- `docs/ANALYTICS_BUILD.md` and the reviews, briefs, baselines and verification files under
  `docs/audits/analytics-20260928`, `docs/audits/20260929-analytics-deep-review` and
  `docs/implementation`.
- `docs/audits/20261006-analytics-site-rethink/README.md` links to
  `docs/evidence/screen-reviews/analytics-launch-rules-29828aa/`. That folder held only captures,
  so it is gone from the tree.
- `docs/design/concepts/2026-10-06-launch/README.md`. Its `index.html` still draws all 15 frames
  from its own data; only the screenshots of them left.
- `.agent-os/guides/visual-audit-framework.md` describes the file names the audit test writes.

The manifests of the 20261030 packets record a hash for each capture. A hash can still be checked
against history:
`git show 71cc524d:<path> | shasum -a 256`.

## Getting a file back

To read one file, run `git show 71cc524d:<path> > <file>`. To look at a whole folder, run
`git checkout 71cc524d -- <folder>`, and undo it afterwards with
`git restore --staged --worktree <folder>`. Do not commit the restored files.

## New captures

Keep the captures of a review that is still open. Remove them in the change that closes it.
Four opt-in tests still write screenshots into folders this change emptied, and `.gitignore` now
ignores what they write: `tests/ux-audit-automated.spec.ts` and `tests/ux-audit-screenshots.spec.ts`
(`.agent-os/audits`), `tests/analytics/scheduled.spec.ts`
(`docs/implementation/analytics-scheduled-reports-20260929/captures`) and
`tests/photography-rethink.spec.ts`
(`docs/evidence/screen-reviews/photography-20261030-concepts`).
