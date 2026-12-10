# Deploy — photography (nino-chavez-gallery-v3)

## Host
- **Platform**: Cloudflare Pages
- **Project name**: `nino-chavez-photography`
- **Production URL**: https://ninochavez.co/photography
- **Preview builds**: disabled in the Pages project configuration.

## Deploy trigger
- **Canonical**: Cloudflare Pages git integration builds `main` with `npm run build` and
  publishes `.svelte-kit/cloudflare`. Verified through the Pages API on September 28, 2026:
  production deployments enabled; preview branches disabled. A push to `main` deploys.
- **Build time**: TODO — confirm in the CF Pages dashboard

## When a merge is not live yet
Do **not** assume the Git integration is broken and jump to a manual Wrangler deploy.

1. **Check the Cloudflare Pages build first** — on the merge commit, look for the
   GitHub check named `Cloudflare Pages`, or open the matching deployment in the
   Pages dashboard (`nino-chavez-photography`).
2. If the check/build **failed**, read those hosted logs and fix the failure (or Retry
   after a platform flake). A green local `npm run build` does **not** clear a failed
   Pages build; production stays on the last successful deployment until Pages succeeds.
3. If the check/build is still **running**, wait for it.
4. If the check/build **succeeded** but production still looks old, then investigate
   caching / which deployment is marked Production — not a parallel deploy path.

## Manual Wrangler (operator escape hatch only)
Use only when Git-integrated Pages cannot run (broken integration, emergency hotfix
with explicit operator intent) — never as the default response to “merge isn’t live”:

```bash
npm run build && wrangler pages deploy .svelte-kit/cloudflare --project-name=nino-chavez-photography --branch=main
```

`--branch=main` is required: without it Wrangler deploys to the current git branch, so a run
from a feature branch or worktree publishes a preview, not production.

## Photographic homepage ownership and release order

The gallery now owns the public homepage at `https://ninochavez.co/photography`.
The profile application continues to own `/photography/coverage`. Profile and blog
applications do not need a source change for this handoff; the edge router chooses
which existing application answers each public path.

This release is paired with [ninochavez-router PR 7](https://github.com/nino-chavez/ninochavez-router/pull/7)
(commit `5f1ea028da01ad298ab28db12314c1821bc188a0`). Its `src/routing.ts`
forwards both `/photography` and `/photography/`, plus the photography-host root,
to this app's `/photography/`. The router's 108 passing tests include those
entrances, query preservation, the profile-owned coverage route and existing
album paths. The router lives at `platform/ninochavez-router` in this workspace.

Deploy this gallery first. Request the exact Pages origin
`https://nino-chavez-photography.pages.dev/photography/` without following redirects;
it must return HTTP 200 and the new homepage. Only then deploy the companion router.
The trailing slash is an internal origin requirement, not a canonical URL change.
After both releases, check the bare and trailing-slash public entrances, the
photography hostname, canonical tag, event search and an album link. Local browser
tests prove the native app's behavior; they do not prove this public routing handoff.

## Database
- **Provider**: Supabase — project `skywzpcekhntecegyjoj`, **already linked** (`supabase/.temp/`).
- **Migrations live in**: `supabase/migrations/` (timestamped `<ts>_name.sql` files).
- **Apply via** (preferred): `supabase db push --linked` from a checkout that contains the
  migration file. Always `--dry-run` first to confirm only the intended migration is pending
  (the remote history is in sync; a clean run lists just your new file).
- **Agent can run migrations?**: **YES** — but note `db push` opens a direct Postgres
  connection, so it needs the **database password** (the `supabase login` access token only
  authenticates the Management API, not the DB connection). The password is supplied one of:
  1. **Cached in the macOS keychain** after an operator runs `supabase login` + `supabase link`
     (entering the DB password once). Subsequent `supabase db push --linked` then runs with no
     prompt. This is the current state.
  2. **1Password** — add the DB password to the `Supabase photography` item and
     `op read` it into `supabase db push --linked -p "$PW"` for a fully headless run.
- **Fallback**: Supabase Dashboard → SQL Editor (paste the migration SQL).
- **Tip**: run from an isolated `git worktree` (copy `supabase/.temp` into it) when another
  session holds the main checkout, so the push doesn't depend on the working branch.
- **After a push, refresh `supabase/schema.sql`**: run `npm run db:schema` (Supabase CLI 3 or later)
  from the same linked checkout and commit the file in the migration's PR. It reads production
  through `supabase db dump --remote` and `supabase db query --remote --read-only`: the schemas,
  extensions and scheduled jobs, plus the configuration rows listed in `CONFIG_ROWS` in
  `scripts/dump-schema.mjs` (the engagement weights and the site-action refresh receipt's key).
  Never visitor, photo or album rows. It refuses to write when production and the checkout are at
  different migrations, when the dumped structure holds data rows, a credential-shaped string or
  an email address, or when a configuration value is anything but a number or a plain token (the
  file is public). A new table whose rows the app needs belongs in `CONFIG_ROWS`.
  The README says how to build a new project from it.

### Launch recaps: apply order

Migration `20261007120000_analytics_launch_recaps.sql` creates the public recap table (`analytics_launch_recaps`, no owner) and widens the brief
kind for queued recap emails. **Apply it before the deploy that contains the recap code.** Until it is applied the scheduler stores no recap and
logs the missing table, and keeps refreshing everything else, so deploying first is harmless but silent. Rehearsal: `npm run analytics:recap:rehearse`
(synthetic database, rolled back).

Recaps are written for every launch whether or not an owner exists. Email needs an owner with email on, a verified destination and a retention choice,
and the existing `ANALYTICS_INTELLIGENCE_DELIVERY_*` settings; none of them changes with this release.

The 7 launches that predate recaps have no recap to show. After the migration is applied, run `scripts/backfill-launch-recaps.ts --dry-run` and read it,
then with Nino's approval `--write` (see the header of the script). It is idempotent and never sends anything.

## Workers
Three Workers deploy separately from the Pages app:
- `cloudflare-worker/album-zip/` — builds album ZIP downloads at `zip.ninochavez.co`. Deploys by
  hand: `npm run worker:deploy`.
- `cloudflare-worker/analytics-intelligence/` — every minute, calls the app's
  `/api/analytics/intelligence/jobs` to run queued report jobs. Every fifth minute is the full pass
  (cleanup, recaps, queueing hourly refreshes, delivery); the others only claim queued jobs. Deploys from
  `.github/workflows/deploy-analytics-intelligence.yml` on a push to `main` that changes its folder
  or that workflow.
- `cloudflare-worker/analytics-relay/` — every five minutes, calls `/api/internal/analytics-posthog`
  to send queued PostHog exports. Deploys from `.github/workflows/deploy-analytics-relay.yml` the
  same way.
The two workflows use the GitHub Actions secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`.

## Environment variables
- **Where they live**: Cloudflare Pages dashboard (set as Pages secrets)
- **Required at runtime** (see `.env.example` for the full set): `VITE_SUPABASE_URL`,
  `VITE_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` (server-only, bypasses RLS), and
  `OPENROUTER_API_KEY` (runtime embeddings for semantic search). Ingest/upload tooling also
  needs `CF_ACCOUNT_ID` + `CF_IMAGES_API_TOKEN`.
- **Engagement visitor identifier**: `ANALYTICS_SESSION_HASH_KEY` (Pages secret, at least 32
  characters) keys the HMAC that turns IP address and browser into the per-visitor identifier
  used to de-duplicate engagement events (`src/lib/analytics/session.ts`). Without it no
  engagement event or tagged arrival is recorded, and the log says so once per isolate. Its vault
  reference is `op://Developer Secrets/app-secrets photography/analytics_session_hash_key`. Changing
  it starts every visitor on a new identifier, so distinct-visitor counts across the change double.
- **Analytics test markers**: `ANALYTICS_TEST_TOKEN` signs short-lived test requests.
  Missing or invalid signatures are rejected. Operator exclusion separately uses the verified
  Supabase identity and `ADMIN_EMAILS`; no client-supplied traffic classification is trusted.
- **Cross-site traffic report**: `CLOUDFLARE_ACCOUNT_ID` is a non-secret Pages variable in
  `wrangler.toml`. The report requires the server-only `CLOUDFLARE_ANALYTICS_TOKEN`.
  Use the account token `nino-site-analytics-read`, with only Account Analytics Read permission.
  Its vault reference is `op://Developer Secrets/Cloudflare photography/analytics_api_token`.
  Set it as a Pages secret; new deployments receive the updated value. Images and account-ops
  credentials must not be used for this report. The report at
  `/sites` reads Cloudflare Web Analytics page-load groups for
  `ninochavez.co`. It groups the profile, writing, demos, and photography paths, as a separate traffic source. The opt-in first-party tracker measures actions and linked views across public sections. Gallery actions remain in
  the album pages and the photo explorer. Missing or invalid access shows an explicit unavailable state.

## Domains
- ninochavez.co/photography (apex router to Pages)
- analytics.ninochavez.co/ (same Pages project). The proxied
  `analytics` CNAME points to `nino-chavez-photography.pages.dev`, and the hostname is attached
  as a Pages custom domain. The bare root `/` is served by the app as Home. SvelteKit
  reroutes `/`, `/albums`, `/albums/<key>`, `/albums/export.csv`, `/photos`, `/photos/export.csv`,
  `/sites`, `/data`, and `/settings` internally while keeping clean public URLs. The gallery build base
  remains `/photography`. `/gallery` and `/gallery/export.csv` (the retired gallery report) are rerouted
  too, but only so that the old-address redirect runs: SvelteKit answers 404 to any path outside
  `/photography` before `handle`, so without that reroute the redirect would never fire.
- No Cloudflare Page Rule acts on this host. Page Rules run at the edge before the app, so a rule on
  a path the app serves hides that page; check the zone's Page Rules before adding a path here.
  The root with a query is handled by the app: `src/lib/analytics/old-addresses.ts` (`oldRootTarget`)
  sends a root address whose query carries something the old site report read (`period`, `section`,
  `page`, `actionsPage`, `view`) to `/sites` with just those parameters, in one 308; a bare root or
  any other root query stays on Home.
  Two rules that used to act here were deleted with Nino's approval. `49cd0626a9c5fe0e70031b988f948c2c`
  (`analytics.ninochavez.co/?*` → 301 to `https://analytics.ninochavez.co/photography/analytics/sites?$1`,
  priority 1) was deleted on 2026-10-07, after the app redirect above deployed (#207); it took two hops
  and hid the app's redirect.
  The bare-root rule `4abee86fac06ab509ec6e74a93c4019e` (`analytics.ninochavez.co/` → the site
  report) was deleted on 2026-10-06 so the root reaches Home. Browsers that followed its 301
  may have cached it; a private window shows the current behaviour.
- Old analytics GET/HEAD URLs redirect to this hostname. Old-host analytics writes return 404.
  The retired gallery report's addresses (`/gallery`, `/gallery/export.csv`, `/photography/analytics`
  and `/photography/analytics/operator[/export.csv]`) redirect once, with a 308, to the page that took
  over (`src/lib/analytics/old-addresses.ts`); a POST to one is a 404.
  The report remains public; the hostname is an access-control boundary for a future
  Cloudflare Access policy, not authentication by itself.

## Preflight checks
- `git status` clean
- `npm run check && npm run build`

## Verify after deploy
- GitHub check `Cloudflare Pages` on the merge commit is **success**
- `curl -fsSL https://ninochavez.co/photography` returns 200
- `curl -s https://analytics.ninochavez.co/` returns 200 and a page titled "Home · Photography
  reports".
- The retired gallery report redirects once. Each of these must answer `308` with this `Location`,
  and the response must carry `x-frame-options: DENY` (it comes from the app, not from a Page Rule):

  | Request (`curl -sI`) | Location |
  | --- | --- |
  | `https://analytics.ninochavez.co/gallery` | `https://analytics.ninochavez.co/` |
  | `https://analytics.ninochavez.co/gallery?section=photos&period=7` | `https://analytics.ninochavez.co/photos?period=7` |
  | `https://analytics.ninochavez.co/gallery?section=measurement&period=7` | `https://analytics.ninochavez.co/data?period=7` |
  | `https://analytics.ninochavez.co/gallery/export.csv?period=7` | `https://analytics.ninochavez.co/photos/export.csv?period=7` |
  | `https://analytics.ninochavez.co/photography/analytics/operator` | `https://analytics.ninochavez.co/` |
  | `https://analytics.ninochavez.co/gallery?section=albums&albums=Re7kho` | `https://analytics.ninochavez.co/albums/Re7kho` |

  Following any of them once must not redirect again. A POST to `/gallery` answers 404.
- Root addresses, from the app (with `x-frame-options: DENY`): `/?period=30` answers `308` to `/sites?period=30`; `/?period=7&section=writing` to
  `/sites?period=7&section=writing`; `/` and `/?x=1` answer 200 (Home) with no redirect.
- `/photos` on the analytics subdomain returns 200 with a page titled "Photos · Photography
  reports", and `/photos/export.csv?period=7` returns 200 with `content-type: text/csv`. Before this
  release both returned a bare 404 with no `x-frame-options` (checked 2026-10-07).
- `/data` and `/settings` on the analytics subdomain return 200.
- `/albums` and `/albums/<key>` on the analytics subdomain return 200; an unlisted or unknown
  album key returns 404.
- Check `/sites` on the analytics subdomain for nonzero page loads,
  a section-specific trend, and a paginated page list. Private share paths must not appear.
- Spot-check an album page loads
- After setting or changing a Pages secret, start a new production deployment: a secret reaches
  only deployments created after it is set. For `ANALYTICS_SESSION_HASH_KEY`, confirm without
  writing anything: `wrangler pages deployment tail <deployment-id> --project-name
  nino-chavez-photography --format json`, with the id from `wrangler pages deployment list
  --project-name nino-chavez-photography --environment production --json`, and wait for visitor
  `POST /api/engagement` requests. Without the id, a script or agent shell exits with "Must specify
  a deployment in non-interactive mode" and captures nothing. Visitor engagement posts are sparse:
  a 4-minute tail on 2026-11-19 saw 33 page loads and none.
  Only a 200 proves the key is set. A 202 (known crawler, or a self-excluded browser) returns
  before the key is read and proves nothing either way. A 503 `recording_unavailable` is pinned on
  the key only by the `ANALYTICS_SESSION_HASH_KEY is not set` log line; a failed lookup or insert
  answers 503 too. That line is logged once per isolate, so its absence in a short tail proves
  little. The tail includes visitor request details; count statuses, do not keep it.

## Authority limits
- Supabase migrations via CLI require the project linked + DB password cached (keychain) or
  in 1Password; agent runs `supabase db push --linked` (dry-run first). Login alone is not
  sufficient — it authenticates the Management API, not the Postgres connection.

## Notes
- SvelteKit + adapter-cloudflare, build output `.svelte-kit/cloudflare`
